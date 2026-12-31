import { comingBack, ELSEWHERE } from './auth.js';
import { SOURCE } from './config.js';
import { askInstall, canInstall, installed as onHomeScreen, onAndroid, onIPhone, PHONE, watchBack } from './device.js';
import { Epub } from './epub.js';
import { GitHub } from './github.js';
import { GUIDES, guide } from './guides.js';
import { gitBlobSha, randomId } from './hash.js';
import { renderNotes, stamp } from './notes.js';
import { DEFAULTS, Reader } from './reader.js';
import { busy, describeScreen, hasRail, strip, watchScreen } from './screen.js';
import { closeSetup, setup } from './setup.js';
import { followTextSize, guardLayer } from './access.js';
import { showPicture } from './picture.js';
import { Speaker, canSpeak } from './speech.js';
import { COMMIT, DATE, VERSION } from './version.js';
import { bookChecksum, summarize, timed } from './stats.js';
import { books, clearAll, files, kv, sidecars } from './store.js';
import { takeShared } from './shared.js';
import { Sync } from './sync.js';
import { glyph, h, icon, link } from './ui.js';

const $ = (selector) => document.querySelector(selector);
const layer = $('#layer');
// Looked up once: a book can have elements with the same names.
const [toastBox, statusBar, ribbon, warmLight, speakerBar, rail] = ['#toast', '#reader > .status', '#reader > .ribbon', '#warm', '#speaker', '#rail'].map((s) => $(`body ${s}`));
const sync = new Sync();
const view = $('#reader');
let settings = { ...DEFAULTS };
let reader;
let current = null; // the open book: { sha, name, folder }
let folder = 'epubs';

const percent = (n) => `${Math.floor((n ?? 0) * 100)}%`;
const closeLayer = () => layer.replaceChildren();

let toastTimer;
function toast(message, action, run, time = action ? 9000 : 3500) {
  const box = toastBox;
  box.replaceChildren(h('span', {}, message), action ? h('button', { onclick: () => { box.hidden = true; run(); } }, action) : '');
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, time);
}

/** Keeps a dialog off the selected text: on the other page, or at the other end of the only page. */
function besideSelection() {
  const lines = current && reader.selection ? reader.linesOf(reader.selection) : [];
  if (!lines.length) return '';
  const page = $('.clip').getBoundingClientRect();
  const middle = (from, to) => (Math.min(...lines.map((l) => l[from])) + Math.max(...lines.map((l) => l[to]))) / 2;
  if (reader.geometry.cols === 2) return middle('left', 'right') > (page.left + page.right) / 2 ? 'on-left' : '';
  return middle('top', 'bottom') > (page.top + page.bottom) / 2 ? 'high' : 'low';
}

/** `beside` runs when someone taps next to it instead of a button. */
function dialog(title, body, buttons, onclose, place = besideSelection(), beside = null) {
  const close = () => { closeLayer(); onclose?.(); };
  layer.replaceChildren(
    h('div', { class: 'scrim', onclick: () => { close(); beside?.(); } }),
    h('div', { class: `box ${place}`, role: 'dialog', 'aria-label': title }, title && h('h2', {}, title), body,
      h('div', { class: 'buttons' }, buttons.map(([label, run, primary]) => h('button', {
        class: primary ? 'primary' : '', onclick: () => { close(); run?.(); },
      }, label)))),
  );
}

function explain(error) {
  if (error.status === 401) return 'GitHub signed you out. Your books and notes are still here.';
  if (error.status === 403) return `GitHub refused access: ${error.message}`;
  if (error.status === 404) return 'GitHub cannot find that repository with this token.';
  if (error instanceof TypeError || error.name === 'TimeoutError') return 'GitHub could not be reached. Changes stay on this phone until the next sync.';
  return error.message;
}

// ---- sign in -------------------------------------------------------------------------------

/** First start, or only a new sign-in for the library that is already here. `direct` goes straight to connecting. */
function showSetup(account, direct, returned) {
  $('#library').hidden = true;
  rail.replaceChildren();
  $('#splash')?.remove();
  setup(async (checked, isNew) => {
    if (checked) {
      await sync.connect(checked);
      if (isNew) await sync.startLibrary();
      navigator.storage?.persist?.();
      sync.refresh();
    } else if (!sync.account) await sync.startAsGuest();
    closeSetup();
    await showLibrary();
    await addShared();
  }, account, direct, returned);
}

const connectGitHub = () => showSetup(undefined, true);

// ---- library -------------------------------------------------------------------------------

const covers = new Map();

/** Reads title and cover once per book and remembers them. */
async function describe(sha) {
  const record = await sync.book(sha);
  if (record.title !== undefined && !guide(sha)) return record;
  const data = await sync.stored(sha);
  if (!data) return record;
  const edition = guide(sha) && await gitBlobSha(data); // a new version of the app can bring a new one
  if (edition && record.edition === edition) return record;
  const book = await Epub.open(data);
  const cover = book.cover && book.zip.has(book.cover) ? await book.zip.bytes(book.cover).catch(() => null) : null;
  // Bytes, not a Blob: WebKit cannot always keep Blobs in IndexedDB.
  const info = {
    title: book.title, author: book.author, about: book.description,
    cover: cover && { bytes: cover.slice(), type: /\.svg$/i.test(book.cover) ? 'image/svg+xml' : '' },
  };
  if (edition) { Object.assign(info, { edition, chars: await textLength(book) }); URL.revokeObjectURL(covers.get(sha)); covers.delete(sha); }
  book.close();
  return sync.update(sha, (b) => Object.assign(b, info));
}

function coverUrl(sha, cover) {
  if (cover && !covers.has(sha)) covers.set(sha, URL.createObjectURL(new Blob([cover.bytes], { type: cover.type })));
  return covers.get(sha);
}

async function textLength(book) {
  let chars = 0;
  for (let i = 0; i < book.sections.length; i++) chars += (await book.plainText(i)).length;
  return chars;
}

/** What the library shows about a book. */
async function shelfItem(book, stored, backups) {
  const ready = Boolean(guide(book.sha)) || stored.has(book.sha);
  const info = await describe(book.sha).catch(() => ({}));
  const backup = ready && !guide(book.sha) ? await sync.sidecar(book.sha, backups) : null;
  const newest = [info.position, info.seen, sync.backupPosition(info, backup)]
    .filter(Boolean).sort((a, b) => b.timestamp - a.timestamp)[0];
  const { timestamp: time = 0, progress } = newest ?? {};
  const left = ready && info.chars && !(progress >= 0.995) ? duration(info.chars * (1 - (progress ?? 0))) : '';
  return { book, ready, time, progress, left, rest: info.chars * (1 - (progress ?? 0)) || 0, author: info.author?.split('\n')[0], about: info.about,
    url: coverUrl(book.sha, info.cover), title: info.title || book.name.replace(/\.epub$/i, '') };
}

