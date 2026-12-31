// Two-way sync with the reading repository, in the layout githubsync.koplugin uses.
//
// Read:   epubs/, archive/, metadata/*.metadata.lua (Kindle backups), metadata/progress/<sha>/*.json
// Write:  metadata/progress/<sha>/<this device>.json   reading position, format of reading_progress.lua
//         metadata/annotations/<sha>/iphone.json       this app's highlights, notes and bookmarks
//         notes/<book>.iphone.md                       the same as Markdown, format of notes_export.lua
//         epubs/<book>.epub                            books added on the phone, never over an existing one
//         stats/iphone/<this device>/<month>.sqlite3   reading time, format of KOReader's statistics
// Read for the reading days: those files, stats/statistics.sqlite3, and the dates of this app's older commits.
// Files the Kindle writes are never changed.
import { Session } from './auth.js';
import { Epub } from './epub.js';
import { GitHub, GitHubError } from './github.js';
import { GUIDES, PAPERS, guide } from './guides.js';
import { gitBlobSha, randomId } from './hash.js';
import { luaList, parseLua } from './lua.js';
import { notesPath, renderNotes } from './notes.js';
import { addUp, dayOf, readSeconds, shiftDay, sumDays, writeStatistics } from './stats.js';
import { books, files, kv, sidecars } from './store.js';

const PROGRESS = 'metadata/progress/';
const STATISTICS = 'stats/statistics.sqlite3';
const PHONES = 'stats/iphone/';
const READING = 'reading-'; // and the month, in kv
const SAVED = 'Save iPhone reading position';
const ANNOTATIONS = 'metadata/annotations/';
const now = () => Math.floor(Date.now() / 1000);
const isEpub = (path, folder) => path.startsWith(`${folder}/`) && /\.epub$/i.test(path);
const basename = (path) => path.split(/[\\/]/).pop();

export function validPosition(data, sha, time = now()) {
  return Boolean(data) && data.schema === 1 && data.contentSHA === sha
    && (data.source === 'KOReader' || data.source === 'iPhone')
    && typeof data.progress === 'number' && data.progress >= 0 && data.progress <= 1
    && typeof data.timestamp === 'number' && data.timestamp > 0 && data.timestamp <= time + 300;
}

/** Keeps the newest version of each annotation. Deleted ones stay as markers so they do not come back. */
export function mergeAnnotations(a, b) {
  const byId = new Map(a.map((x) => [x.id, x]));
  for (const x of b) {
    const mine = byId.get(x.id);
    if (!mine || (x.updated ?? 0) > (mine.updated ?? 0)) byId.set(x.id, x);
  }
  return [...byId.values()].sort((x, y) => (x.fraction ?? 0) - (y.fraction ?? 0) || (x.id < y.id ? -1 : 1));
}

