// The few GitHub REST calls the app needs. The token only ever goes to api.github.com.
const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

export function toBase64(textValue) {
  let binary = '';
  for (const byte of new TextEncoder().encode(textValue)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const fromBase64 = (value) => new TextDecoder().decode(Uint8Array.from(atob(value.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

export class GitHub {
  constructor({ token, owner, repo, branch = 'main', api = API }) {
    Object.assign(this, { token, owner, repo, branch, api });
  }

  async request(path, { method = 'GET', body, accept = 'application/vnd.github+json', keepalive = false, timeout = 30_000 } = {}) {
    const response = await fetch(this.api + path, {
      method,
      keepalive,
      // iOS can suspend the app in the middle of a request, which then never ends on its own.
      signal: AbortSignal.timeout(timeout),
      cache: 'no-store', // GitHub lets browsers reuse answers for a minute, which hides a fresh Kindle sync
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: accept,
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new GitHubError(response.status, detail.message || `GitHub answered ${response.status}`);
    }
    return response;
  }

  async json(path, options) { return (await this.request(path, options)).json(); }

  get root() { return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`; }

  repos() { return this.json('/user/repos?per_page=100&sort=pushed'); }

  info() { return this.json(this.root); }

  async tree() {
    const data = await this.json(`${this.root}/git/trees/${encodeURIComponent(this.branch)}?recursive=1`);
    if (data.truncated) throw new Error('This repository is too large to list');
    return data.tree.filter((e) => e.type === 'blob');
  }

  async blob(sha) {
    const response = await this.request(`${this.root}/git/blobs/${sha}`, { accept: 'application/vnd.github.raw+json', timeout: 180_000 });
    return response.arrayBuffer();
  }

  async read(path) {
    try {
      const file = await this.json(`${this.root}/contents/${encodePath(path)}?ref=${encodeURIComponent(this.branch)}`);
      return { sha: file.sha, text: fromBase64(file.content) };
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  /** Creates or replaces one file. `sha` is the version being replaced; GitHub refuses if it changed. */
  async write(path, content, message, sha, keepalive = false) {
    const data = await this.json(`${this.root}/contents/${encodePath(path)}`, {
      method: 'PUT',
      keepalive,
      body: { message, content: toBase64(content), branch: this.branch, ...(sha ? { sha } : {}) },
    });
    return data.content.sha;
  }

  async lastChange(path) {
    const query = new URLSearchParams({ path, sha: this.branch, per_page: '1' });
    const [commit] = await this.json(`${this.root}/commits?${query}`);
    return commit ? Math.floor(Date.parse(commit.commit.committer.date) / 1000) : 0;
  }

  /** Moves a file in a single commit, so it is never missing from both places. */
  async move(from, to, sha, message) {
    const ref = `${this.root}/git/refs/heads/${encodePath(this.branch)}`;
    const parent = (await this.json(ref)).object.sha;
    const base = (await this.json(`${this.root}/git/commits/${parent}`)).tree.sha;
    const tree = await this.json(`${this.root}/git/trees`, {
      method: 'POST',
      body: {
        base_tree: base,
        tree: [{ path: to, mode: '100644', type: 'blob', sha }, { path: from, mode: '100644', type: 'blob', sha: null }],
      },
    });
    const commit = await this.json(`${this.root}/git/commits`, {
      method: 'POST', body: { message, tree: tree.sha, parents: [parent] },
    });
    await this.json(ref, { method: 'PATCH', body: { sha: commit.sha, force: false } });
  }
}