let libraryRun = 0;
const cards = new Map(); // what is on the shelf, to keep whatever did not change
async function showLibrary() {
  const run = ++libraryRun;
  const [stored, backups] = await Promise.all([files.keys().then((keys) => new Set(keys)), sidecars.all()]);
  const items = await Promise.all(sync.library(folder === 'stats' ? 'epubs' : folder).map((book) => shelfItem(book, stored, backups)));
  const days = folder === 'stats' && await sync.days();
  if (run !== libraryRun || current) return;
  const header = libraryHeader();
  // Leave the books alone when nothing about them changed, so a sync never swallows a tap.
  const guest = !sync.account && folder === 'epubs';
  const drawn = JSON.stringify([folder, guest, Boolean(sync.running) && !items.length, items]);
  const shelf = $('.shelf');
  if (folder === 'stats') showStats(header, days, items);
  else if (shelf?.dataset.drawn === drawn) $('#library header').replaceWith(header);
  else {
    const reading = folder === 'epubs' ? items.filter((i) => i.ready && i.progress > 0 && i.progress < 0.995).sort((a, b) => b.time - a.time)[0] : null;
    const others = items.filter((i) => i !== reading);
    const nodes = [reading && keep(reading, resumeCard), ...others.map((i) => keep(i, card)), !items.length && emptyShelf(), guest && invitation].filter(Boolean);
    if (shelf?.dataset.folder === folder && shelf.classList.contains('guest') === guest) {
      // In place: a new shelf would stop a scroll under the finger and load every cover again.
      $('#library header').replaceWith(header);
      nodes.forEach((node, i) => { if (shelf.children[i] !== node) shelf.insertBefore(node, shelf.children[i] ?? null); });
      while (shelf.children.length > nodes.length) shelf.lastChild.remove();
    } else $('#library').replaceChildren(header, h('div', { class: guest ? 'shelf guest' : 'shelf', 'data-folder': folder }, nodes));
    $('.shelf').dataset.drawn = drawn;
  }
  $('#library').hidden = !$('#setup').hidden;
  $('#splash')?.remove();
  if (!$('#library').hidden) libraryRail();
  watchForBack();
  measureBooks().catch(() => {});
}

/** One big number, the last seven days, and the book that takes the least time to finish. */
function showStats(header, days, items) {
  const near = items.filter((i) => i.ready && i.left && i.progress >= 0.01).sort((a, b) => a.rest - b.rest)[0];
  const stats = days && summarize(days);
  const drawn = JSON.stringify([stats, near, Boolean(sync.running) && !days]);
  if ($('.stats')?.dataset.drawn === drawn) { $('#library header').replaceWith(header); return; }
  const top = $('.stats')?.scrollTop ?? 0;
  $('#library').replaceChildren(header, h('div', { class: 'stats', 'data-drawn': drawn }, !stats
    ? h('p', { class: 'empty' }, sync.running ? 'Counting your reading days…' : 'Your reading days appear here after the next sync.')
    : [streakOf(stats), h('div', { class: 'more' },
      near && h('button', { class: 'near', onclick: () => openBook(near.book) },
        h('small', {}, 'Closest to the end'), h('strong', {}, near.title), meter(near.progress), h('small', {}, `${near.left} left`)),
      h('dl', {}, [['Longest streak', dayCount(stats.longest)], [`Read in ${new Date().toLocaleDateString('en-GB', { month: 'long' })}`, dayCount(stats.month)],
        ['Last seven days', hours(stats.minutes)]].map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value)))))]));
  $('.stats').scrollTop = top;
}

const hours = (minutes) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`);
const dayCount = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;

function streakOf({ streak, today, week }) {
  const word = (day, weekday) => new Date(`${day}T12:00`).toLocaleDateString('en-GB', { weekday });
  const next = today ? 'You have read today.' : streak ? `Read today to make it ${streak + 1}.` : 'Read today to start.';
  return h('section', { class: 'streak' }, h('b', {}, String(streak)), h('span', {}, `${streak === 1 ? 'day' : 'days'} in a row`),
    h('ol', { 'aria-label': 'The last seven days' }, week.map(({ day, read }, i) => h('li', {
      class: read ? 'read' : i === 6 ? 'open' : '', 'aria-label': `${word(day, 'long')}: ${read ? 'read' : i === 6 ? 'not yet' : 'not read'}`,
    }, h('i'), h('small', {}, word(day, 'narrow'))))),
    h('p', {}, next));
}

/** For someone who reads without GitHub. One element, so drawing the library again leaves it alone. */
const invitation = h('div', { class: 'invitation' }, h('h2', {}, 'Bring your own books'),
  h('p', {}, 'Keep your EPUBs in a private GitHub repository, with your place and your notes.'),
  h('button', { class: 'primary', onclick: connectGitHub }, 'Connect GitHub'));

/** The card that is already there, if it would look the same. */
function keep(item, make) {
  const key = `${make.name} ${item.book.sha}`;
  const looks = JSON.stringify(item);
  if (cards.get(key)?.looks !== looks) cards.set(key, { looks, node: make(item) });
  return cards.get(key).node;
}

const syncedAt = () => {
  const last = sync.lastSync && new Date(sync.lastSync);
  const today = last && last.toDateString() === new Date().toDateString();
  return last && last.toLocaleString([], today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
};
const openFolder = (name) => () => { folder = name; watchForBack(); showLibrary(); };

/** On the iPhone Duo the strip below the clock holds what is in the header elsewhere. */
function libraryRail() {
  if (!hasRail()) { rail.replaceChildren(); return; }
  const item = (name, label, onclick, props = {}) => h('button', { class: 'place', onclick, ...props }, glyph(name), h('small', {}, label));
  rail.replaceChildren(
    item('book', 'Books', openFolder('epubs'), { 'aria-pressed': String(folder === 'epubs') }),
    item('archive', 'Archive', openFolder('archive'), { 'aria-pressed': String(folder === 'archive') }),
    item('stats', 'Stats', openFolder('stats'), { 'aria-pressed': String(folder === 'stats') }),
    h('span', { class: 'gap' }),
    !sync.account ? item('sync', 'Connect', connectGitHub, { 'aria-label': 'Connect GitHub' }) : item('sync', sync.running ? 'Syncing…' : sync.lastSync && new Date(sync.lastSync).toDateString() === new Date().toDateString() ? syncedAt() : 'Sync',
      () => sync.refresh(), { 'aria-label': 'Sync now', disabled: Boolean(sync.running) }),
    item('more', 'Settings', libraryMenu));
}

function libraryHeader() {
  const status = !sync.account ? 'Everything stays on this phone' : sync.running ? 'Syncing…' : sync.error ? explain(sync.error)
    : syncedAt() ? `Synced ${syncedAt()}` : 'Not synced yet';
  return h('header', { class: sync.error ? 'problem' : '' },
    h('div', { class: 'bar-row' },
      h('div', { class: 'places', role: 'tablist' }, [['epubs', 'Books'], ['archive', 'Archive'], ['stats', 'Stats']].map(([name, label]) => h('button', {
        role: 'tab', 'aria-selected': String(folder === name), onclick: openFolder(name),
      }, label))),
      sync.account && icon('sync', 'Sync now', () => sync.refresh(), { disabled: Boolean(sync.running) }),
      icon('more', 'Menu', libraryMenu)),
    h('small', { role: 'status' }, status),
    sync.error?.status === 401 ? h('button', { class: 'button', onclick: () => showSetup(sync.account) }, 'Sign in again') : null);
}

const cover = ({ url, title, author }) => h('div', { class: 'cover' }, url ? h('img', { src: url, alt: '' })
  : h('span', { class: 'plain' }, h('b', {}, title), author ? h('i', {}, author) : null));
const meter = (progress) => h('div', { class: 'meter' }, h('i', { style: `width:${percent(progress)}` }));

function card(item) {
  const { book, ready, progress, title, about } = item;
  return h('button', { class: 'card', onclick: () => openBook(book) }, cover(item), progress ? meter(progress) : null, item.url && h('strong', {}, title),
    h('small', {}, !ready ? 'Tap to download' : progress >= 0.995 ? 'Finished' : progress ? [percent(progress), item.left && `${item.left} left`].filter(Boolean).join(' · ') : opening(item)));
}

/** What a new book says about itself, with the time it takes, unless it gives one. */
const opening = ({ about, left }) => (/\d\s*(min|h)\b/.test(about ?? '') ? about : [about || 'New', left].filter(Boolean).join(' · '));

/** The book in progress, large and first, so carrying on is one tap. */
function resumeCard(item) {
  return h('button', { class: 'card resume', onclick: () => openBook(item.book) }, cover(item), h('div', { class: 'about' },
    h('small', {}, 'Continue reading'), h('strong', {}, item.title), item.author && item.author !== item.title ? h('span', {}, item.author) : null,
    meter(item.progress), h('small', {}, [`${percent(item.progress)} read`, item.left && `${item.left} left`].filter(Boolean).join(' · '))));
}

function emptyShelf() {
  if (sync.running) return h('p', { class: 'empty' }, 'Loading your books…');
  if (folder === 'archive') return h('p', { class: 'empty' }, 'Books you finish and archive appear here.');
  const { repo } = sync.account;
  return h('div', { class: 'empty' }, glyph('book'), h('h2', {}, 'No books yet'),
    h('p', {}, `Choose EPUBs on this phone, or add them to the epubs folder of ${repo}.`),
    h('button', { class: 'button', onclick: pickBooks }, 'Add a book'));
}

function libraryMenu() {
  const item = (title, detail, onclick) => h('button', { onclick }, h('div', {}, title), detail ? h('small', {}, detail) : null);
  const { owner, repo } = sync.account ?? {};
  sheet('Settings', h('div', { class: 'list' },
    sync.account && item('Add a book', 'Choose EPUBs on this phone. They go to your library on GitHub.', () => { closeLayer(); pickBooks(); }),
    item(`Night mode: ${{ auto: `like the ${PHONE}`, true: 'on', false: 'off' }[settings.night]}`, `Light text on black. Like the ${PHONE} means it follows ${onAndroid ? 'the dark theme of Android' : 'Light and Dark in iOS'}.`, async () => {
      await change('night', { auto: true, true: false, false: 'auto' }[settings.night]); libraryMenu();
    }),
    item(`Warm light: ${{ off: 'off', evening: 'in the evening', always: 'always' }[settings.warm]}`, 'Takes out blue light. In the evening means from 20:00 to 7:00.', async () => {
      await change('warm', { off: 'evening', evening: 'always', always: 'off' }[settings.warm]); libraryMenu();
    }),
    onAndroid && !onHomeScreen() && item('Install Pagefold', 'Full screen, offline, and with an icon on your Home Screen', installFromMenu),
    item('How to turn pages and take notes', null, () => { closeLayer(); showGuide(); }),
    ...(!sync.account ? [item('Connect GitHub', 'For your own books, and to share your place and notes with an e-reader', () => { closeLayer(); connectGitHub(); })] : [
    item('Guide books', 'Reading, setting up GitHub, and a sample newspaper', showGuides),
    item('Sign in again', `Connected to ${owner}/${repo}`, () => { closeLayer(); showSetup(sync.account); }),
    item('Sign out', 'Removes your books and sign-in from this phone', signOut)]),
    item('Suggest an improvement', 'Or report a problem', suggest),
    item(`Version ${VERSION}`, `${DATE ? `Updated ${new Date(`${DATE}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Not published'} (${COMMIT}). See what is new.`,
      () => window.open(`${SOURCE}/blob/main/CHANGELOG.md`, '_blank', 'noopener,noreferrer')),
    h('div', { class: 'item' }, h('small', {}, 'Pagefold is free and open source. ', link(SOURCE, 'Get help or see the code')), h('small', {}, describeScreen()))), 'Back to the library');
}

