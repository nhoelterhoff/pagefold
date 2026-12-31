// The few GitHub REST calls the app needs. The token only ever goes to api.github.com.
const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

/** Text or bytes. */
export function toBase64(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const fromBase64 = (value) => new TextDecoder().decode(Uint8Array.from(atob(value.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

export class GitHub {
  /** `session` hands out the token and can renew it. See auth.js. */
  constructor({ session, owner, repo, branch = 'main', api = API }) {
    Object.assign(this, { session, owner, repo, branch, api });
  }

  async request(path, options = {}) {
    const token = await this.session.token();
    const response = await this.send(path, options, token);
    if (response.status === 401) {
      // The token can end early, for example when the phone's clock is wrong. Try once with a new one.
      const renewed = await this.session.token(true);
      if (renewed !== token) return this.checked(await this.send(path, options, renewed));
    }
    return this.checked(response);
  }

  send(path, { method = 'GET', body, accept = 'application/vnd.github+json', keepalive = false, timeout = 30_000 }, token) {
    return fetch(this.api + path, {
      method,
      keepalive,
      // iOS can suspend the app in the middle of a request, which then never ends on its own.
      signal: AbortSignal.timeout(timeout),
      cache: 'no-store', // GitHub lets browsers reuse answers for a minute, which hides a fresh Kindle sync
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async checked(response) {
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      const why = (Array.isArray(detail.errors) ? detail.errors : []).map((e) => e?.message).filter(Boolean);
      throw new GitHubError(response.status, [detail.message || `GitHub answered ${response.status}`, ...why].join(' '));
    }
    return response;
  }

  async json(path, options) { return (await this.request(path, options)).json(); }

  get root() { return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`; }

  repos() { return this.json('/user/repos?per_page=100&sort=pushed'); }

  /** The repositories the person gave Pagefold's GitHub App access to. */
  async installed() {
    const { installations } = await this.json('/user/installations?per_page=100');
    const lists = await Promise.all(installations.map((i) => this.json(`/user/installations/${i.id}/repositories?per_page=100`)));
    return lists.flatMap((l) => l.repositories);
  }

  /** Where the app is installed in the person's own account, with the permissions that were accepted there. */
  async ownInstallation() {
    const [{ login }, { installations }] = await Promise.all([this.json('/user'), this.json('/user/installations?per_page=100')]);
    return installations.find((i) => i.account?.login === login) ?? null;
  }

  info() { return this.json(this.root); }

  /** Is there a file or folder at this path? */
  async exists(path) {
    try { await this.request(`${this.root}/contents/${encodePath(path)}`); return true; } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  /**
   * GitHub reports what the person may do, not what the token may do. Storing an empty object that no
   * commit uses needs the same permission as saving a note, and changes nothing in the repository.
   */
  async canWrite() {
    try {
      await this.json(`${this.root}/git/blobs`, { method: 'POST', body: { content: '', encoding: 'utf-8' } });
      return true;
    } catch (error) {
      if (error.status === 403 || error.status === 404) return false;
      if (error.status === 409) return true; // an empty repository has nowhere to store it yet
      throw error;
    }
  }

  /** Needs the app's permission to create repositories. GitHub then lets the app open what it created. */
  createRepository(name, description) {
    return this.json('/user/repos', { method: 'POST', body: { name, description, private: true } });
  }

  /** A repository without a single commit, such as one that was just created. */
  async isEmpty() {
    try { await this.request(`${this.root}/commits?per_page=1`); return false; } catch (error) {
      if (error.status === 409) return true;
      throw error;
    }
  }

  /** Makes the folder for books, which is all a new repository needs. In an empty one this is the first commit. */
  async addBooksFolder() {
    const text = 'Put your EPUB files in this folder. Pagefold and the KOReader plugin GitHub Sync pick them up from here.\n';
    // Without a branch: an empty repository has none yet, and GitHub then creates the default one.
    await this.json(`${this.root}/contents/epubs/README.md`, { method: 'PUT', body: { message: 'Add a folder for books', content: toBase64(text) } });
  }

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
      // Beyond 1 MB the answer comes without the content.
      const text = file.content || !file.size ? fromBase64(file.content ?? '') : new TextDecoder().decode(await this.blob(file.sha));
      return { sha: file.sha, text };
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
      timeout: content.length > 500_000 ? 300_000 : undefined, // a book can take minutes on a slow connection
      body: { message, content: toBase64(content), branch: this.branch, ...(sha ? { sha } : {}) },
    });
    return data.content.sha;
  }

  async lastChange(path) {
    const query = new URLSearchParams({ path, sha: this.branch, per_page: '1' });
    const [commit] = await this.json(`${this.root}/commits?${query}`);
    return commit ? Math.floor(Date.parse(commit.commit.committer.date) / 1000) : 0;
  }

  /** When commits with this message changed a folder, newest first. At most the last 500 commits. */
  async commitTimes(path, message, since, until) {
    const times = [];
    for (let page = 1; page <= 5; page++) {
      const query = new URLSearchParams({ path, sha: this.branch, per_page: '100', page: String(page), ...(since ? { since } : {}), ...(until ? { until } : {}) });
      const commits = await this.json(`${this.root}/commits?${query}`);
      times.push(...commits.filter((c) => c.commit.message.startsWith(message)).map((c) => Date.parse(c.commit.author.date)));
      if (commits.length < 100) break;
    }
    return times;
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
