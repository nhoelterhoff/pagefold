import { Epub } from './epub.js';
import { GitHub } from './github.js';
import { randomId } from './hash.js';
import { stamp } from './notes.js';
import { DEFAULTS, Reader } from './reader.js';
import { books, clearAll, files, kv } from './store.js';
import { Sync } from './sync.js';

const $ = (selector) => document.querySelector(selector);
const layer = $('#layer');
const sync = new Sync();
const view = $('#reader');
let settings = { ...DEFAULTS };
let reader;
let current = null; // the open book: { sha, name, folder }
let folder = 'epubs';

/** Builds an element. Text is always set as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && typeof value !== 'string') el[key] = value;
    else if (value != null && value !== false) el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

const PATHS = {
  back: 'M15 4 7 12l8 8', close: 'M5 5l14 14M19 5 5 19', sync: 'M4 12a8 8 0 0 1 14-5l2 2M20 4v5h-5M20 12a8 8 0 0 1-14 5l-2-2M4 20v-5h5',
  more: 'M4 6h16M4 12h16M4 18h16', shelf: 'M4 4h4v16H4zM10 4h4v16h-4zM16.5 5l3.5-1 3 15-3.5 1z',
  undo: 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12h-3',
};

function icon(name, label, onclick, props = {}) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return h('button', { class: 'icon', 'aria-label': label, onclick, ...props }, svg);
}

const percent = (n) => `${Math.floor((n ?? 0) * 100)}%`;
const closeLayer = () => layer.replaceChildren();

let toastTimer;
function toast(message, action, run) {
  const box = $('#toast');
  box.replaceChildren(h('span', {}, message), action ? h('button', { onclick: () => { box.hidden = true; run(); } }, action) : '');
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, action ? 9000 : 3500);
}

/** With two pages open, a dialog sits on the page that does not hold the selection. */
function besideRight() {
  const rect = current && reader.selection?.getBoundingClientRect();
  return Boolean(rect) && rect.left > innerWidth / 2;
}

function dialog(title, body, buttons, onclose) {
  const close = () => { closeLayer(); onclose?.(); };
  layer.replaceChildren(
    h('div', { class: 'scrim', onclick: close }),
    h('div', { class: `box${besideRight() ? ' on-left' : ''}`, role: 'dialog', 'aria-label': title }, title && h('h2', {}, title), body,
      h('div', { class: 'buttons' }, buttons.map(([label, run, primary]) => h('button', {
        class: primary ? 'primary' : '', onclick: () => { close(); run?.(); },
      }, label)))),
  );
}

function explain(error) {
  if (error.status === 401) return 'GitHub no longer accepts your token. Sign out and add a new one.';
  if (error.status === 403) return `GitHub refused access: ${error.message}`;
  if (error.status === 404) return 'GitHub cannot find that repository with this token.';
  if (error instanceof TypeError || error.name === 'TimeoutError') return 'GitHub could not be reached. Changes stay on this phone until the next sync.';
  return error.message;
}

// ---- sign in -------------------------------------------------------------------------------

function showSetup() {
  $('#library').hidden = true;
  const token = h('input', { type: 'password', id: 'token', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'github_pat_…' });
  const repo = h('input', { type: 'text', id: 'repo', list: 'repos', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', placeholder: 'owner/repository' });
  const choices = h('datalist', { id: 'repos' });
  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;
  token.addEventListener('change', async () => {
    try {
      const found = (await new GitHub({ token: token.value.trim() }).repos()).filter((r) => r.private && r.permissions?.push);
      choices.replaceChildren(...found.map((r) => h('option', { value: r.full_name })));
      if (found.length === 1 && !repo.value) repo.value = found[0].full_name;
    } catch { /* the repository can still be typed */ }
  });
  const button = h('button', {
    class: 'primary',
    onclick: async () => {
      const [owner, name] = repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '').split('/');
      error.hidden = true;
      button.disabled = true;
      try {
        if (!token.value.trim()) throw new Error('Paste your GitHub token first.');
        if (!owner || !name) throw new Error('Write the repository as owner/repository.');
        await sync.connect({ token: token.value.trim(), owner, repo: name });
        navigator.storage?.persist?.();
        sync.refresh();
        await showLibrary();
      } catch (e) {
        error.textContent = explain(e);
        error.hidden = false;
      }
      button.disabled = false;
    },
  }, 'Open my library');
  $('#setup').replaceChildren(h('div', {},
    h('h1', {}, 'Pagefold'),
    h('p', {}, 'Reads the same EPUBs as your e-reader with the GitHub Sync plugin, and picks up where you stopped.'),
    h('ol', {},
      h('li', {}, 'In Safari, tap Share, then Add to Home Screen, and open the app from there. iOS keeps its data separate from Safari.'),
      h('li', {}, 'Create a ', h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'fine-grained token'),
        ' for only your reading repository, with Contents set to Read and write.'),
      h('li', {}, 'Paste it here. It is stored on this phone and sent only to GitHub.')),
    h('label', { for: 'token' }, 'GitHub token'), token,
    h('label', { for: 'repo' }, 'Reading repository'), repo, choices, button, error));
  $('#setup').hidden = false;
}