const picker = h('input', { type: 'file', accept: '.epub,application/epub+zip', multiple: true, hidden: true });
picker.addEventListener('change', async () => {
  const chosen = [...picker.files];
  await addBooks(chosen);
  picker.value = ''; // so the same file can be chosen again
});
const pickBooks = () => { if (!picker.isConnected) document.body.append(picker); picker.click(); };

/** Puts files on the shelf and says what became of them. */
async function addBooks(chosen) {
  if (!chosen.length) return;
  toast('Adding…');
  const added = [];
  const refused = [];
  for (const file of chosen) {
    try { added.push(await sync.addBook(file.name, await file.arrayBuffer())); } catch (error) { refused.push([file.name, error.message]); }
  }
  const fresh = added.filter((b) => !b.known);
  if (fresh.length) sync.refreshAgain();
  toastBox.hidden = true;
  if (refused.length) {
    dialog(fresh.length ? `${fresh.length} of ${chosen.length} added` : 'Not added', h('div', {}, refused.map(([name, why]) => h('p', {}, h('strong', {}, name), h('br'), why))), [['OK', null, true]]);
  } else if (added.length > 1) toast(fresh.length ? `${fresh.length} ${fresh.length === 1 ? 'book' : 'books'} added` : 'These books are already in your library');
  else {
    const [book] = added;
    const { title } = await describe(book.sha).catch(() => ({}));
    toast(`${title || book.name} ${book.known ? `is already in your ${book.folder === 'archive' ? 'archive' : 'library'}` : 'added'}`, 'Read', () => openBook(book));
  }
}

/** Books that another Android app shared with Pagefold. Without a library they wait for one. */
async function addShared() {
  if (!sync.account) { if (await takeShared(true)) toast('Connect GitHub to add the book you shared', 'Connect', connectGitHub); return; }
  await addBooks(await takeShared());
}

function installFromMenu() {
  if (canInstall()) { askInstall(); return; }
  dialog('Install Pagefold', h('p', {}, 'Open your browser’s menu, choose “Add to Home screen” or “Install app”, then tap “Install”. Your books and your place come along.'), [['OK', null, true]]);
}

/** Opens a form on GitHub, where the person writes and sends it. Fills in the device and nothing about the library. */
function suggest() {
  // Newer versions of iOS report an old number as their own. The one of Safari is right, where it is given.
  const system = onAndroid ? `Android, ${/(?:SamsungBrowser|Firefox|Chrome)\/\d+/.exec(navigator.userAgent)?.[0] ?? 'which browser?'}`
    : onIPhone ? `iOS ${/Version\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? '(which version?)'}` : null;
  const device = [system, onHomeScreen() ? 'Home Screen app' : 'browser', describeScreen(), `Pagefold ${VERSION} (${COMMIT})`].filter(Boolean).join(', ');
  const open = (template) => () => window.open(`${SOURCE}/issues/new?${new URLSearchParams({ template, device })}`, '_blank', 'noopener,noreferrer');
  dialog('Suggest an improvement', h('div', {},
    h('p', {}, 'This opens a form on GitHub, where you write and send it. You need a free GitHub account.'),
    h('p', {}, h('strong', {}, 'Everyone can read it there,'), ' so leave out anything private.'),
    h('p', {}, h('small', {}, `Already filled in: ${device}`))), [
    ['Cancel'], ['Report a problem', open('bug_report.yml')], ['Suggest', open('feature_request.yml'), true],
  ]);
}

/** The books that come with the app, for someone whose library holds their own. */
async function showGuides() {
  // A library made by Pagefold has them as books. Those are the ones with the place and the notes.
  const own = new Map([...sync.bySha.values()].map((b) => [b.name, b]));
  const stored = new Set(await files.keys());
  const items = await Promise.all(GUIDES.map((g) => shelfItem(own.get(g.name) ?? g, stored)));
  sheet('Guide books', h('div', { class: 'shelf' }, items.map((i) => card(i))), 'Back to the library');
}

async function signOut() {
  const waiting = (await books.all()).filter((b) => b.progressDirty || b.notesDirty || sync.added.some((a) => a.sha === b.sha)).length;
  dialog('Sign out?', h('p', {}, waiting
    ? `${waiting} ${waiting === 1 ? 'book has' : 'books have'} something that is not on GitHub yet: the book itself, notes or progress. Signing out deletes it.`
    : 'This removes your sign-in and the downloaded books from this phone. Everything on GitHub stays.'), [
    ['Cancel'], ['Sign out', async () => { await clearAll(); location.reload(); }, true],
  ]);
}