/** A name every device can store. Notes go by the name of the book, so it must be new, also in another folder or case. */
export function freeName(wanted, taken) {
  const plain = (name) => name.normalize('NFC').toLowerCase();
  const used = new Set([...taken].map((path) => plain(basename(path))));
  let stem = basename(wanted.replace(/\.epub$/i, '')).normalize('NFC').replace(/[<>:"|?*\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '') || 'Book';
  while (new TextEncoder().encode(stem).length > 180) stem = [...stem].slice(0, -1).join('').trim(); // file systems stop at 255 bytes
  let name = `${stem}.epub`;
  for (let n = 2; used.has(plain(name)); n++) name = `${stem} (${n}).epub`;
  return name;
}

export const LARGEST = 50 * 1024 * 1024;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const guideData = new Map();

export class Sync extends EventTarget {
  async load() {
    const [account, device, remote, lastSync, guest, seed, added] = await Promise.all(['account', 'device', 'remote', 'lastSync', 'guest', 'seed', 'added'].map((key) => kv.get(key)));
    Object.assign(this, { account, device, remote: remote ?? [], lastSync: lastSync ?? null, guest: !account && Boolean(guest), seed: seed ?? [], added: added ?? [] });
    if (!device) await kv.set('device', this.device = randomId());
    if (this.account) this.useAccount();
    this.index();
  }

  async connect(account) {
    this.github = new GitHub({ ...account, session: new Session(account) });
    const info = await this.github.info();
    if (info.permissions && !info.permissions.push) throw new Error('This token can only read. Allow Contents: Read and write.');
    this.account = { ...account, owner: info.owner.login, repo: info.name, branch: info.default_branch };
    await kv.set('account', this.account);
    this.useAccount();
  }

  useAccount() {
    this.github = new GitHub({ ...this.account, session: new Session(this.account, async (account) => {
      if (await kv.get('account')) await kv.set('account', account); // not after signing out
    }) });
  }

  index() {
    this.bySha = new Map();
    this.shaAt = new Map(this.remote.map((f) => [f.path, f.sha]));
    for (const folder of ['archive', 'epubs']) {
      for (const f of this.remote) {
        if (isEpub(f.path, folder)) this.bySha.set(f.sha, { ...f, folder, rel: f.path.slice(folder.length + 1), name: basename(f.path) });
      }
    }
    for (const { sha, name, size } of this.added) {
      if (!this.bySha.has(sha)) this.bySha.set(sha, { sha, size, path: `epubs/${name}`, folder: 'epubs', rel: name, name });
    }
  }

  /**
   * Puts a book from the phone on the shelf. It can be read at once, and the next sync sends it to GitHub.
   * Returns the book, with `known` if it was in the library before.
   */
  async addBook(name, data) {
    if (data.byteLength > LARGEST) throw new Error('This file is larger than 50 MB, which is too much to send from here.');
    let book;
    try { book = await Epub.open(data); } catch { throw new Error('This is not an EPUB that Pagefold can read.'); }
    const locked = ['META-INF/rights.xml', 'META-INF/license.lcpl', 'META-INF/sinf.xml'].some((file) => book.zip.has(file));
    book.close();
    if (locked) throw new Error('This book is copy-protected. It only opens in the app of the shop.');
    const sha = await gitBlobSha(data);
    if (this.bySha.has(sha)) return { ...this.bySha.get(sha), known: true };
    await files.set(sha, data);
    await this.setAdded([...this.added, { sha, name: freeName(name, [...this.bySha.values()].map((b) => b.path)), size: data.byteLength }]);
    this.index();
    this.changed();
    return this.bySha.get(sha);
  }

  async setAdded(added) { this.added = added; await kv.set('added', added); }

  /** Sends the books added here. `tree` is what GitHub has now, and gets the new files. */
  async sendAdded(tree, attempt) {
    for (const { sha, name } of [...this.added]) {
      await attempt(() => this.queue(async () => {
        const inLibrary = tree.filter((f) => /^(epubs|archive)\/.*\.epub$/i.test(f.path));
        // It may have arrived without the answer coming back, or from another device.
        if (!inLibrary.some((f) => f.sha === sha)) {
          const data = await files.get(sha);
          if (data) {
            const path = `epubs/${freeName(name, inLibrary.map((f) => f.path))}`;
            // Without the SHA of an older file, GitHub refuses to replace one.
            tree.push({ path, sha: await this.github.write(path, new Uint8Array(data), `Add ${basename(path)}`), size: data.byteLength });
          }
        }
        await this.setAdded(this.added.filter((b) => b.sha !== sha));
      }));
    }
  }

  /** Marks a library that was just created. The next sync puts its first files in, and goes on later if it is interrupted. */
  async startLibrary() { await kv.set('seed', this.seed = [...PAPERS.keys(), ...GUIDES.map((g) => g.sha)]); }

  /** Adds each file and guide once. Whoever deletes or archives one later does not get it back. */
  async addFirstFiles() {
    for (const id of [...this.seed]) {
      const { name } = guide(id) ?? {};
      if (name) {
        const data = new Uint8Array(await this.stored(id));
        await this.addOnce(`epubs/${name}`, data);
        await this.adoptGuide(id, name, await gitBlobSha(data));
      } else if (PAPERS.has(id)) {
        const response = await fetch(`library/${PAPERS.get(id)}`);
        if (!response.ok) throw new Error(`${id} could not be loaded`);
        await this.addOnce(id, new Uint8Array(await response.arrayBuffer()));
      }
      await kv.set('seed', this.seed = this.seed.filter((s) => s !== id));
    }
  }

  async addOnce(path, data) {
    for (let attempt = 0; ; attempt++) {
      try { await this.github.write(path, data, `Add ${basename(path)}`); return; } catch (error) {
        if (error.status === 422) return; // it is there already
        if (error.status !== 409 || attempt > 1) throw error; // GitHub is still busy with the last one
        await new Promise((resolve) => { setTimeout(resolve, 1000); });
      }
    }
  }

  /** What someone marked in a guide before the library was there goes along with it. */
  async adoptGuide(id, name, sha) {
    const { edition, ...read } = await books.get(id) ?? {};
    if (!read.sha) return;
    await this.update(sha, () => ({
      ...read, sha, rel: name, position: read.position && { ...read.position, contentSHA: sha },
      progressDirty: Boolean(read.position), notesDirty: read.annotations.length > 0,
    }));
    await books.delete(id);
  }

  /** Reading without GitHub: the guides are the library. */
  async startAsGuest() { await kv.set('guest', this.guest = true); }

  library(folder = 'epubs') {
    if (!this.account) return folder === 'epubs' ? GUIDES : [];
    const found = [...this.bySha.values()].filter((b) => b.folder === folder);
    const place = (b) => GUIDES.findIndex((g) => g.name === b.name);
    // Newspapers have the date in their name, so the newest is first. A new library starts with the first guide.
    return found.sort(found.every((b) => place(b) >= 0) ? (a, b) => place(a) - place(b) : (a, b) => b.name.localeCompare(a.name));
  }

  changed() { this.dispatchEvent(new Event('change')); }

  /** A pass that starts after this moment, for something that was just added. */
  async refreshAgain() { await this.running; return this.refresh(); }

  /** One full pass: list, download, push what is waiting. Concurrent calls share it. */
  refresh() {
    if (!this.account) return Promise.resolve();
    this.running ??= this.pass().finally(() => { this.running = null; this.changed(); });
    this.changed();
    return this.running;
  }

  async pass() {
    this.error = null;
    try {
      await this.addFirstFiles();
      const tree = await this.queue(() => this.github.tree()); // not during a push, or the list is older than what was pushed
      // One book that fails must not hold back the others. What it says is shown at the end.
      let failed = null;
      const attempt = async (work) => {
        try { await work(); } catch (error) {
          if (error.status === 401 || error instanceof TypeError || error.name === 'TimeoutError') throw error;
          failed ??= error;
        }
      };
      await this.sendAdded(tree, attempt);
      this.remote = tree.filter((f) => /^(epubs|archive)\/.*\.epub$/i.test(f.path) || /^(metadata|notes)\//.test(f.path) || f.path === STATISTICS || /^stats\/iphone\/.*\.sqlite3$/.test(f.path))
        .map(({ path, sha, size }) => ({ path, sha, size }));
      this.index();
      await kv.set('remote', this.remote);
      this.changed();
      for (const b of await books.all()) if (b.progressDirty || b.notesDirty) await attempt(() => this.push(b.sha));
      await attempt(() => this.pushTime());
      await this.loadSidecars();
      await this.loadPositions();
      for (const book of this.library()) {
        if (!await files.has(book.sha)) await attempt(async () => { await this.download(book.sha); this.changed(); });
      }
      await this.tidy();
      await this.loadDays().catch((error) => console.warn('Kept the last reading days', error)); // no reason to call the sync failed
      if (failed) throw failed;
      await kv.set('lastSync', this.lastSync = Date.now());
    } catch (error) {
      this.error = error;
    }
  }

  /** A book that is on the phone. The guides come with the app, which keeps them offline. */
  stored(sha) {
    const { file } = guide(sha) ?? {};
    if (!file) return files.get(sha);
    if (!guideData.has(sha)) {
      guideData.set(sha, fetch(file).then((r) => { if (!r.ok) throw new Error('This guide could not be loaded'); return r.arrayBuffer(); })
        .catch((error) => { guideData.delete(sha); throw error; }));
    }
    return guideData.get(sha);
  }

  async download(sha) {
    const stored = await this.stored(sha);
    if (stored) return stored;
    const data = await this.github.blob(sha);
    if (await gitBlobSha(data) !== sha) throw new Error('The download was damaged. Try again.');
    await files.set(sha, data);
    return data;
  }

  /** Frees books that left the library, but never one with unsent notes or progress. */
  async tidy() {
    for (const sha of await files.keys()) {
      const book = this.bySha.get(sha);
      const local = await books.get(sha);
      if (book?.folder === 'epubs' || local?.keep || local?.progressDirty || local?.notesDirty) continue;
      if (!book) await files.delete(sha);
    }
  }

  async loadSidecars() {
    const wanted = this.remote.filter((f) => /^metadata\/[^/]+\.metadata\.lua$/.test(f.path));
    const known = new Set(await sidecars.keys());
    const keep = new Set(wanted.map((f) => f.sha));
    for (const f of wanted) {
      if (known.has(f.sha)) continue;
      try {
        const meta = parseLua(new TextDecoder().decode(await this.github.blob(f.sha)));
        await sidecars.set(f.sha, {
          path: f.path,
          name: basename(meta.doc_path ?? ''),
          xpointer: meta.last_xpointer ?? null,
          progress: Math.min(1, Math.max(0, Number(meta.percent_finished) || 0)),
          status: meta.summary?.status ?? null,
          annotations: luaList(meta.annotations).map((a) => ({ ...a })),
          time: await this.github.lastChange(f.path),
        });
      } catch (error) {
        if (error instanceof GitHubError || error instanceof TypeError || error.name === 'TimeoutError') throw error;
        console.warn('Skipped an unreadable Kindle backup', error); // the next backup may be fine
      }
    }
    for (const sha of known) if (!keep.has(sha)) await sidecars.delete(sha);
  }

  /**
   * The Kindle's backup for a book, matched by file name as the plugin does. KOReader's own
   * checksum is no help: it keeps the first one when a sync replaces the EPUB.
   */
  async sidecar(sha, all = sidecars.all()) {
    const name = this.bySha.get(sha)?.name;
    return (await all).filter((s) => s.name === name).sort((a, b) => b.time - a.time)[0] ?? null;
  }

  positionFiles(sha, listed) {
    const root = `${PROGRESS}${sha}/`;
    return listed.filter((f) => f.path.startsWith(root) && /^[\da-f-]+\.json$/i.test(f.path.slice(root.length)) && !(f.size > 16384));
  }

  /** Positions other devices shared for this book. With `all`, one that cannot be fetched is an error. */
  async shared(sha, listed, all = false) {
    const positions = [];
    for (const f of this.positionFiles(sha, listed)) {
      if (f.path.endsWith(`/${this.device}.json`)) { this.shaAt.set(f.path, f.sha); continue; }
      try {
        const data = JSON.parse(new TextDecoder().decode(await this.github.blob(f.sha)));
        if (validPosition(data, sha)) positions.push(data);
      } catch (error) {
        if (all && !(error instanceof SyntaxError)) throw error;
        console.warn('Skipped a position file', error);
      }
    }
    return positions;
  }

  /** Remembers the newest shared position of every book, so the library can show it. */
  async loadPositions() {
    for (const { sha } of this.library()) {
      const from = this.positionFiles(sha, this.remote).filter((f) => !f.path.endsWith(`/${this.device}.json`)).map((f) => f.sha).sort().join();
      const known = await this.book(sha);
      if (!from || known.seenFrom === from && known.shares !== undefined) continue;
      const found = await this.shared(sha, this.remote, true);
      await this.update(sha, (b) => { this.see(b, found); b.shares ??= false; b.seenFrom = from; });
    }
  }

  /**
   * Brings the reading days up to date: the time from the e-reader's statistics and from other phones, and for the
   * days before phones saved time, the dates of the commits with their positions. Days that were found once stay.
   */
  async loadDays() {
    const { owner, repo } = this.account;
    const library = `${owner}/${repo}`;
    let known = await kv.get('days') ?? {};
    if (known.library !== library) known = { library, read: known.library ? [] : known.read }; // from before connecting
    known = { ...known, read: known.read ?? [], files: { ...known.files } };
    const keep = (change) => kv.set('days', known = { ...known, ...change });
    const own = `${PHONES}${this.device}/`;
    for (const { path, sha } of this.remote.filter((f) => f.path === STATISTICS || (f.path.startsWith(PHONES) && !f.path.startsWith(own)))) {
      const before = known.files[path];
      if (before?.sha === sha) continue;
      const data = new Uint8Array(await this.github.blob(sha));
      let seconds = [];
      try { seconds = readSeconds(data); } catch (error) { console.warn('Skipped unreadable statistics', error); }
      await keep({ files: { ...known.files, [path]: { sha, seconds: [...new Map([...before?.seconds ?? [], ...seconds])] } } });
    }
    // Position files keep only the newest place, so the days come from their commits. Those of the
    // plugin do not count: an e-reader can send its position days later. A phone without a connection
    // can too, so commits count only until the first day with saved time.
    const timed = [...Object.entries(known.files).filter(([path]) => path !== STATISTICS).flatMap(([, f]) => f.seconds), ...await this.ownSeconds()];
    const first = timed.map(([day]) => day).sort()[0];
    const positions = first ? 'done' : await gitBlobSha(this.remote.filter((f) => f.path.startsWith(PROGRESS)).map((f) => f.sha).join());
    if (known.positions !== positions) {
      const times = await this.github.commitTimes(PROGRESS.slice(0, -1), SAVED, known.phone && `${shiftDay(known.phone, -1)}T00:00:00Z`, first && `${shiftDay(first, 1)}T23:59:59Z`);
      const days = times.map((time) => dayOf(time)).filter((day) => !first || day <= first).sort();
      await keep({ positions, phone: days.at(-1) ?? known.phone, read: [...new Set([...known.read, ...days])].sort() });
    }
  }

  /** What `summarize` needs, or null before the first sync that found it. */
  async days() {
    const known = await kv.get('days');
    if (this.account && !known?.positions) return null;
    const files = Object.values(known?.files ?? {}).map((f) => f.seconds);
    return { days: known?.read ?? [], seconds: addUp([...files, await this.ownSeconds()]) };
  }

  // ---- reading time on this phone, a file for each month ----

  async months() { return (await kv.keys()).filter((key) => String(key).startsWith(READING)); }

  async ownSeconds() {
    await this.timing;
    const months = await Promise.all((await this.months()).map((key) => kv.get(key)));
    return sumDays(months.flatMap((m) => m.views.map(([, , start, duration]) => [start, duration])));
  }

  /** Keeps how long pages were on screen. Views are [page, start, seconds, pages]. */
  saveTime(book, views) {
    const next = (this.timing ?? Promise.resolve()).then(async () => {
      for (const [page, start, seconds, pages] of views) {
        const key = READING + dayOf(start * 1000).slice(0, 7);
        const month = await kv.get(key) ?? { books: [], views: [] };
        let at = month.books.findIndex((b) => b.md5 === book.md5 && b.title === book.title);
        if (at < 0) at = month.books.length;
        month.books[at] = book;
        month.views.push([at, page, start, seconds, pages]);
        await kv.set(key, { ...month, dirty: true });
      }
    });
    this.timing = next.catch(() => {});
    return next;
  }

  /** Sends it, in KOReader's own format and never into the e-reader's file. */
  pushTime(keepalive = false) {
    if (!this.github || !navigator.onLine) return Promise.resolve();
    return this.queue(async () => {
      await this.timing;
      for (const key of await this.months()) {
        const month = await kv.get(key);
        if (!month.dirty) continue;
        const name = key.slice(READING.length);
        const bytes = writeStatistics(month);
        // Browsers let only 64 KB outlive the page. A larger file is tried anyway, and sent with the next sync if it fails.
        await this.put(`${PHONES}${this.device}/${name}.sqlite3`, bytes, 'Save iPhone reading time', { keepalive: keepalive && bytes.length < 40_000 });
        const next = (this.timing ?? Promise.resolve()).then(async () => {
          const now = await kv.get(key);
          if (now.views.length === month.views.length) await kv.set(key, { ...now, dirty: false });
        });
        this.timing = next.catch(() => {});
        await next;
      }
    });
  }

  /** Keeps the newest of the positions found, and whether the e-reader shares its own. */
  see(record, found) {
    for (const p of found) {
      if (p.timestamp > (record.seen?.timestamp ?? 0)) record.seen = p;
      if (p.source === 'KOReader') record.shares = true;
    }
  }

  /**
   * The e-reader's place from its backup, for plugin releases that do not share progress. Its time is that of the
   * upload, which can be days after the reading. So it does not count once the e-reader shares its place itself.
   */
  backupPosition(record, backup) {
    return backup?.xpointer && !record.shares
      ? { source: 'KOReader', timestamp: backup.time, progress: backup.progress, xpointer: backup.xpointer } : null;
  }

  /** The newest position from any other device, newer than `since`. */
  async latestPosition(sha, since = 0, online = navigator.onLine) {
    if (guide(sha)) return null;
    let latest = null;
    const consider = (p) => { if (p && p.timestamp > (latest?.timestamp ?? since)) latest = p; };
    if (online && this.github) {
      const tree = await this.github.tree().catch(() => null); // also during a sync, whose list may not be there yet
      const found = await this.shared(sha, tree ?? this.remote);
      if (found.length) await this.update(sha, (b) => this.see(b, found));
    }
    const record = await this.book(sha);
    consider(record.seen); // also from the last sync, offline
    consider(this.backupPosition(record, await this.sidecar(sha)));
    return latest;
  }

  async book(sha) {
    return await books.get(sha) ?? { sha, position: null, reviewed: 0, annotations: [] };
  }

  /** Changes a book's record. Calls run one after another, so no update is lost. */
  update(sha, change) {
    const next = (this.writes ?? Promise.resolve()).then(async () => {
      const record = await this.book(sha);
      const result = change(record) ?? record;
      await books.set(sha, result);
      return result;
    });
    this.writes = next.catch(() => {});
    return next;
  }

  async savePosition(sha, position) {
    return this.update(sha, (b) => {
      // Later than what it continues from, also when the other device's clock is a little ahead.
      b.position = { schema: 1, source: 'iPhone', contentSHA: sha, timestamp: Math.max(now(), (b.reviewed ?? 0) + 1), ...position };
      b.progressDirty = !guide(sha);
    });
  }

  saveAnnotation(sha, annotation) {
    return this.update(sha, (b) => {
      const before = b.annotations.find((a) => a.id === annotation.id)?.updated ?? 0;
      b.annotations = mergeAnnotations(b.annotations.filter((a) => a.id !== annotation.id),
        [{ ...annotation, updated: Math.max(Date.now(), before + 1) }]);
      b.notesDirty = !guide(sha);
    });
  }

  /** Runs pushes one at a time: parallel commits to one branch reject each other. */
  queue(job) {
    const next = (this.pushing ?? Promise.resolve()).then(job);
    this.pushing = next.catch(() => {});
    return next;
  }

  async push(sha, keepalive = false) {
    if (!this.github || !navigator.onLine || guide(sha)) return;
    await this.queue(async () => {
      await this.writes; // a page turned or a note saved just now
      await this.pushPosition(sha, keepalive);
      await this.pushAnnotations(sha);
    });
  }

  /** Writes one of this app's own files. When GitHub has a newer version, `again` makes the text once more from that. */
  async put(path, text, message, { keepalive, again } = {}) {
    for (let attempt = 0; ; attempt++) {
      if (this.shaAt.get(path) === await gitBlobSha(text)) return;
      try {
        const sha = await this.github.write(path, text, message, this.shaAt.get(path), keepalive);
        this.shaAt.set(path, sha);
        // The next start compares with this list, before it has a new one.
        this.remote = [...this.remote.filter((f) => f.path !== path), { path, sha, size: text.length }];
        await kv.set('remote', this.remote);
        return;
      } catch (error) {
        if ((error.status !== 409 && error.status !== 422) || attempt > 2) throw error;
        const current = await this.github.read(path);
        if (current) this.shaAt.set(path, current.sha); else this.shaAt.delete(path);
        if (again) text = await again();
      }
    }
  }

  async pushPosition(sha, keepalive) {
    const record = await this.book(sha);
    if (!record.progressDirty || !record.position) return;
    await this.put(`${PROGRESS}${sha}/${this.device}.json`, JSON.stringify(record.position), SAVED, { keepalive });
    await this.update(sha, (b) => { if (same(b.position, record.position)) b.progressDirty = false; });
  }

  /** Brings in highlights made on another phone or before a reinstall. */
  async pullAnnotations(sha) {
    const path = `${ANNOTATIONS}${sha}/iphone.json`;
    if (!navigator.onLine) return;
    const file = await this.github.read(path); // even if it is not in the list, which can be older than another phone's first note
    if (!file) { this.shaAt.delete(path); return; }
    this.shaAt.set(path, file.sha);
    let data = {};
    try { data = JSON.parse(file.text); } catch { /* said below */ }
    if (data.schema !== 1 || !Array.isArray(data.annotations)) throw new Error('Unreadable iPhone notes file');
    await this.update(sha, (b) => { b.annotations = mergeAnnotations(b.annotations, data.annotations); });
  }

  async pushAnnotations(sha) {
    if (!(await this.book(sha)).notesDirty) return;
    await this.pullAnnotations(sha);
    let record = await this.book(sha);
    const book = this.bySha.get(sha);
    const name = book?.rel ?? record.rel;
    if (!name) return;
    const data = () => `${JSON.stringify({ schema: 1, source: 'iPhone', contentSHA: sha, file: basename(name), annotations: record.annotations }, null, 1)}\n`;
    await this.put(`${ANNOTATIONS}${sha}/iphone.json`, data(), `Save iPhone highlights: ${basename(name)}`, {
      again: async () => { await this.pullAnnotations(sha); record = await this.book(sha); return data(); }, // another phone was faster: keep both
    });
    const path = notesPath(name);
    const live = record.annotations.filter((a) => !a.deleted);
    const markdown = renderNotes({ title: record.title, author: record.author, filename: basename(name), annotations: live })
      ?? (this.shaAt.has(path) ? `# ${record.title || basename(name)}\n\n- **File:** ${basename(name)}\n` : null);
    if (markdown) await this.put(path, markdown, `Update iPhone notes: ${basename(name)}`);
    await this.update(sha, (b) => { if (same(b.annotations, record.annotations)) b.notesDirty = false; });
  }

  /** Moves a finished book to archive/. The Kindle backs up its own notes before it drops its copy. */
  async archive(sha) {
    const book = this.bySha.get(sha);
    if (book?.folder !== 'epubs') throw new Error('This book is no longer in the library. Sync first.');
    await this.push(sha);
    if ((await this.book(sha)).notesDirty) throw new Error('Your notes are not on GitHub yet');
    await this.queue(async () => {
      const current = (await this.github.tree()).find((f) => f.path === book.path);
      if (current?.sha !== sha) throw new Error('This book changed on GitHub. Sync first.');
      await this.github.move(book.path, `archive/${book.rel}`, sha, `Archive finished book ${book.rel}`);
    });
    await this.running; // a sync from before still has the old list
    await this.refresh();
  }
}