// ---- library -------------------------------------------------------------------------------

const covers = new Map();

/** Reads title and cover once per book and remembers them. */
async function describe(sha) {
  const record = await sync.book(sha);
  if (record.title !== undefined) return record;
  const data = await files.get(sha);
  if (!data) return record;
  const book = await Epub.open(data);
  const cover = book.cover && book.zip.has(book.cover) ? await book.zip.bytes(book.cover).catch(() => null) : null;
  // Bytes, not a Blob: WebKit cannot always keep Blobs in IndexedDB.
  const info = {
    title: book.title, author: book.author, about: book.description,
    cover: cover && { bytes: cover.slice(), type: /\.svg$/i.test(book.cover) ? 'image/svg+xml' : '' },
  };
  book.close();
  return sync.update(sha, (b) => Object.assign(b, info));
}

function coverUrl(sha, cover) {
  if (cover && !covers.has(sha)) covers.set(sha, URL.createObjectURL(new Blob([cover.bytes], { type: cover.type })));
  return covers.get(sha);
}

let libraryRun = 0;
async function showLibrary() {
  const run = ++libraryRun;
  $('#setup').hidden = true;
  const list = sync.library(folder);
  const cards = [];
  const facts = [folder, Boolean(sync.running) && !list.length];
  for (const book of list) {
    const ready = Boolean(await files.get(book.sha));
    const info = await describe(book.sha).catch(() => ({ title: book.name }));
    const backup = ready ? await sync.sidecar(book.sha) : null;
    const kindleIsNewer = backup && backup.time > (info.position?.timestamp ?? 0);
    const progress = kindleIsNewer ? backup.progress : info.position?.progress;
    const url = coverUrl(book.sha, info.cover);
    const title = info.title || book.name.replace(/\.epub$/i, '');
    facts.push([book.sha, book.name, title, ready, progress, url]);
    cards.push(h('button', { class: 'card', onclick: () => openBook(book) },
      h('div', { class: 'cover' }, url ? h('img', { src: url, alt: '' }) : h('span', {}, title)),
      progress ? h('div', { class: 'meter' }, h('i', { style: `width:${percent(progress)}` })) : null,
      h('strong', {}, title),
      h('small', {}, !ready ? 'Tap to download' : progress ? `${percent(progress)} read` : info.about || 'New')));
  }
  if (run !== libraryRun || current) return;
  const when = sync.lastSync ? new Date(sync.lastSync).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
  const status = sync.running ? 'Syncing…' : sync.error ? explain(sync.error) : `Last sync: ${when}`;
  const header = h('header', { class: 'bar-row' },
    icon('shelf', folder === 'epubs' ? 'Show archive' : 'Show library', () => { folder = folder === 'epubs' ? 'archive' : 'epubs'; showLibrary(); }),
    h('div', { class: 'title' }, h('strong', {}, folder === 'epubs' ? 'Library' : 'Archive'), h('small', { role: 'status' }, status)),
    icon('sync', 'Sync now', () => sync.refresh(), { disabled: Boolean(sync.running) }),
    icon('more', 'Menu', libraryMenu));
  // Leave the books alone when nothing about them changed, so a sync never swallows a tap.
  const drawn = JSON.stringify(facts);
  const shelf = $('.shelf');
  if (shelf?.dataset.drawn === drawn) $('#library header').replaceWith(header);
  else {
    const scroll = shelf?.scrollTop ?? 0;
    $('#library').replaceChildren(header, h('div', { class: 'shelf', 'data-drawn': drawn }, cards.length ? cards
      : h('p', { class: 'empty' }, sync.running ? 'Loading your books…' : `There are no books in ${folder}/ yet.`)));
    $('.shelf').scrollTop = scroll;
  }
  $('#library').hidden = false;
}