/** The tap zones, drawn over the page. Shown with the first book, and from the settings. */
function showGuide() {
  const message = toastBox;
  const waiting = !message.hidden;
  message.hidden = true;
  const close = () => { closeLayer(); message.hidden = !waiting; kv.set('guided', true); };
  layer.replaceChildren(h('div', { class: 'guide', role: 'dialog', 'aria-label': 'How to read', onclick: close },
    h('div', { class: 'zone menu' }, h('strong', {}, 'Menu'), h('small', {}, 'Tap the top or bottom edge'), h('small', {}, 'Slide along the left edge for brightness, the right for warmth')),
    h('div', { class: 'zone corner' }, glyph('place'), h('small', {}, 'Bookmark')),
    h('div', { class: 'zone previous' }, glyph('back'), h('small', {}, 'Back')),
    h('div', { class: 'zone forward' }, glyph('next'), h('strong', {}, 'Next page'), h('small', {}, onAndroid ? 'Tap here, or swipe from the middle' : 'Tap here, or swipe'),
      h('hr'), glyph('note'), h('strong', {}, 'Hold a word'), h('small', {}, 'Then drag to highlight or add a note')),
    h('div', { class: 'zone end' }, h('button', { class: 'primary' }, 'Start reading'))));
}

// ---- reading -------------------------------------------------------------------------------

let pushTimer;
let moved = false; // has the reader turned a page since opening?
let openings = 0;

async function openBook(book) {
  let opened = false;
  const mine = ++openings; // a slow download must not open over the book that was tapped after it
  try {
    toast('Opening…', null, null, 180_000);
    const data = await sync.download(book.sha);
    if (mine !== openings) return;
    closeLayer(); // the guides open from a sheet
    if (book.folder === 'archive') await sync.update(book.sha, (b) => { b.keep = true; });
    await describe(book.sha);
    const epub = await Epub.open(data);
    await sync.update(book.sha, (b) => { b.rel = book.rel; });
    if (mine !== openings) { epub.close(); return; }
    current = book;
    timedBook = { title: epub.title, author: epub.author, language: epub.language, md5: bookChecksum(data) };
    opened = true;
    moved = false;
    followed = 0;
    view.hidden = false;
    $('#library').hidden = true;
    await reader.open(epub);
    const record = await sync.book(book.sha);
    await loadAnnotations();
    // The saved position first, so the book opens at once, then whatever is newer elsewhere.
    const known = await sync.latestPosition(book.sha, record.position?.timestamp ?? 0, false);
    await reader.goTo(known ?? record.position ?? { progress: 0 });
    if (current !== book) return; // left again meanwhile
    if (known) {
      await sync.update(book.sha, (b) => { b.reviewed = Math.max(b.reviewed ?? 0, known.timestamp); });
      resumed(known);
    }
    else toastBox.hidden = true;
    reader.countPages();
    keepAwake();
    if (!await kv.get('guided')) showGuide();
    checkOtherDevices(known?.timestamp ?? record.position?.timestamp ?? 0);
  } catch (error) {
    if (mine !== openings || (opened && current !== book)) return; // left before it was open
    if (current) closeBook();
    toast(explain(error));
  }
}

const deviceName = (position) => (position.source === 'KOReader' ? 'your e-reader' : 'your other phone');

function resumed(position, how = 'exact') {
  const message = `${how === 'approximate' ? 'Resumed near' : 'Resumed at'} ${percent(position.progress)} from ${deviceName(position)}`;
  if (reader.history.length) toast(message, 'Go back', () => { moved = true; reader.back(); });
  else toast(message);
}

async function checkOtherDevices(since, manual = false) {
  const { sha } = current;
  if (guide(sha)) return;
  try {
    if (manual && !navigator.onLine) throw new TypeError('offline');
    await sync.pullAnnotations(sha).catch((error) => { // the place matters more, unless nothing can be reached
      if (manual && (error.status === 401 || error instanceof TypeError || error.name === 'TimeoutError')) throw error;
      console.warn(error);
    });
    if (current?.sha !== sha) return;
    await loadAnnotations();
    const record = await sync.book(sha);
    const newer = await sync.latestPosition(sha, manual ? 0 : Math.max(since, record.position?.timestamp ?? 0, record.reviewed ?? 0));
    if (!newer || current?.sha !== sha) { if (manual) toast('No other position found'); return; }
    await sync.update(sha, (b) => { b.reviewed = Math.max(b.reviewed ?? 0, newer.timestamp); });
    const go = async () => { reader.remember(); resumed(newer, await reader.goTo(newer)); };
    // Not under someone who is marking or writing something.
    if (moved || manual || reader.selection || layer.querySelector('.box')) toast(`${percent(newer.progress)} on ${deviceName(newer)}`, 'Go there', go);
    else await go();
  } catch (error) { if (manual) toast(explain(error)); }
}

async function loadAnnotations() {
  if (!current) return;
  const { sha } = current;
  const [record, backup] = [await sync.book(sha), await sync.sidecar(sha)];
  if (current?.sha !== sha) return;
  const mine = record.annotations.filter((a) => !a.deleted);
  const theirs = (backup?.annotations ?? []).map((a, i) => ({ ...a, id: `kindle-${i}`, kindle: true }));
  reader.setAnnotations([...theirs, ...mine]);
}

async function closeBook() {
  speaker?.close();
  speaker = null;
  showSpeaker();
  const { sha } = current ?? {};
  keepTime();
  closeLayer();
  toastBox.hidden = true;
  clearTimeout(pushTimer);
  pushTimer = null;
  current = null;
  view.hidden = true;
  reader.close();
  await Promise.all([sync.writes, sync.timing]);
  if (updateReady) { location.reload(); return; } // what is waiting is sent right after
  await showLibrary();
  if (sha) sync.push(sha).then(() => sync.pushTime()).catch(() => {}).finally(() => { if (!current) showLibrary(); });
}

function onPage(place) {
  renderStatus(place);
  if (speaker && !reader.relaying) speaker.follow();
  if (!current || !moved || reader.relaying) return; // folding the phone is not reading
  const { sha } = current;
  sync.savePosition(sha, reader.position());
  // Every push is a commit, so page turns are collected for two minutes. Leaving the app pushes at once.
  pushTimer ??= setTimeout(() => { pushTimer = null; sync.push(sha).catch(() => {}); }, 120_000);
}

function renderStatus(place) {
  const here = `${reader.section} ${reader.page}`;
  if (shownPage !== here || !shownAt) { shownPage = here; shownAt = Date.now(); shownChars = place.shown; }
  keepTime(place, here);
  const metric = settings.footer ? metricButton(place) : null;
  statusBar.dataset.place = `${pagesOf(place).join(' / ')} ${percent(place.progress)}`;
  statusBar.replaceChildren(...[metric].filter(Boolean));
  const marked = reader.bookmarksHere().length > 0;
  ribbon.classList.toggle('on', marked);
  readerRail(place, marked);
  document.body.classList.toggle('two-up', place.cols === 2);
}

function pagesOf({ exact, cols, page, pages }) {
  return [`${exact ? '' : '~'}${cols === 2 ? `${page}–${Math.min(page + 1, pages)}` : page}`, pages];
}

/** What can be shown about this page: name, value and what it means. */
function metrics(place) {
  const { chapter, book } = timeLeft(place);
  const [page, pages] = pagesOf(place);
  return [
    chapter && ['chapter', chapter, 'left in chapter'], book && ['book', book, 'left in book'],
    ['page', page, `of ${pages}`], ['percent', percent(place.progress), 'read'], ['none', '', ''],
  ].filter(Boolean);
}

