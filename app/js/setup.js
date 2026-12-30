// First start: add to the Home Screen, a short welcome, then sign in.
import { signIn } from './signin.js';
import { glyph, h, link } from './ui.js';

const root = document.querySelector('#setup');
const PLUGIN = 'https://github.com/nhoelterhoff/githubsync.koplugin';

export const installed = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const onIPhone = () => 'standalone' in navigator; // only iOS browsers have this property

function mark() {
  return h('img', { class: 'mark', src: 'icons/icon-192.png', alt: '', width: '76', height: '76' });
}

/** One screen: the title on the left page and the steps on the right one when the phone is unfolded. */
function show({ step, title, lead, back }, ...content) {
  root.dataset.step = step;
  root.replaceChildren(h('div', { class: 'spread' },
    h('div', { class: 'intro' },
      back ? h('button', { class: 'back', onclick: back }, glyph('back'), 'Back') : mark(),
      h('h1', { tabindex: '-1' }, title), lead ? h('p', {}, lead) : null),
    h('div', { class: 'body' }, content)));
  root.hidden = false;
  root.scrollTop = 0;
}

const row = (name, title, ...detail) => h('li', {}, glyph(name), h('div', {}, h('strong', {}, title), detail.length ? h('small', {}, ...detail) : null));

function install(next) {
  const agent = navigator.userAgent;
  const version = Number(agent.match(/Version\/(\d+)/)?.[1] ?? 0);
  const safari = version > 0 && !/CriOS|FxiOS|EdgiOS|GSA|DuckDuckGo/.test(agent);
  // Safari 27 has a menu button to the left of the address, Safari 26 a button with three dots. Before that,
  // and with the tab bar at the top or bottom, Share is in the toolbar.
  const menu = version >= 27 ? ['more', 'Tap the menu button next to the address, then Share'] : ['dots', 'Tap the button with three dots, then Share'];
  const copied = h('small', { role: 'status' });
  show({ step: 'install', title: 'Add Pagefold to your Home Screen', lead: 'It then opens like an app: full screen, offline, and with your books kept on this iPhone.' },
    safari ? null : h('div', { class: 'note' }, h('p', {}, 'This works best in Safari. Copy the address and open it there.'),
      h('button', { class: 'button', onclick: () => navigator.clipboard.writeText(location.href).then(() => { copied.textContent = 'Copied'; }, () => { copied.textContent = location.href; }) }, 'Copy address'), copied),
    h('ol', { class: 'steps pictures' },
      version >= 26 || !safari
        ? row(version >= 26 ? menu[0] : 'share', version >= 26 ? menu[1] : 'Tap Share', ...(version >= 26 ? ['If you see ', glyph('share'), ' in the toolbar, tap that instead.'] : []))
        : row('share', 'Tap Share in the toolbar'),
      row('add', 'Choose “Add to Home Screen”', 'Not there? Scroll down or tap “View More”.'),
      row('check', 'Tap “Add”', 'Leave “Open as Web App” on.'),
      row('book', 'Open Pagefold from your Home Screen', 'You connect your books there, so there is nothing to fill in here.')),
    h('button', { class: 'quiet', onclick: next }, 'Continue in the browser instead'));
}

function welcome(next, read, back) {
  show({ step: 'welcome', title: 'Your books, on your iPhone', back,
    lead: 'Read here, or on an e-reader with KOReader, and go on where you stopped on the other.' },
  h('ul', { class: 'steps pictures' },
    row('place', 'Starts where you stopped', 'It opens each book at the newest position from your e-reader.'),
    row('note', 'Keeps your notes', 'Highlights and notes are saved to your own GitHub repository.'),
    row('book', 'Works offline', 'Your books are on this phone. Changes are sent when you are back online.')),
  h('div', { class: 'pair' }, h('button', { class: 'primary', onclick: read }, 'Start reading'), h('button', { class: 'button', onclick: next }, 'Connect GitHub')),
  h('p', { class: 'fine' }, 'Two short guides are waiting inside. For your own books you need a free GitHub account, and for an e-reader the ', link(PLUGIN, 'KOReader plugin'), '.'));
}

/** Calls `finish` with a checked account, which it saves, or with null to read without one. `direct` skips the welcome. */
export function setup(finish, account, direct) {
  const connect = (back) => signIn({ show, account, back, done: finish });
  if (account || direct) { connect(() => finish(null)); return; }
  const start = (back) => welcome(() => connect(() => start(back)), () => finish(null), back);
  if (onIPhone() && !installed()) {
    const first = () => install(() => start(first));
    first();
  } else start();
}

export function closeSetup() { root.hidden = true; root.replaceChildren(); }
