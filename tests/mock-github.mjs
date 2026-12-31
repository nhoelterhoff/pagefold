// The part of GitHub's REST API the app uses, kept in memory.
import { createHash } from 'node:crypto';

export const blobSha = (data) => createHash('sha1').update(`blob ${Buffer.byteLength(data)}\0`).update(data).digest('hex');

export function mockGitHub(initial) {
  const files = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)]));
  const state = { files, writes: [], asked: [], creates: false, accepted: false, public: false, failOn: null, tokens: new Set(), offline: false, readOnly: false, expired: false, valid: null, allowed: false, relay: [], repos: ['me/library'], kindleTime: '2026-12-01T10:00:00Z' };
  state.commits = []; // of positions, newest first
  let pending;
  state.text = (path) => files.get(path)?.toString();
  state.handler = async (route) => {
    const request = route.request();
    if (state.offline) return route.abort();
    await state.before?.(request); // a test can wait here, or change something at the last moment
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (body, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (state.expired || (state.valid && request.headers().authorization !== `Bearer ${state.valid}`)) return json({ message: 'Bad credentials' }, 401);
    state.tokens.add(request.headers().authorization);
    const path = decodeURIComponent(new URL(request.url()).pathname);
    if (path === '/user') return json({ login: 'me' });
    if (path === '/user/installations') {
      return json({ installations: state.repos.length ? [{ id: 1, account: { login: 'me' }, html_url: 'https://github.com/settings/installations/1', permissions: { contents: 'write', ...(state.accepted ? { repository_creation: 'write' } : {}) } }] : [] });
    }
    if (path === '/user/installations/1/repositories') return json({ repositories: state.repos.map((name) => ({ full_name: name, private: true, permissions: { push: true } })) });
    if (path === '/user/repos' && method === 'POST') {
      state.asked.push(request.postDataJSON());
      if (state.creates === 'taken') return json({ message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] }, 422);
      if (!state.creates) return json({ message: 'Resource not accessible by integration' }, 403);
      state.empty = true;
      state.repos.push('me/library');
      return json({ full_name: 'me/library' }, 201);
    }
    if (path === '/user/repos') return json(state.repos.map((name) => ({ full_name: name, private: true, permissions: { push: true } })));
    const rest = path.replace('/repos/me/library', '');
    if (rest === '') return json({ name: 'library', private: !state.public, owner: { login: 'me' }, default_branch: 'main', permissions: { push: true } });
    if (state.empty && /^\/(git|commits)/.test(rest)) return json({ message: 'Git Repository is empty.' }, 409);
    if (method === 'GET' && rest.startsWith('/git/trees/')) {
      return json({ tree: [...files].map(([p, data]) => ({ path: p, type: 'blob', sha: blobSha(data), size: data.length })) });
    }
    if (rest === '/git/blobs') return state.readOnly ? json({ message: 'Resource not accessible by personal access token' }, 403) : json({ sha: blobSha('') }, 201);
    if (rest.startsWith('/git/blobs/')) {
      const data = [...files.values()].find((d) => blobSha(d) === rest.split('/').pop());
      return data ? route.fulfill({ status: 200, headers, body: data }) : json({}, 404);
    }
    if (rest === '/commits' && new URL(request.url()).searchParams.get('path') === 'metadata/progress') {
      const { page, since = '' } = Object.fromEntries(new URL(request.url()).searchParams);
      return json(state.commits.filter((c) => c.commit.author.date >= since).slice((page - 1) * 100, page * 100));
    }
    if (rest === '/commits') return json([{ commit: { committer: { date: state.kindleTime } } }]);
    if (rest.startsWith('/contents/')) {
      const name = rest.slice('/contents/'.length);
      const current = files.get(name);
      if (method === 'GET' && !current && [...files.keys()].some((p) => p.startsWith(`${name}/`))) return json([]);
      if (method === 'GET') return current ? json({ sha: blobSha(current), content: current.toString('base64') }) : json({ message: 'Not Found' }, 404);
      if (name === state.failOn) return route.abort();
      const body = request.postDataJSON();
      if ((current ? blobSha(current) : undefined) !== body.sha) return json({ message: 'sha does not match' }, body.sha ? 409 : 422);
      const data = Buffer.from(body.content, 'base64');
      files.set(name, data);
      if (state.empty && body.branch) return json({ message: 'Branch main not found' }, 404);
      state.empty = false;
      state.writes.push(name);
      return json({ content: { sha: blobSha(data) } });
    }
    if (rest.startsWith('/git/refs/heads/')) return json({ object: { sha: 'parent' } });
    if (rest.startsWith('/git/commits/')) return json({ tree: { sha: 'base' } });
    if (rest === '/git/trees') { pending = request.postDataJSON().tree; return json({ sha: 'tree' }); }
    if (rest === '/git/commits') {
      const [to, from] = pending;
      files.set(to.path, [...files.values()].find((d) => blobSha(d) === to.sha));
      files.delete(from.path);
      return json({ sha: 'commit' });
    }
    return json({ message: `Unexpected ${method} ${path}` }, 500);
  };
  /** The sign-in relay together with GitHub's device sign-in. */
  state.relayHandler = async (route) => {
    const request = route.request();
    const form = new URLSearchParams(request.postData() ?? '');
    state.relay.push([new URL(request.url()).pathname, ...form.keys()].join(' '));
    const json = (body) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.url().endsWith('/device')) return json({ device_code: 'd'.repeat(40), user_code: 'ABCD-1234', expires_in: 900, interval: 0 });
    if (form.has('code') && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== state.challenge) return json({ error: 'bad_verification_code' });
    if (form.has('device_code') && !state.allowed) return json({ error: 'authorization_pending' });
    if (form.has('refresh_token') && form.get('refresh_token') !== state.refresh) return json({ error: 'bad_refresh_token' });
    const n = state.issued = (state.issued ?? 0) + 1;
    Object.assign(state, { valid: `ghu_${n}`, refresh: `ghr_${n}` });
    return json({ access_token: state.valid, refresh_token: state.refresh, expires_in: 28800, refresh_token_expires_in: 15897600, token_type: 'bearer' });
  };
  return state;
}