/** All of it, for the menu. */
function facts(place) {
  const { chapter, book } = timeLeft(place);
  const left = chapter ? `${chapter} left in chapter, ${book} in book` : book && `${book} left in book`;
  return [`Page ${pagesOf(place).join(' of ')} · ${percent(place.progress)}`, left].filter(Boolean);
}

/** One number, as on a Kindle. A tap shows the next one, and after the last one nothing. */
function metricButton(place) {
  const all = metrics(place);
  // The last chapter has no time of its own, and the last page none at all.
  const shown = all.find(([name]) => name === settings.metric) ?? all[0];
  const [, value, label] = shown;
  return h('button', { class: 'metric', 'aria-label': `${value ? `${value} ${label}` : 'Nothing shown'}. Tap for the next number`, onclick: () => {
    settings = { ...settings, metric: all[(all.indexOf(shown) + 1) % all.length][0] };
    kv.set('settings', settings);
    renderStatus(reader.location());
  } }, value && [h('b', {}, value), ' ', h('small', {}, label)]);
}

/** Menu, progress, one number and bookmark in the strip, so the text gets the full height. The progress line turns the page. */
function readerRail(place, marked) {
  if (!hasRail()) { rail.replaceChildren(); return; }
  rail.replaceChildren(...[
    icon('more', 'Menu', showMenu),
    h('button', { class: 'progress', 'aria-label': 'Next page', onclick: () => turn(1) }, settings.footer && h('span', { class: 'track' },
      h('span', { class: 'bar' }, h('i', { style: `height:${place.progress * 100}%` }),
        reader.chapterStarts().map((at) => h('b', { class: at < place.progress ? 'read' : '', style: `top:${at * 100}%` }))), h('span', { class: 'chapter' }, place.chapter))),
    settings.footer && metricButton(place),
    icon('place', 'Bookmark this page', toggleBookmark, { 'aria-pressed': String(marked) })].filter(Boolean));
}

async function turn(direction) {
  moved = true;
  followed = 0;
  if (direction > 0) measurePace();
  keepAwake();
  await (direction > 0 ? reader.next() : reader.previous());
}

function finished() {
  if (guide(current.sha) && !sync.account) {
    dialog('The end', h('p', {}, 'Connect GitHub to read your own books here. You can also do it later from the library.'), [
      ['Library', closeBook], ['Connect GitHub', async () => { await closeBook(); connectGitHub(); }, true],
    ]);
    return;
  }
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

// How fast this person reads, in characters a minute. Measured from page turns and kept on the phone.
let pace = { rate: 0, pages: 0 };
let shownAt = 0;
let shownPage = '';
let shownChars = 0;

// How long pages are on screen, kept like KOReader keeps it for its statistics.
let timedBook = null;
let onScreen = null; // { here, at, page, pages, cols }

/** The page on screen changed, or without a place, nobody reads any more. */
function keepTime(place, here) {
  if (place && onScreen?.here === here) { Object.assign(onScreen, { page: place.page, pages: place.pages }); return; } // counted meanwhile
  const { at, page, pages, cols } = onScreen ?? {};
  // Two pages side by side share the time.
  const seconds = onScreen && timedBook ? Array.from({ length: cols }, () => timed(at, at + (Date.now() - at) / cols)) : [];
  const views = seconds.map((s, i) => [Math.min(page + i, pages), Math.floor(at / 1000) + i * s, s, pages]).filter(([, , s]) => s);
  onScreen = place && current && !document.hidden ? { here, at: Date.now(), page: place.page, pages: place.pages, cols: place.cols } : null;
  if (views.length) sync.saveTime({ ...timedBook, pages, notes: reader.annotations.filter((a) => a.note).length, highlights: reader.annotations.filter((a) => a.pos0).length }, views).catch(() => {});
}

function measurePace() {
  const minutes = (Date.now() - shownAt) / 60_000;
  const rate = shownChars / minutes;
  // Skimming, breaks and near-empty pages say nothing about reading.
  if (shownAt && shownChars > 150 && rate > 200 && rate < 4000) {
    pace = { rate: pace.pages ? pace.rate * 0.85 + rate * 0.15 : rate, pages: pace.pages + 1 };
    kv.set('pace', pace);
  }
  shownAt = 0;
}

// Adults read about 238 words a minute (Brysbaert 2019), with the space about 6 characters each.
const USUAL = 1430;
const SURE = 8; // pages until only the measured pace counts

function minutesFor(chars) {
  const measured = Math.min(pace.pages, SURE);
  return chars / ((pace.rate * measured + USUAL * (SURE - measured)) / SURE);
}

/** "12 min" or "2 h 5 min". Hours get rounder, because nobody reads that evenly. */
function duration(chars) {
  const minutes = minutesFor(chars);
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
  const rounded = Math.round(minutes / 5) * 5;
  return `${Math.floor(rounded / 60)} h${rounded % 60 ? ` ${rounded % 60} min` : ''}`;
}

/** For the chapter and the book from the top of this page. In the last chapter both are the same, so only the book. */
function timeLeft({ unread, after, atEnd }) {
  if (atEnd || unread + after <= 0) return { chapter: '', book: '' };
  return { chapter: after > 0 && unread > 1 ? duration(unread) : '', book: duration(unread + after) };
}

/** Text length of every book on the phone, for the library. One after the other, so nothing waits for it. */
let measuring = false;
async function measureBooks() {
  if (measuring) return;
  measuring = true;
  try {
    for (const { sha } of [...sync.library('epubs'), ...sync.library('archive')]) {
      if (current) return;
      if ((await sync.book(sha)).chars !== undefined) continue;
      const data = await sync.stored(sha);
      if (!data) continue;
      let chars = 0; // stays so for a book that cannot be read, or it would be tried again and again
      try {
        const book = await Epub.open(data);
        chars = await textLength(book);
        book.close();
      } catch { /* the book says what is wrong when it is opened */ }
      await sync.update(sha, (b) => { b.chars = chars; });
      sync.changed();
      await new Promise((resolve) => { setTimeout(resolve, 30); });
    }
  } finally { measuring = false; }
}

let wakeLock;
let sleepTimer;
/** The screen stays on while someone reads: until ten minutes after the last page turn. */
async function keepAwake() {
  clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => { wakeLock?.release().catch(() => {}); wakeLock = null; }, 600_000);
  if (wakeLock && !wakeLock.released) return;
  if (!current || document.hidden) return;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
}

// ---- reading menus -------------------------------------------------------------------------

const LIGHT = ['night', 'warm', 'warmth', 'bright'];

async function change(key, value) {
  settings = { ...settings, [key]: value };
  applySettings();
  await kv.set('settings', settings);
  if (current && !LIGHT.includes(key)) {
    reader.settings = settings;
    await reader.restyle();
  }
}

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const nightNow = () => (settings.night === 'auto' ? systemDark.matches : settings.night);

function applySettings() {
  followTextSize();
  document.documentElement.classList.toggle('night', nightNow());
  showWarmth();
  view.classList.toggle('no-footer', !settings.footer);
}

// Each colour is what is left of white. The strongest keeps about a sixth of the blue.
const WARMTH = { 1: [255, 226, 190], 2: [255, 196, 137], 3: [255, 147, 41] };

function warmNow() {
  const hour = new Date().getHours();
  return settings.warm === 'always' || (settings.warm === 'evening' && (hour >= 20 || hour < 7));
}