function libraryMenu() {
  dialog('Settings', h('p', {}, `${sync.account.owner}/${sync.account.repo}, branch ${sync.account.branch}`), [
    [settings.night ? 'Day mode' : 'Night mode', () => change('night', !settings.night)],
    ['Sign out', async () => {
      const waiting = (await books.all()).filter((b) => b.progressDirty || b.notesDirty).length;
      dialog('Sign out?', h('p', {}, waiting
        ? `${waiting} ${waiting === 1 ? 'book has' : 'books have'} notes or progress that are not on GitHub yet. Signing out deletes them.`
        : 'This removes your token and the downloaded books from this phone. Everything on GitHub stays.'), [
        ['Cancel'], ['Sign out', async () => { await clearAll(); location.reload(); }, true],
      ]);
    }],
    ['Close', null, true],
  ]);
}

// ---- reading -------------------------------------------------------------------------------

let pushTimer;
let moved = false; // has the reader turned a page since opening?

async function openBook(book) {
  try {
    toast('Opening…');
    const data = await sync.download(book.sha);
    if (book.folder === 'archive') await sync.update(book.sha, (b) => { b.keep = true; });
    await describe(book.sha);
    const epub = await Epub.open(data);
    await sync.update(book.sha, (b) => { b.rel = book.rel; });
    current = book;
    moved = false;
    view.hidden = false;
    $('#library').hidden = true;
    await reader.open(epub);
    const record = await sync.book(book.sha);
    await loadAnnotations();
    // The saved position first, so the book opens at once, then whatever is newer elsewhere.
    const known = await sync.latestPosition(book.sha, record.position?.timestamp ?? 0, false);
    await reader.goTo(known ?? record.position ?? { progress: 0 });
    if (known) resumed(known);
    else $('#toast').hidden = true;
    reader.countPages();
    keepAwake();
    checkOtherDevices(known?.timestamp ?? record.position?.timestamp ?? 0);
  } catch (error) {
    if (current) closeBook();
    toast(explain(error));
  }
}

const deviceName = (position) => (position.source === 'KOReader' ? 'your e-reader' : 'your other iPhone');

function resumed(position, how = 'exact') {
  const message = `${how === 'approximate' ? 'Resumed near' : 'Resumed at'} ${percent(position.progress)} from ${deviceName(position)}`;
  if (reader.history.length) toast(message, 'Go back', () => { moved = true; reader.back(); });
  else toast(message);
}

async function checkOtherDevices(since, manual = false) {
  const { sha } = current;
  try {
    await sync.pullAnnotations(sha);
    if (current?.sha !== sha) return;
    await loadAnnotations();
    const record = await sync.book(sha);
    const newer = await sync.latestPosition(sha, manual ? 0 : Math.max(since, record.position?.timestamp ?? 0, record.reviewed ?? 0));
    if (!newer || current?.sha !== sha) { if (manual) toast('No other position found'); return; }
    await sync.update(sha, (b) => { b.reviewed = Math.max(b.reviewed ?? 0, newer.timestamp); });
    const go = async () => { reader.remember(); resumed(newer, await reader.goTo(newer)); };
    if (moved || manual) toast(`${percent(newer.progress)} on ${deviceName(newer)}`, 'Go there', go);
    else await go();
  } catch (error) { if (manual) toast(explain(error)); }
}

async function loadAnnotations() {
  if (!current) return;
  const [record, backup] = [await sync.book(current.sha), await sync.sidecar(current.sha)];
  const mine = record.annotations.filter((a) => !a.deleted);
  const theirs = (backup?.annotations ?? []).map((a, i) => ({ ...a, id: `kindle-${i}`, kindle: true }));
  reader.setAnnotations([...theirs, ...mine]);
}

async function closeBook() {
  const { sha } = current ?? {};
  closeLayer();
  $('#toast').hidden = true;
  clearTimeout(pushTimer);
  pushTimer = null;
  current = null;
  view.hidden = true;
  reader.close();
  if (updateReady) { await sync.push(sha).catch(() => {}); location.reload(); return; }
  await showLibrary();
  if (sha) sync.push(sha).catch(() => {}).finally(() => { if (!current) showLibrary(); });
}

