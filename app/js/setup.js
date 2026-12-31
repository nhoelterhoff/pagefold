// First start: add to the Home Screen, a short welcome, then sign in.
import { WEB_SIGN_IN } from './config.js';
import { askInstall, canInstall, installed, onAndroid, onInstall, onIPhone, PHONE } from './device.js';
import { signIn } from './signin.js';
import { glyph, h, link } from './ui.js';

const root = document.querySelector('#setup');
const PLUGIN = 'https://github.com/nhoelterhoff/githubsync.koplugin';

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

/** Android keeps the books in one place for the browser and the installed app, so this can also wait. */
function installOnAndroid(next, done = false) {
  onInstall((now) => { if (root.dataset.step === 'install' && !root.hidden) installOnAndroid(next, now); });
  const later = h('button', { class: 'quiet', onclick: next }, 'Continue in the browser instead');
  if (done) {
    show({ step: 'install', title: 'Pagefold is on its way', lead: 'Open it from your Home Screen or your list of apps, and connect your books there. It can take a moment to appear.' }, later);
    return;
  }
  show({ step: 'install', title: 'Install Pagefold', lead: 'It then opens like an app: full screen, offline, and with your books kept on this phone.' },
    canInstall() ? h('button', { class: 'primary', onclick: askInstall }, 'Install')
      : h('ol', { class: 'steps pictures' },
        row('dots', 'Open your browser’s menu', 'In Chrome, the three dots next to the address.'),
        row('add', 'Choose “Add to Home screen” or “Install app”', 'Then tap “Install”.'),
        row('book', 'Open Pagefold from your Home Screen')),
    later);
}

/** The two ways to a library. Without `read` there is no third, because the person already reads without one. */
function welcome({ create, connect, read, back }) {
  const way = (name, title, detail, onclick, first) => h('button', { class: first ? 'way first' : 'way', onclick }, glyph(name), h('span', {}, h('strong', {}, title), h('small', {}, detail)));
  show({ step: 'welcome', title: `Your books, on your ${PHONE}`, back,
    lead: 'The same EPUBs here and on your e-reader, with your place and your notes.' },
  way('add', 'Create a new library', 'Pagefold makes a private GitHub repository with a few guides in it.', create, true),
  way('sync', 'Connect my library', 'A repository with your books, such as the one your e-reader uses.', connect),
  h('p', { class: 'fine' }, 'You need a free GitHub account. E-readers use a ', link(PLUGIN, 'KOReader plugin'), '.'),
  read && h('button', { class: 'quiet', onclick: read }, 'Read the guides without GitHub'));
}

/**
 * Calls `finish` with a checked account, which it saves, and whether its library was just created,
 * or with null to read without one. `guest` is someone who already does. `returned` comes back from GitHub's page.
 */
export function setup(finish, account, guest, returned) {
  const stop = () => finish(null);
  // iOS may bring someone who left a Home Screen app back to Safari, which keeps its own data. The code works there.
  const web = WEB_SIGN_IN && navigator.standalone !== true;
  if (account) { signIn({ show, account, web, returned, back: stop, done: finish }); return; }
  const start = (back) => {
    const go = (create) => () => signIn({ show, create, web, back: () => start(back), done: finish });
    welcome({ create: go(true), connect: go(false), read: !guest && stop, back });
  };
  if (returned) signIn({ show, create: Boolean(returned.context?.create), web, returned, back: () => start(guest && stop), done: finish });
  else if (guest) start(stop);
  else if ((onIPhone || onAndroid) && !installed()) {
    const first = () => (onIPhone ? install : installOnAndroid)(() => start(first));
    first();
  } else start();
}

export function closeSetup() { root.hidden = true; root.replaceChildren(); }