function showWarmth() {
  const on = warmNow();
  const light = (on ? WARMTH[settings.warmth] : [255, 255, 255]).map((c) => Math.round((c * settings.bright) / 100));
  warmLight.hidden = !on && settings.bright === 100;
  warmLight.style.background = `rgb(${light})`;
  // What iOS paints around the page is not under the filter, so it gets the finished colour.
  const paper = `#${(nightNow() ? [0, 0, 0] : [246, 245, 241]).map((c, i) => Math.round((c * light[i]) / 255).toString(16).padStart(2, '0')).join('')}`;
  document.documentElement.style.background = paper;
  try { localStorage.setItem('look', JSON.stringify({ night: settings.night, was: nightNow(), paper })); } catch { /* only the next start screen needs it */ }
  $('meta[name=theme-color]').content = paper;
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
    choice('Font', 'font', [['serif', 'Serif'], ['sans', 'Sans'], !onAndroid && ['system', 'New York'], ['book', 'Book']].filter(Boolean)),
    choice('Alignment', 'align', [['auto', 'Auto'], ['justify', 'Justify'], ['left', 'Left']]),
    choice('Hyphenation', 'hyphens', [[true, 'On'], [false, 'Off']]),
  ],
  Display: () => [
    choice('Night mode', 'night', [['auto', 'Auto'], [true, 'On'], [false, 'Off']]),
    stepper('Brightness', 'bright', 20, 100, 10),
    choice('Warm light', 'warm', [['off', 'Off'], ['evening', 'Evening'], ['always', 'Always']]),
    settings.warm !== 'off' && choice('Warmth', 'warmth', [[1, 'Low'], [2, 'Medium'], [3, 'High']]),
    choice('Pictures', 'gray', [[true, 'Gray'], [false, 'Color']]),
    choice('Page turn', 'animate', [[false, 'Instant'], [true, 'Slide']]),
  ],
};
let tab = 'Text';

function choice(label, key, options) {
  return h('div', { class: 'option' }, h('span', {}, label), h('div', { class: 'choices' }, options.map(([value, name]) => h('button', {
    'aria-pressed': String(settings[key] === value), class: key === 'font' ? `face-${value}` : '', onclick: async () => { await change(key, value); showMenu(); },
  }, name))));
}

function stepper(label, key, min, max, step) {
  const set = async (sign) => {
    await change(key, Math.min(max, Math.max(min, Number((settings[key] + sign * step).toFixed(2)))));
    showMenu();
  };
  return h('div', { class: 'option' }, h('span', {}, label), h('div', { class: 'choices steps-by' },
    h('button', { 'aria-label': `Decrease ${label}`, onclick: () => set(-1) }, '−'), h('output', {}, String(settings[key])),
    h('button', { 'aria-label': `Increase ${label}`, onclick: () => set(1) }, '+')));
}

function showMenu() {
  toastBox.hidden = true;
  const place = reader.location();
  layer.replaceChildren(
    h('button', { class: 'scrim', 'aria-label': 'Close menu', onclick: closeLayer }),
    h('nav', { class: 'panel up' },
      h('div', { class: 'bar-row' },
        icon('back', 'Back to library', closeBook),
        h('div', { class: 'heading' }, reader.book.title || current.name),
        canSpeak && icon('speak', 'Read aloud', () => { closeLayer(); readAloud(); }),
        icon('undo', 'Previous location', () => { closeLayer(); moved = true; reader.back(); }, { disabled: !reader.history.length }),
        !guide(current.sha) && icon('sync', 'Position on other devices', () => { closeLayer(); checkOtherDevices(0, true); })),
      h('div', { class: 'facts' }, h('div', {}, place.chapter), ...facts(place).map((line) => h('small', {}, line))),
      h('div', { class: 'tabs' }, [['Contents', showContents], ['Notes', showNotes], ['Search', showSearch], ['Go to', showSkim]]
        .map(([name, run]) => h('button', { onclick: run }, name)))),
    h('div', { class: 'panel down' },
      h('div', { class: 'options' }, TABS[tab]().filter(Boolean)),
      h('div', { class: 'tabs', role: 'tablist' }, Object.keys(TABS).map((name) => h('button', {
        role: 'tab', 'aria-selected': String(name === tab), onclick: () => { tab = name; showMenu(); },
      }, name)))),
  );
  return place;
}