function onPage(place) {
  renderStatus(place);
  if (!current || !moved) return;
  const { sha } = current;
  sync.savePosition(sha, reader.position());
  // Every push is a commit, so page turns are collected for two minutes. Leaving the app pushes at once.
  pushTimer ??= setTimeout(() => { pushTimer = null; sync.push(sha).catch(() => {}); }, 120_000);
}

function renderStatus(place) {
  const about = place.exact ? '' : '~';
  const pages = place.cols === 2 ? `${place.page}–${Math.min(place.page + 1, place.pages)}` : place.page;
  const ticks = reader.weights.map((_, i) => reader.weightBefore(i) / reader.total).slice(1, 80);
  $('.status').replaceChildren(
    h('div', { class: 'bar' }, h('i', { style: `width:${place.progress * 100}%` }), ticks.map((t) => h('b', { style: `left:${t * 100}%` }))),
    h('div', { class: 'text' }, h('span', {}, `${about}${pages} / ${place.pages}`), h('span', {}, percent(place.progress)),
      h('span', {}, `⇒ ${Math.max(0, place.left)}`), h('span', { class: 'chapter' }, place.chapter)),
  );
  $('.ribbon').classList.toggle('on', reader.bookmarksHere().length > 0);
  document.body.classList.toggle('two-up', place.cols === 2);
}

async function turn(direction) {
  moved = true;
  await (direction > 0 ? reader.next() : reader.previous());
}

function finished() {
  if (current.folder !== 'epubs') { toast('The end'); return; }
  dialog('You finished this book', h('p', {}, 'Move it to archive/? Your notes are pushed first. The next sync on your e-reader backs up its own notes and then removes its copy.'), [
    ['Keep it'],
    ['Archive', async () => {
      const book = current;
      await closeBook();
      try { await sync.archive(book.sha); toast('Moved to the archive'); } catch (error) { toast(explain(error)); }
    }, true],
  ]);
}

let wakeLock;
async function keepAwake() {
  if (!current || document.hidden) return;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
}

// ---- reading menus -------------------------------------------------------------------------

async function change(key, value) {
  settings = { ...settings, [key]: value };
  await kv.set('settings', settings);
  applySettings();
  if (current) {
    reader.settings = settings;
    await reader.restyle();
  }
}

function applySettings() {
  document.documentElement.classList.toggle('night', settings.night);
  document.querySelector('meta[name=theme-color]').content = settings.night ? '#000000' : '#f6f5f1';
  view.classList.toggle('no-footer', !settings.footer);
}

const TABS = {
  Page: () => [
    choice('Pages', 'columns', [['auto', 'Auto'], ['1', '1'], ['2', '2']]),
    choice('Margins', 'margin', [[14, 'Narrow'], [24, 'Medium'], [40, 'Wide']]),
    choice('Status bar', 'footer', [[true, 'On'], [false, 'Off']]),
  ],
  Text: () => [
    stepper('Size', 'size', 12, 36, 1),
    stepper('Line spacing', 'line', 1.1, 2, 0.05),
    choice('Font', 'font', [['serif', 'Noto Serif'], ['sans', 'Noto Sans'], ['system', 'New York'], ['book', 'Book']]),
    choice('Alignment', 'justify', [[true, 'Justify'], [false, 'Left']]),
    choice('Hyphenation', 'hyphens', [[true, 'On'], [false, 'Off']]),
  ],
  Display: () => [
    choice('Night mode', 'night', [[true, 'On'], [false, 'Off']]),
    choice('Pictures', 'gray', [[true, 'Gray'], [false, 'Color']]),
    choice('Page turn', 'animate', [[false, 'Instant'], [true, 'Slide']]),
  ],
};
let tab = 'Text';

function choice(label, key, options) {
  return h('div', { class: 'option' }, h('span', {}, label), h('div', { class: 'choices' }, options.map(([value, name]) => h('button', {
    'aria-pressed': String(settings[key] === value), onclick: async () => { await change(key, value); showMenu(); },
  }, name))));
}

