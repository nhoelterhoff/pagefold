// The part of GitHub's REST API the app uses, kept in memory.
import { createHash } from 'node:crypto';

export const blobSha = (data) => createHash('sha1').update(`blob ${Buffer.byteLength(data)}\0`).update(data).digest('hex');

export function mockGitHub(initial) {
  const files = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)]));
  const state = { files, writes: [], tokens: new Set(), offline: false, kindleTime: '2026-12-01T10:00:00Z' };
  let pending;
  state.text = (path) => files.get(path)?.toString();
  state.handler = async (route) => {
    const request = route.request();
    if (state.offline) return route.abort();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (body, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    state.tokens.add(request.headers().authorization);
    const path = decodeURIComponent(new URL(request.url()).pathname);
    if (path === '/user/repos') return json([{ full_name: 'me/library', private: true, permissions: { push: true } }]);
    const rest = path.replace('/repos/me/library', '');
    if (rest === '') return json({ name: 'library', owner: { login: 'me' }, default_branch: 'main', permissions: { push: true } });
    if (method === 'GET' && rest.startsWith('/git/trees/')) {
      return json({ tree: [...files].map(([p, data]) => ({ path: p, type: 'blob', sha: blobSha(data), size: data.length })) });
    }
    if (rest.startsWith('/git/blobs/')) {
      const data = [...files.values()].find((d) => blobSha(d) === rest.split('/').pop());
      return data ? route.fulfill({ status: 200, headers, body: data }) : json({}, 404);
    }
    if (rest === '/commits') return json([{ commit: { committer: { date: state.kindleTime } } }]);
    if (rest.startsWith('/contents/')) {
      const name = rest.slice('/contents/'.length);
      const current = files.get(name);
      if (method === 'GET') return current ? json({ sha: blobSha(current), content: current.toString('base64') }) : json({ message: 'Not Found' }, 404);
      const body = request.postDataJSON();
      if ((current ? blobSha(current) : undefined) !== body.sha) return json({ message: 'sha does not match' }, body.sha ? 409 : 422);
      const data = Buffer.from(body.content, 'base64');
      files.set(name, data);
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
  return state;
}