function sheet(title, content, back = 'Back to the page') {
  layer.replaceChildren(h('div', { class: 'sheet' },
    h('div', { class: 'bar-row', style: 'border-bottom:2px solid var(--line)' }, icon('back', back, closeLayer), h('div', { class: 'heading' }, title)),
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
  const all = canShare && items.some((a) => a.pos0) && h('button', { onclick: shareNotes }, h('strong', {}, 'Share all as a file'));
  sheet('Highlights, notes and bookmarks', h('div', { class: 'list' }, all, items.length ? items.map((a) => h('button', {
    onclick: () => go(() => reader.goTo({ xpointer: a.pos0 ?? a.page, passage: a.pos0 && a.text, progress: a.fraction ?? 0 })),
  }, a.pos0 ? h('blockquote', {}, a.text ?? '') : h('div', {}, `Bookmark ${a.text ?? ''}`), a.note ? h('div', {}, a.note) : null,
  h('small', {}, [a.kindle ? 'Kindle' : PHONE === 'iPhone' ? PHONE : 'Phone', a.chapter, a.datetime].filter(Boolean).join(' · '))))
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
  const chars = reader.texts.reduce((sum, t) => sum + t.length, 0);
  const at = (progress) => `${percent(progress)}${progress < 0.995 && chars ? ` · ${duration(chars * (1 - progress))} left` : ''}`;
  const label = h('p', {}, at(reader.location().progress));
  const slider = h('input', { type: 'range', min: '0', max: '1000', 'aria-label': 'Position in the book' });
  slider.value = reader.location().progress * 1000;
  let timer;
  slider.addEventListener('input', () => {
    if (timer === undefined) reader.remember();
    label.textContent = at(slider.value / 1000);
    clearTimeout(timer);
    timer = setTimeout(() => { if (!current) return; moved = true; reader.goToFraction(slider.value / 1000); }, 120);
  });
  layer.replaceChildren(h('button', { class: 'scrim', 'aria-label': 'Close menu', onclick: closeLayer }), h('div', { class: 'panel down' }, h('div', { class: 'skim' }, label, slider)));
}

// ---- highlights and notes ------------------------------------------------------------------

async function save(annotation) {
  const { sha } = current;
  try { await sync.saveAnnotation(sha, annotation); } catch (error) { toast(`This could not be saved: ${error.message}`); return; }
  await loadAnnotations();
  // The plugin also waits about five seconds, so an edit right after is one commit.
  clearTimeout(save.timer);
  save.timer = setTimeout(() => sync.push(sha).catch(() => {}), 5000);
}

function editNote(annotation) {
  const input = h('textarea', { placeholder: 'Your note', 'aria-label': 'Your note' });
  input.value = annotation.note ?? '';
  const keep = () => {
    const note = input.value.trim();
    const existing = annotation.id && !annotation.kindle;
    const { kindle, updated, note: _, ...rest } = annotation;
    save({ ...rest, ...(note ? { note } : {}), id: existing ? annotation.id : randomId(8),
      datetime: existing ? annotation.datetime : stamp(), ...(existing ? { datetime_updated: stamp() } : {}) });
  };
  // A tap beside it, often only to put the keyboard away, keeps what was written.
  dialog('Note', h('div', {}, h('p', { class: 'quote' }, annotation.text), input), [['Cancel'], ['Save', keep, true]], null, 'high',
    () => { if (input.value.trim() && input.value !== (annotation.note ?? '')) { keep(); toast('Note saved'); } });
  input.focus();
}

/** Two arrows for each end of the selection. `changed` gets the new text. */
function ends(changed) {
  const arrows = (edge, label) => h('div', {}, [[-1, 'back', 'left'], [1, 'next', 'right']].map(([direction, name, side]) => h('button', {
    'aria-label': `Move the ${edge} ${side}`, onclick: () => { reader.adjust(edge, direction); changed(reader.textOf(reader.selection)); },
  }, glyph(name))).toSpliced(1, 0, h('small', {}, label)));
  return h('div', { class: 'ends' }, arrows('start', 'Start'), arrows('end', 'End'));
}

function selectionMenu() {
  const text = reader.selection && reader.textOf(reader.selection);
  if (!text) { reader.clearSelection(); return; }
  let annotation = reader.annotate();
  const done = () => reader.clearSelection();
  const quote = h('p', { class: 'quote' }, text);
  const copy = () => quote.textContent;
  dialog('', h('div', {}, quote, ends((now) => { quote.textContent = now; annotation = reader.annotate(); })), [
    ...(annotation ? [
      ['Highlight', () => save({ ...annotation, id: randomId(8), datetime: stamp() }), true],
      ['Add note', () => editNote(annotation)],
    ] : []),
    ['Copy', () => navigator.clipboard.writeText(copy()).then(() => toast('Copied'), () => toast('Copying is not allowed here'))],
    ['Search', () => showSearch(null, copy())],
    ...(canShare ? [['Share', () => shareQuote(copy())]] : []),
  ], done);
}

function annotationMenu(annotation) {
  let ended = null;
  const quote = h('p', { class: 'quote' }, annotation.text);
  const shown = reader.select(annotation);
  const change = (now) => { quote.textContent = now; ended = reader.annotate(); };
  dialog(annotation.kindle ? 'Kindle highlight' : 'Highlight', h('div', {}, quote, annotation.note ? h('p', {}, annotation.note) : null,
    shown && !annotation.kindle ? ends(change) : null), [
    ...(annotation.kindle ? [['Add my note', () => editNote({ ...annotation, note: '' })]] : [
      ['Delete', () => { ended = null; save({ ...annotation, deleted: true }); }],
      [annotation.note ? 'Edit note' : 'Add note', () => { const now = { ...annotation, ...ended }; ended = null; editNote(now); }],
    ]),
    ...(canShare ? [['Share', () => shareQuote(quote.textContent, annotation.note)]] : []),
    ['Done', null, true],
  ], () => {
    reader.clearSelection();
    // Runs before the buttons above, so they get the new ends too.
    if (ended) setTimeout(() => { if (ended) save({ ...annotation, ...ended, datetime_updated: stamp() }); });
  });
}

let marking = null;
/** One after the other, or a quick second tap would add a second one instead of removing the first. */
function toggleBookmark() {
  marking = (marking ?? Promise.resolve()).then(() => current && bookmarkHere()).catch((error) => toast(explain(error)));
  return marking;
}

async function bookmarkHere() {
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

// ---- reading aloud -------------------------------------------------------------------------

let speaker = null;
const RATES = [0.8, 1, 1.2, 1.4, 1.7];

function readAloud() {
  speaker?.close();
  view.classList.add('speaking'); // makes room for the controls first, which can move the page
  reader.relayout();
  speaker = new Speaker(reader, { changed: showSpeaker, silent: () => toast(onAndroid ? 'The voice did not start. Check that Android has one for this language, under text-to-speech.' : 'iOS did not start the voice. Turn the volume up, then tap Play again.'), spoke: () => { moved = true; keepAwake(); }, rate: settings.rate });
  speaker.play();
}

function showSpeaker() {
  const bar = speakerBar;
  bar.hidden = !speaker?.open;
  if (bar.hidden) {
    if (!view.classList.contains('speaking')) return;
    view.classList.remove('speaking');
    if (current) reader.relayout();
    return;
  }
  bar.replaceChildren(
    icon('back', 'Previous sentence', () => speaker.skip(-1)),
    speaker.playing ? icon('pause', 'Pause', () => speaker.pause()) : icon('play', 'Play', () => speaker.play()),
    icon('next', 'Next sentence', () => speaker.skip(1)),
    h('button', { class: 'rate', 'aria-label': 'Speed', onclick: () => {
      settings = { ...settings, rate: RATES[(RATES.indexOf(settings.rate) + 1) % RATES.length] };
      kv.set('settings', settings);
      speaker.setRate(settings.rate);
    } }, `${settings.rate}×`),
    icon('close', 'Stop reading aloud', () => { speaker.close(); speaker = null; showSpeaker(); }));
}

// ---- sharing -------------------------------------------------------------------------------

const canShare = Boolean(navigator.share);
const share = (data) => navigator.share(data).catch((error) => { if (error.name !== 'AbortError') toast('Sharing did not work'); });

function shareQuote(text, note) {
  const source = [reader.book.title || current.name, reader.book.author?.split('\n')[0]].filter(Boolean).join(', ');
  share({ text: `“${text}”\n— ${source}${note ? `\n\n${note}` : ''}` });
}

/** All highlights and notes of the book as one Markdown file. */
function shareNotes() {
  const name = current.name.replace(/\.epub$/i, '');
  const text = renderNotes({ title: reader.book.title, author: reader.book.author, filename: current.name, annotations: reader.annotations });
  if (!text) return;
  const files = [new File([text], `${name}.md`, { type: 'text/markdown' })];
  share(navigator.canShare?.({ files }) ? { files } : { title: name, text });
}

/** Like KOReader: slide up or down along the left edge for brightness, along the right edge for warmth. Swipes that drift are not slides. */
function slide(start, x, y) {
  const page = $('.clip').getBoundingClientRect();
  // Android takes sideways movements at the very edge for back, so there is more room beside it.
  const reach = Math.max(page.width / 10, onAndroid ? 72 - page.left : 0);
  start.edge ??= start.x < page.left + reach ? 'left' : start.x > page.right - reach ? 'right' : '';
  if (!start.edge) return;
  if (!start.from) { // not sliding yet: only a clearly vertical movement starts it
    const [across, along] = [Math.abs(x - start.x), Math.abs(y - start.y)];
    if (across > 16 && across > along / 3) { start.edge = ''; return; } // a swipe, also if it bends later
    if (along < 45 || across > along / 3) return;
  }
  const steps = Math.trunc((start.y - y) / 30);
  if (steps === start.slid) return;
  start.from ??= settings;
  start.slid = steps;
  if (start.edge === 'left') {
    change('bright', Math.min(100, Math.max(20, start.from.bright + steps * 10)));
    toast(`Brightness ${settings.bright}%`);
  } else {
    const level = Math.min(3, Math.max(0, (start.from.warm === 'off' ? 0 : start.from.warmth) + Math.trunc(steps / 2)));
    settings = { ...settings, warmth: level || settings.warmth };
    change('warm', !level ? 'off' : start.from.warm === 'evening' && warmNow() ? 'evening' : 'always');
    toast(level ? `Warm light ${['low', 'medium', 'high'][level - 1]}` : 'Warm light off');
  }
}

/** Tap, swipe and hold, with KOReader's tap zones. */
function gestures(surface) {
  let start = null;
  let holdTimer;
  let cornerTimer;
  const stop = () => { clearTimeout(holdTimer); clearTimeout(cornerTimer); cornerTimer = null; };

  surface.addEventListener('pointerdown', (event) => {
    if (!toastBox.querySelector('button')) toastBox.hidden = true;
    if (start?.selecting && !event.isPrimary) return; // a thumb that holds the phone
    if (!event.isPrimary || event.button) { start = null; stop(); return; }
    surface.setPointerCapture(event.pointerId);
    start = { x: event.clientX, y: event.clientY, target: event.target, time: event.timeStamp };
    holdTimer = setTimeout(() => {
      const picture = start?.target.closest?.('.flow img, .flow svg');
      if (picture && picture.getBoundingClientRect().width >= 60) { stop(); start = null; showPicture(layer, picture, closeLayer); return; }
      if (start && reader.startSelection(start.x, start.y)) start.selecting = true;
    }, 380);
  });

  surface.addEventListener('pointermove', (event) => {
    if (!start || !event.isPrimary) return;
    const { clientX: x, clientY: y } = event;
    if (start.selecting) {
      reader.extendSelection(x, y);
      // Rest in the bottom right corner to carry a highlight over to the next page.
      // KOReader's corner: an eighth of the page each way. Ending a selection near it is fine.
      const page = $('.clip').getBoundingClientRect();
      const corner = x > page.right - page.width / 8 && y > page.bottom - page.height / 8;
      if (corner && !cornerTimer) {
        cornerTimer = setTimeout(() => {
          if (reader.page < reader.pages - 1) { moved = true; reader.turnTo(reader.page + 1); }
        }, 700);
      } else if (!corner && cornerTimer) { clearTimeout(cornerTimer); cornerTimer = null; }
    } else {
      if (Math.hypot(x - start.x, y - start.y) > 10) clearTimeout(holdTimer);
      slide(start, x, y);
    }
  });

  surface.addEventListener('pointerup', (event) => {
    stop();
    if (!start || !event.isPrimary) return;
    const from = start;
    start = null;
    if (from.selecting) { selectionMenu(); return; }
    if (from.from) return; // it changed the light
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { turn(dx < 0 ? 1 : -1); return; }
    if (Math.abs(dy) > 60) { if (dy > 0 || from.y > innerHeight * 0.75) showMenu(); return; }
    if (Math.hypot(dx, dy) > 14) return;
    const link = from.target.closest?.('[data-href]');
    if (link) { moved = true; follow(link); return; }
    const annotation = reader.annotationAt(from.x, from.y);
    if (annotation) { annotationMenu(annotation); return; }
    if (hasRail() && from.x >= innerWidth - strip()) { turn(1); return; } // beside the clock
    if (from.y < innerHeight / 8 || from.y > innerHeight * 7 / 8) { showMenu(); return; }
    turn(from.x < innerWidth / 4 ? -1 : 1);
  });

  surface.addEventListener('pointercancel', () => { stop(); if (start?.selecting) reader.clearSelection(); start = null; });
  // Two quick taps are two page turns, never iOS's double tap, and a drag only ever marks text or turns the page.
  for (const type of ['touchmove', 'touchend']) surface.addEventListener(type, (event) => { if (event.cancelable) event.preventDefault(); }, { passive: false });
  // Holding a picture or a link must not start dragging it.
  for (const type of ['contextmenu', 'dragstart']) surface.addEventListener(type, (event) => event.preventDefault());
}

// ---- one step back --------------------------------------------------------------------------

let watchForBack = () => {};
let followed = 0; // length of the history after a link in the book, until a page is turned

async function follow(link) {
  const before = reader.history.length;
  await reader.follow(link);
  if (reader.history.length > before) followed = reader.history.length;
}

/** What Android's back gesture and the Escape key do now, or nothing where back leaves the app. */
function wayBack() {
  if (layer.childElementCount) {
    const button = layer.querySelector('.scrim, .sheet .icon, .viewer .icon, .guide');
    return button && (() => button.click());
  }
  if (!$('#setup').hidden) {
    const button = $('#setup .back');
    return button && (() => button.click());
  }
  if (current) return followed && followed === reader.history.length ? () => { followed = 0; reader.back(); } : closeBook;
  return folder === 'epubs' ? null : openFolder('epubs');
}

// ---- start ---------------------------------------------------------------------------------

async function start() {
  const [saved, known] = await Promise.all([kv.get('settings'), kv.get('pace'), sync.load()]);
  settings = { ...DEFAULTS, ...saved };
  pace = known ?? pace;
  applySettings();
  reader = new Reader($('.surface'), settings);
  reader.addEventListener('page', (e) => onPage(e.detail));
  reader.addEventListener('counted', (e) => renderStatus(e.detail));
  reader.addEventListener('end', finished);
  reader.addEventListener('external', ({ detail: href }) => dialog('Open link?', h('p', {}, href), [
    ['Cancel'], ['Open', () => window.open(href, '_blank', 'noopener,noreferrer'), true],
  ]));
  gestures($('.surface'));
  ribbon.addEventListener('click', toggleBookmark);
  // For VoiceOver, which cannot use the tap zones.
  const turned = (direction) => async () => { await turn(direction); $('.page-turned').textContent = facts(reader.location())[0]; };
  $('.to-previous').addEventListener('click', turned(-1));
  $('.to-next').addEventListener('click', turned(1));
  $('.to-menu').addEventListener('click', showMenu);
  guardLayer(layer, [$('#library'), view, rail, speakerBar]);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { if (!onAndroid) wayBack()?.(); return; } // on Android it counts as back
    if (!current || layer.childElementCount || event.metaKey || event.ctrlKey) return;
    if (event.key === ' ' && event.target.closest?.('button')) return; // it presses the button
    if (['ArrowRight', 'PageDown', ' '].includes(event.key)) turn(1);
    else if (['ArrowLeft', 'PageUp'].includes(event.key)) turn(-1);
  });

  watchForBack = watchBack(wayBack);
  for (const place of [layer, $('#setup'), view]) new MutationObserver(watchForBack).observe(place, { childList: true, attributeFilter: ['hidden'] });

  let redraw;
  sync.addEventListener('change', () => {
    clearTimeout(redraw);
    const draw = () => {
      if (current || (!sync.account && !sync.guest) || !$('#setup').hidden) return;
      if (busy()) redraw = setTimeout(draw, 120); else showLibrary();
    };
    redraw = setTimeout(draw, 80);
  });
  document.addEventListener('visibilitychange', () => {
    if (!sync.account && !sync.guest) return;
    if (document.hidden) {
      shownAt = 0; // nobody reads this page now, so it does not count
      shownPage = '';
      keepTime();
      if (current) sync.push(current.sha, true).then(() => sync.pushTime(true)).catch(() => {}); // anything that fails stays queued
    } else comeBack();
  });
  window.addEventListener('online', () => { if (sync.account) sync.refresh(); });
  setInterval(showWarmth, 60_000);
  systemDark.addEventListener('change', applySettings);
  watchScreen({
    changed: () => { if (current && reader.leaves && !reader.loading) renderStatus(reader.location()); else if (!$('#library').hidden) libraryRail(); },
    swipe: (direction) => { if (current && !layer.childElementCount) turn(direction); },
    tap: () => { if (current && !layer.childElementCount) turn(1); },
  });

  const returned = await comingBack();
  // A link that did not start here means nothing to someone who is signed in.
  if (returned && (returned.context || !sync.account)) showSetup(sync.account, Boolean(sync.guest), returned);
  else if (!sync.account && !sync.guest) showSetup();
  else {
    navigator.storage?.persist?.().catch(() => {}); // or iOS may remove the books when space runs low
    await showLibrary();
    sync.refresh();
    await addShared();
    if (returned && navigator.standalone === false) toast(ELSEWHERE, null, null, 15_000);
  }
  watchForUpdates();
}

/** iOS wakes the app where it was left, so everything a launch checks is checked here too. */
async function comeBack() {
  applySettings();
  speaker?.wake();
  keepAwake();
  if (updateReady && !current && !layer.childElementCount && $('#setup').hidden) { location.reload(); return; }
  registration?.update().catch(() => {});
  if (current) {
    if (reader.leaves && !reader.loading) renderStatus(reader.location()); // the time on this page starts again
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

start().catch((error) => {
  const line = $('#splash p');
  if (!line) throw error;
  line.className = 'failed';
  line.textContent = `Pagefold could not start: ${error.message}. Close it and open it again.`;
});