function stepper(label, key, min, max, step) {
  const set = async (sign) => {
    await change(key, Math.min(max, Math.max(min, Number((settings[key] + sign * step).toFixed(2)))));
    showMenu();
  };
  return h('div', { class: 'option' }, h('span', {}, `${label}: ${settings[key]}`), h('div', { class: 'choices' },
    h('button', { 'aria-label': `Decrease ${label}`, onclick: () => set(-1) }, '−'),
    h('button', { 'aria-label': `Increase ${label}`, onclick: () => set(1) }, '+')));
}

function showMenu() {
  const place = reader.location();
  layer.replaceChildren(
    h('div', { class: 'scrim', onclick: closeLayer }),
    h('nav', { class: 'panel up' },
      h('div', { class: 'bar-row' },
        icon('back', 'Back to library', closeBook),
        h('div', { class: 'heading' }, reader.book.title || current.name),
        icon('undo', 'Previous location', () => { closeLayer(); reader.back(); }, { disabled: !reader.history.length }),
        icon('sync', 'Position on other devices', () => { closeLayer(); checkOtherDevices(0, true); })),
      h('div', { class: 'tabs' }, [['Contents', showContents], ['Notes', showNotes], ['Search', showSearch], ['Go to', showSkim]]
        .map(([name, run]) => h('button', { onclick: run }, name)))),
    h('div', { class: 'panel down' },
      h('div', { class: 'options' }, TABS[tab]()),
      h('div', { class: 'tabs', role: 'tablist' }, Object.keys(TABS).map((name) => h('button', {
        role: 'tab', 'aria-selected': String(name === tab), onclick: () => { tab = name; showMenu(); },
      }, name)))),
  );
  return place;
}

function sheet(title, content) {
  layer.replaceChildren(h('div', { class: 'sheet' },
    h('div', { class: 'bar-row', style: 'border-bottom:2px solid var(--line)' }, icon('back', 'Back to the page', closeLayer), h('div', { class: 'heading' }, title)),
    content));
}

function go(run) {
  closeLayer();
  reader.remember();
  moved = true;
  return run();
}

function showContents() {
  const { section } = reader.location();
  const here = reader.chapter();
  const list = h('div', { class: 'list' }, reader.book.toc.length ? reader.book.toc.map((entry) => h('button', {
    class: entry.section === section && entry.label === here ? 'now' : '', style: `padding-left:${18 + entry.depth * 20}px`,
    onclick: () => go(() => reader.goToEntry(entry)),
  }, h('span', { class: 'row' }, h('span', {}, entry.label), h('span', {}, percent(reader.weightBefore(entry.section) / reader.total)))))
    : h('p', { class: 'empty' }, 'This book has no table of contents.'));
  sheet('Contents', list);
  list.querySelector('.now')?.scrollIntoView({ block: 'center' });
}

function showNotes() {
  const items = reader.annotations;
  sheet('Highlights, notes and bookmarks', h('div', { class: 'list' }, items.length ? items.map((a) => h('button', {
    onclick: () => go(() => reader.goTo({ xpointer: a.pos0 ?? a.page, passage: a.pos0 && a.text, progress: a.fraction ?? 0 })),
  }, a.pos0 ? h('blockquote', {}, a.text ?? '') : h('div', {}, `Bookmark ${a.text ?? ''}`), a.note ? h('div', {}, a.note) : null,
  h('small', {}, [a.kindle ? 'Kindle' : 'iPhone', a.chapter, a.datetime].filter(Boolean).join(' · '))))
    : h('p', { class: 'empty' }, 'Hold a word and drag to highlight. Tap the top right corner to bookmark a page.')));
}

function showSearch(event, query = '') {
  const results = h('div', { class: 'list' });
  const input = h('input', { type: 'search', placeholder: 'Search this book', enterkeyhint: 'search', 'aria-label': 'Search this book' });
  const run = () => {
    const hits = reader.find(input.value);
    results.replaceChildren(...(hits.length ? hits.map((hit) => h('button', { onclick: () => go(() => reader.goToMatch(hit)) },
      `…${hit.before}`, h('strong', {}, hit.match), `${hit.after}…`)) : [h('p', { class: 'empty' }, input.value.trim() ? 'Nothing found.' : '')]));
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { input.blur(); run(); } });
  sheet('Search', h('div', { class: 'search' }, input));
  layer.querySelector('.sheet').append(results);
  input.value = query;
  if (query) run(); else input.focus();
}

function showSkim() {
  const label = h('p', {}, percent(reader.location().progress));
  const slider = h('input', { type: 'range', min: '0', max: '1000', 'aria-label': 'Position in the book' });
  slider.value = reader.location().progress * 1000;
  reader.remember();
  let timer;
  slider.addEventListener('input', () => {
    label.textContent = percent(slider.value / 1000);
    clearTimeout(timer);
    timer = setTimeout(() => { moved = true; reader.goToFraction(slider.value / 1000); }, 120);
  });
  layer.replaceChildren(h('div', { class: 'scrim', onclick: closeLayer }), h('div', { class: 'panel down' }, h('div', { class: 'skim' }, label, slider)));
}

// ---- highlights and notes ------------------------------------------------------------------

async function save(annotation) {
  await sync.saveAnnotation(current.sha, annotation);
  await loadAnnotations();
  const { sha } = current;
  // The plugin also waits about five seconds, so an edit right after is one commit.
  clearTimeout(save.timer);
  save.timer = setTimeout(() => sync.push(sha).catch(() => {}), 5000);
}

function editNote(annotation) {
  const input = h('textarea', { placeholder: 'Your note', 'aria-label': 'Your note' });
  input.value = annotation.note ?? '';
  dialog('Note', h('div', {}, h('p', { class: 'quote' }, annotation.text), input), [
    ['Cancel'],
    ['Save', () => {
      const note = input.value.trim();
      const existing = annotation.id && !annotation.kindle;
      const { kindle, updated, note: _, ...rest } = annotation;
      save({ ...rest, ...(note ? { note } : {}), id: existing ? annotation.id : randomId(8),
        datetime: existing ? annotation.datetime : stamp(), ...(existing ? { datetime_updated: stamp() } : {}) });
    }, true],
  ]);
  input.focus();
}

function selectionMenu() {
  const text = reader.selection && reader.textOf(reader.selection);
  if (!text) { reader.clearSelection(); return; }
  const annotation = reader.annotate();
  const done = () => reader.clearSelection();
  dialog('', h('p', { class: 'quote' }, text), [
    ...(annotation ? [
      ['Highlight', () => save({ ...annotation, id: randomId(8), datetime: stamp() }), true],
      ['Add note', () => editNote(annotation)],
    ] : []),
    ['Copy', () => navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast('Copying is not allowed here'))],
    ['Search', () => showSearch(null, text)],
  ], done);
}

function annotationMenu(annotation) {
  dialog(annotation.kindle ? 'Kindle highlight' : 'Highlight', h('div', {}, h('p', { class: 'quote' }, annotation.text), annotation.note ? h('p', {}, annotation.note) : null), [
    ...(annotation.kindle ? [['Add my note', () => editNote({ ...annotation, note: '' })]] : [
      ['Delete', () => save({ ...annotation, deleted: true })],
      [annotation.note ? 'Edit note' : 'Add note', () => editNote(annotation)],
    ]),
    ['Close', null, true],
  ]);
}

async function toggleBookmark() {
  const here = reader.bookmarksHere();
  const mine = here.filter((a) => !a.kindle);
  if (mine.length) for (const a of mine) await save({ ...a, deleted: true });
  else if (here.length) toast('This bookmark is from your e-reader. Remove it there.');
  else {
    const bookmark = reader.bookmark();
    if (bookmark) await save({ ...bookmark, id: randomId(8), datetime: stamp() });
  }
  if (current) renderStatus(reader.location());
}

/** Tap, swipe and hold, with KOReader's tap zones. */
function gestures(surface) {
  let start = null;
  let holdTimer;
  let cornerTimer;
  const stop = () => { clearTimeout(holdTimer); clearTimeout(cornerTimer); cornerTimer = null; };

  surface.addEventListener('pointerdown', (event) => {
    if (!$('#toast button')) $('#toast').hidden = true;
    if (!event.isPrimary || event.button) { start = null; stop(); return; }
    surface.setPointerCapture(event.pointerId);
    start = { x: event.clientX, y: event.clientY, target: event.target, time: event.timeStamp };
    holdTimer = setTimeout(() => {
      if (start && reader.startSelection(start.x, start.y)) start.selecting = true;
    }, 380);
  });

  surface.addEventListener('pointermove', (event) => {
    if (!start || !event.isPrimary) return;
    const { clientX: x, clientY: y } = event;
    if (start.selecting) {
      reader.extendSelection(x, y);
      // Rest in the bottom right corner to carry a highlight over to the next page.
      const corner = x > innerWidth * 0.85 && y > innerHeight * 0.85;
      if (corner && !cornerTimer) {
        cornerTimer = setTimeout(() => {
          if (reader.page < reader.pages - 1) { moved = true; reader.turnTo(reader.page + 1); }
        }, 700);
      } else if (!corner && cornerTimer) { clearTimeout(cornerTimer); cornerTimer = null; }
    } else if (Math.hypot(x - start.x, y - start.y) > 10) clearTimeout(holdTimer);
  });

  surface.addEventListener('pointerup', (event) => {
    stop();
    if (!start || !event.isPrimary) return;
    const from = start;
    start = null;
    if (from.selecting) { selectionMenu(); return; }
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.3) { turn(dx < 0 ? 1 : -1); return; }
    if (Math.abs(dy) > 60) { if (dy > 0 || from.y > innerHeight * 0.75) showMenu(); return; }
    if (Math.hypot(dx, dy) > 14) return;
    const link = from.target.closest?.('[data-href]');
    if (link) { moved = true; reader.follow(link); return; }
    const annotation = reader.annotationAt(from.x, from.y);
    if (annotation) { annotationMenu(annotation); return; }
    if (from.y < innerHeight / 8 || from.y > innerHeight * 7 / 8) { showMenu(); return; }
    turn(from.x < innerWidth / 4 ? -1 : 1);
  });

  surface.addEventListener('pointercancel', () => { stop(); if (start?.selecting) reader.clearSelection(); start = null; });
  surface.addEventListener('contextmenu', (event) => event.preventDefault());
}

// ---- start ---------------------------------------------------------------------------------

async function start() {
  await sync.load();
  settings = { ...DEFAULTS, ...await kv.get('settings') };
  applySettings();
  reader = new Reader($('.surface'), settings);
  reader.addEventListener('page', (e) => onPage(e.detail));
  reader.addEventListener('counted', (e) => renderStatus(e.detail));
  reader.addEventListener('end', finished);
  reader.addEventListener('external', ({ detail: href }) => dialog('Open link?', h('p', {}, href), [
    ['Cancel'], ['Open', () => window.open(href, '_blank', 'noopener,noreferrer'), true],
  ]));
  gestures($('.surface'));
  $('.ribbon').addEventListener('click', toggleBookmark);

  document.addEventListener('keydown', (event) => {
    if (!current || layer.childElementCount || event.metaKey || event.ctrlKey) return;
    if (['ArrowRight', 'PageDown', ' '].includes(event.key)) turn(1);
    else if (['ArrowLeft', 'PageUp'].includes(event.key)) turn(-1);
    else if (event.key === 'Escape') closeBook();
  });

  let redraw;
  sync.addEventListener('change', () => {
    clearTimeout(redraw);
    redraw = setTimeout(() => { if (!current && sync.account) showLibrary(); }, 80);
  });
  document.addEventListener('visibilitychange', () => {
    if (!sync.account) return;
    if (document.hidden) {
      if (current) sync.push(current.sha, true).catch(() => {}); // anything that fails stays queued
    } else comeBack();
  });
  window.addEventListener('online', () => { if (sync.account) sync.refresh(); });
  // iOS pans the page for its keyboard. Undo that when it closes.
  document.addEventListener('focusout', () => window.scrollTo(0, 0));

  if (!sync.account) showSetup();
  else {
    await showLibrary();
    sync.refresh();
  }
  watchForUpdates();
}

/** iOS wakes the app where it was left, so everything a launch checks is checked here too. */
async function comeBack() {
  keepAwake();
  registration?.update().catch(() => {});
  if (current) {
    moved = false; // someone returning wants the newest position, not an offer of it
    await checkOtherDevices(0);
  }
  await sync.refresh();
}

let registration;
let updateReady = false;

/** Loads a new version of the app as soon as no book, dialog or form is open. */
async function watchForUpdates() {
  if (!('serviceWorker' in navigator)) return;
  let installed = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!installed) { installed = true; return; } // the very first install is not an update
    updateReady = true;
    if (!current && !layer.childElementCount && $('#setup').hidden) location.reload();
  });
  registration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => null);
}

start();
