// Signing in: on GitHub's own page, with a code to type there, or with a token. All end in the same place:
// find the repository with the books, check that Pagefold can read and save there, and call `done`.
import { requestCode, forgetCode, redeem, redeemWeb, Session, SignInError, webAddress } from './auth.js';
import { APP_URL, WEB_SIGN_IN } from './config.js';
import { GitHub } from './github.js';
import { kv } from './store.js';
import { h, link } from './ui.js';

// GitHub fills in the name, the expiry date and the permission from this address.
const NEW_TOKEN = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Pagefold', description: 'Reads books and saves notes and progress from the Pagefold app', expires_in: '366', contents: 'write',
})}`;
const LIBRARY = { name: 'my-library', description: 'Books and notes for KOReader and Pagefold' };
// The same for a new repository, if Pagefold may not create it: only "Create repository" is left to tap.
const NEW_REPOSITORY = `https://github.com/new?${new URLSearchParams({
  ...LIBRARY, visibility: 'private', owner: '@me',
})}`;
const INSTALL = `${APP_URL}/installations/new`;

const offline = (error) => error instanceof TypeError || error.name === 'TimeoutError';

export function parseRepository(text) {
  const [owner, repo] = text.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/(\.git)?\/*$/, '').split('/');
  return owner && repo ? { owner, repo } : null;
}

const button = (label, href, onclick) => Object.assign(link(href, label), { className: 'primary button', onclick });
const step = (title, detail, ...more) => h('li', {}, h('div', {}, h('strong', {}, title), detail ? h('small', {}, detail) : null, ...more));

/** Ways that few people need, behind one quiet line. */
const others = (...ways) => h('details', { class: 'others' }, h('summary', { class: 'quiet' }, 'Other ways to sign in'),
  ways.map(([label, onclick]) => h('button', { class: 'button', onclick }, label)));

function problem() {
  const box = h('p', { class: 'error', role: 'alert' });
  box.hidden = true;
  return Object.assign(box, { say(text) { box.textContent = text; box.hidden = !text; } });
}

/**
 * show(...elements) draws a screen. done(account) is called with a sign-in that works.
 * With `create`, the person wants a new library, which done() hears about as its second argument.
 * With `account`, only the sign-in is replaced: its books and unsent notes stay.
 * `web` offers GitHub's own page, and otherwise a code to type there. `returned` is someone who comes back from it.
 */
export function signIn({ show, done, account, create = false, back, web = false, returned }) {
  let screen = 0; // counts screens, so work for an older one stops

  /** What went wrong and what to do about it. */
  function advice(error, credentials, name) {
    const app = Boolean(credentials?.refresh);
    if (offline(error)) return 'GitHub could not be reached. Check your connection and try again.';
    if (error.status === 401) return app ? 'GitHub ended this sign-in. Go back and sign in again.' : 'GitHub does not accept this token. Copy it again on GitHub, or generate a new one.';
    if (error.status === 404) return app ? `Pagefold has no access to ${name}. Give the GitHub app access to it, or check the spelling.`
      : `This token cannot open ${name}. On GitHub, add it under “Repository access”, or check the spelling.`;
    if (error.message === 'read-only') return app ? `Pagefold can read ${name} but not save to it. Give the GitHub app access to it.`
      : `This token can read ${name} but not save to it. On GitHub, set “Contents” to “Read and write” for this token.`;
    return error.status ? `GitHub answered: ${error.message}` : error.message;
  }

  /** Checks reading and writing before anything is saved. */
  async function check(credentials, { owner, repo }, { made = false, openly = false } = {}) {
    const github = new GitHub({ owner, repo, session: new Session(credentials) });
    const info = await github.info();
    if (!await github.canWrite()) throw new Error('read-only');
    const branch = info.default_branch ?? 'main';
    if (account) { await done({ ...credentials, owner: info.owner.login, repo: info.name, branch }); return; }
    if (info.private === false && !openly) { askPublic(credentials, { owner: info.owner.login, repo: info.name }, made); return; }
    // Only an empty repository gets a first file, because neither app can list one without. Others stay as they are.
    const empty = await github.isEmpty();
    if (empty) {
      await github.addBooksFolder().catch((error) => { throw [403, 404].includes(error.status) ? new Error('read-only') : error; });
    }
    await done({ ...credentials, owner: info.owner.login, repo: info.name, branch }, made || (create && empty));
  }

  /** Books and notes belong in a private place. A new library has to be, for one from before it is a warning. */
  function askPublic(credentials, name, made) {
    screen++;
    const error = problem();
    const full = `${name.owner}/${name.repo}`;
    const retry = (openly) => () => check(credentials, name, { made, openly }).catch((e) => error.say(advice(e, credentials, full)));
    show({ step: 'public', title: 'This repository is public', back: credentials.refresh ? begin : askToken,
      lead: `Anyone can see the books and notes in ${full}. Make it private first.` },
    h('ol', { class: 'steps' },
      step('Open its settings on GitHub', 'At the very bottom, tap “Change visibility” and choose private.',
        Object.assign(link(`https://github.com/${full}/settings`, 'Open settings'), { className: 'button' })),
      step('Come back here', 'Then check again.')),
    error, h('button', { class: 'primary', onclick: retry(false) }, 'Check again'),
    create || made ? null : h('button', { class: 'quiet', onclick: retry(true) }, 'Use it although it is public'));
  }

  const begin = () => (web ? askGitHub() : askCode());
  const leave = back && (() => { screen++; back(); });
  const purpose = () => (account ? `Your books and unsent notes stay on this phone. Use the account that can open ${account.owner}/${account.repo}.`
    : 'Sign in with the same GitHub app that your e-reader uses.');

  /** Signed in: on to the books. */
  async function proceed(credentials) {
    if (account) await check(credentials, account).catch((e) => { throw Object.assign(e, { advice: advice(e, credentials, `${account.owner}/${account.repo}`) }); });
    else if (create) await startNew(credentials);
    else await findBooks(credentials);
  }

  /** One tap: GitHub asks there, and sends the person back here. */
  async function askGitHub(answer) {
    const mine = ++screen;
    const error = problem();
    const status = h('p', { class: 'waiting', role: 'status' }, answer ? 'Signing in…' : '');
    const go = h('button', { class: 'primary', onclick: async () => {
      error.say('');
      location.assign(await webAddress({ create, account: Boolean(account) }));
    } }, 'Continue with GitHub');
    go.hidden = Boolean(answer);
    // iOS may show GitHub on top of the Home Screen app, and the sign-in then ends there. The app picks it up.
    const pickUp = async () => {
      if (mine !== screen) { document.removeEventListener('visibilitychange', pickUp); return; }
      const saved = document.hidden ? null : await kv.get('account');
      if (saved && saved.token !== account?.token) location.reload();
    };
    if (!web) document.addEventListener('visibilitychange', pickUp);
    show({ step: 'github', title: account ? 'Sign in again' : 'Connect GitHub', back: web ? leave : askCode, lead: purpose() },
      h('p', {}, 'GitHub asks you to allow KOReader GitHub Sync, and then brings you back here.'),
      error, go, status,
      web ? h('button', { class: 'quiet', onclick: askToken }, 'Use a token instead') : null);
    if (!answer) return;
    try {
      const credentials = await redeemWeb(answer);
      if (mine !== screen) return;
      status.textContent = 'Signed in. Looking for your books…';
      await proceed(credentials);
    } catch (e) {
      if (mine !== screen) return;
      error.say(e.advice ?? (e.code === 'access_denied' ? 'The sign-in was cancelled on GitHub.'
        : e instanceof SignInError ? e.message : advice(e, { refresh: true }, 'your repository')));
      status.textContent = '';
      go.hidden = false;
    }
  }

  async function askCode() {
    const mine = ++screen;
    const error = problem();
    const status = h('p', { class: 'waiting', role: 'status' }, 'Getting a code…');
    const code = h('output', { class: 'code', 'aria-label': 'Your code' }, '········');
    const open = button('Copy code and open GitHub', 'https://github.com/login/device', () => { navigator.clipboard?.writeText(code.textContent).catch(() => {}); });
    open.hidden = true;
    const again = h('button', { class: 'button', onclick: askCode }, 'Get a new code');
    again.hidden = true;
    // Not the main way in the Home Screen app until it is sure that iOS comes back to it.
    const more = others(...(WEB_SIGN_IN ? [['Try GitHub’s page, without a code', () => askGitHub()]] : []), ['Use a token', askToken]);
    show({ step: 'code', title: account ? 'Sign in again' : 'Connect GitHub', back: leave, lead: purpose() },
    h('ol', { class: 'steps' },
      step('Copy this code', null, code),
      step('Enter it on GitHub', 'Sign in there if it asks, then allow KOReader GitHub Sync.'),
      step('Come back here', 'Pagefold continues by itself.')),
    error, open, again, status, more);

    try {
      const current = await requestCode();
      if (mine !== screen) return;
      code.textContent = current.user;
      open.hidden = false;
      status.textContent = 'Waiting for GitHub…';
      const credentials = await waitFor(current, () => mine === screen);
      if (!credentials) return;
      status.textContent = 'Signed in. Looking for your books…';
      open.hidden = true;
      await proceed(credentials);
    } catch (e) {
      if (mine !== screen) return;
      error.say(e.advice ?? (e.code === 'expired_token' ? 'This code has expired.' : e.code === 'access_denied' ? 'The sign-in was cancelled on GitHub.'
        : e instanceof SignInError ? `${e.message} You can use a token instead, below.` : advice(e, { refresh: true }, 'your repository')));
      status.textContent = '';
      open.hidden = true;
      again.hidden = false;
      if (e.code) await forgetCode();
    }
  }

  /** Asks GitHub until the person is done, and at once when they come back to the app. */
  async function waitFor(code, wanted) {
    while (wanted()) {
      await new Promise((resolve) => {
        const finish = () => { clearTimeout(timer); document.removeEventListener('visibilitychange', finish); resolve(); };
        const timer = setTimeout(finish, (code.interval + 1) * 1000);
        if (document.hidden) document.addEventListener('visibilitychange', finish);
      });
      if (!wanted()) return null;
      if (code.until < Date.now() / 1000) throw new SignInError('expired_token', '');
      if (document.hidden) continue;
      try {
        const credentials = await redeem(code);
        if (credentials) return wanted() ? credentials : null;
      } catch (e) { if (!offline(e)) throw e; } // iOS cuts requests off while GitHub is in front
    }
    return null;
  }

  function askToken() {
    screen++;
    const error = problem();
    const input = h('input', {
      type: 'password', id: 'token', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'github_pat_…', 'aria-label': 'GitHub token',
    });
    const connect = h('button', { class: 'primary', onclick: () => submit() }, 'Connect');
    async function submit() {
      const credentials = { token: input.value.trim() };
      error.say('');
      if (!credentials.token) { error.say('Paste your token first.'); return; }
      connect.disabled = true;
      connect.textContent = 'Checking…';
      try {
        if (account) await check(credentials, account);
        else await findBooks(credentials);
      } catch (e) {
        error.say(advice(e, credentials, account ? `${account.owner}/${account.repo}` : 'your repository'));
      }
      connect.disabled = false;
      connect.textContent = 'Connect';
    }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    input.addEventListener('paste', () => setTimeout(() => { if (/^github_pat_\w{60,}$/.test(input.value.trim())) submit(); }));
    const paste = navigator.clipboard?.readText && h('button', { class: 'side', onclick: async () => {
      try { input.value = (await navigator.clipboard.readText()).trim(); if (input.value) submit(); } catch { input.focus(); }
    } }, 'Paste');
    show({ step: 'token', title: 'Use a token', back: begin, lead: 'A token of your own opens one repository and nothing else in your account.' },
      h('ol', { class: 'steps' },
        step('Open GitHub’s token page', 'The name, permission and one-year expiry are already filled in.', Object.assign(link(NEW_TOKEN, 'Open GitHub'), { className: 'button' })),
        step('Choose your books repository', 'Under “Repository access”, tap “Only select repositories” and pick it.', h('small', {}, 'None yet? ', link(NEW_REPOSITORY, 'Create one first'), '.')),
        step('Tap “Generate token” and copy it', 'GitHub shows it only once.'),
        step('Paste it here', null, h('div', { class: 'field' }, input, paste || null), h('small', {}, 'It stays on this device and is sent only to GitHub.'))),
      error, connect);
  }

  async function startNew(credentials) {
    askAccess(credentials, (await new GitHub({ session: new Session(credentials) }).installed()).map((r) => r.full_name));
  }

  /** Goes straight on when one repository has books. Otherwise asks. */
  async function findBooks(credentials) {
    const session = new Session(credentials);
    const app = Boolean(credentials.refresh);
    const github = new GitHub({ session });
    const found = (await (app ? github.installed() : github.repos())).filter((r) => r.permissions?.push);
    if (app && !found.length) { byHand(credentials, [], 'Pagefold cannot open any of your repositories yet. Give it access to the one with your books.', true); return; }
    const withBooks = (await Promise.all(found.slice(0, 20).map((r) => new GitHub({ session, ...parseRepository(r.full_name) })
      .exists('epubs').then((has) => has && r, () => null)))).filter(Boolean);
    if (withBooks.length === 1) { await check(credentials, parseRepository(withBooks[0].full_name)); return; }
    // A repository made for this a moment ago has nothing in it, so there is nothing to ask.
    const fresh = app && !withBooks.length ? (await Promise.all(found.slice(0, 20).map((r) => new GitHub({ session, ...parseRepository(r.full_name) })
      .isEmpty().then((empty) => empty && r, () => null)))).filter(Boolean) : [];
    if (fresh.length === 1) await check(credentials, parseRepository(fresh[0].full_name));
    else askRepository(credentials, withBooks.length ? withBooks : app ? found : found.filter((r) => r.private), withBooks.length > 0);
  }

  /** Signed in, but there is no repository yet that the GitHub app may open, or a new one is wanted next to `known`. */
  function askAccess(credentials, known = []) {
    create = true;
    const mine = ++screen;
    const error = problem();
    const make = h('button', { class: 'primary', onclick: () => createLibrary() }, 'Create my library');
    async function createLibrary() {
      make.disabled = true;
      make.textContent = 'Creating…';
      error.say('');
      const github = new GitHub({ session: new Session(credentials) });
      let made;
      try { made = await github.createRepository(LIBRARY.name, LIBRARY.description); } catch (e) {
        if (mine !== screen) return;
        const taken = e.status === 422 && /already exists/i.test(e.message);
        const open = taken && known.find((name) => name.split('/')[1] === LIBRARY.name);
        if (open) { askRepository(credentials, [{ full_name: open }], true, `You already have a repository called ${LIBRARY.name}. Tap it to open it.`); return; }
        if (taken) { byHand(credentials, known, `You already have a repository called ${LIBRARY.name}. Give Pagefold access to it.`, true); return; }
        if (e.status === 403 || e.status === 404) {
          const said = `GitHub’s answer: ${e.message} (${e.status})`;
          const own = await github.ownInstallation().catch(() => undefined);
          if (mine !== screen) return;
          if (own && !own.permissions?.repository_creation) askPermission(credentials, known, own, said);
          else {
            byHand(credentials, known, own === null ? 'The GitHub app is not installed in your account yet, so it could not create the repository. Please do it on GitHub this once.'
              : 'GitHub did not let Pagefold create it, so please do it there.', false, said);
          }
          return;
        }
        error.say(advice(e, credentials, 'your account'));
        make.disabled = false;
        make.textContent = 'Create my library';
        return;
      }
      // GitHub can take a moment until a new repository answers.
      for (let i = 0; mine === screen; i++) {
        try { await check(credentials, parseRepository(made.full_name), { made: true }); return; } catch (e) {
          if (i < 3 && !offline(e)) { await new Promise((resolve) => { setTimeout(resolve, 1000); }); continue; }
          if (mine === screen) byHand(credentials, known, 'Your library is created. Pagefold only needs access to it.', true);
          return;
        }
      }
    }
    show({ step: 'access', title: 'Make a place for your books', back: begin, lead: 'You are signed in. Your books and notes live in a private repository of your own on GitHub.' },
      h('p', {}, `Pagefold makes it for you now, with a few guides in it. It is called ${LIBRARY.name}, and only you can see it.`),
      error, make, h('button', { class: 'quiet', onclick: () => byHand(credentials, known) }, 'Create it on GitHub myself'));
  }

  /** The app is installed, but creating repositories is a newer permission, which everyone has to accept once. */
  function askPermission(credentials, known, installation, said) {
    screen++;
    show({ step: 'permission', title: 'One permission is missing', back: () => askAccess(credentials, known),
      lead: 'The GitHub app KOReader GitHub Sync may not create repositories in your account yet.' },
    h('ol', { class: 'steps' },
      step('Accept it on GitHub', 'At the top of the page, tap “Review request” and accept the new permission.',
        Object.assign(link(installation.html_url, 'Open the app’s settings'), { className: 'button' })),
      step('Come back here', 'Then try again.')),
    h('p', { class: 'fine' }, said),
    h('button', { class: 'primary', onclick: () => askAccess(credentials, known) }, 'Try again'),
    h('button', { class: 'quiet', onclick: () => byHand(credentials, known) }, 'Create it on GitHub myself'));
  }

  /** The same on GitHub's own pages, without the first step when the repository is `there`. */
  function byHand(credentials, known, reason = '', there = false, said = '') {
    const mine = ++screen;
    const error = problem();
    const again = async (event) => {
      if (mine !== screen) { document.removeEventListener('visibilitychange', again); return; }
      if (document.hidden) return;
      try {
        const found = await new GitHub({ session: new Session(credentials) }).installed();
        if (mine !== screen) return;
        const added = found.map((r) => r.full_name).filter((name) => !known.includes(name));
        if (added.length || (known.length && event?.type === 'click')) {
          document.removeEventListener('visibilitychange', again);
          // The one that is new here is the one meant, also next to another library.
          if (create && added.length === 1) await check(credentials, parseRepository(added[0])); else await findBooks(credentials);
        }
        else if (event?.type === 'click') error.say('The GitHub app has no repository yet.');
      } catch (e) { error.say(advice(e, credentials, 'your repository')); }
    };
    document.addEventListener('visibilitychange', again);
    show({ step: 'access', title: 'Set it up on GitHub', back: create ? () => askAccess(credentials, known) : begin, lead: reason || 'Pagefold needs a private repository for your books, and access to it.' },
      h('ol', { class: 'steps' },
        there ? null : step('Create the repository', 'The form is filled in. Leave it private, tap “Create repository” at the end, then come back.',
          Object.assign(link(NEW_REPOSITORY, 'Create on GitHub'), { className: 'button' })),
        step('Let Pagefold open it', 'Choose “Only select repositories”, pick the repository and tap “Install” or “Save”. Then come back, and Pagefold continues by itself.',
          Object.assign(link(INSTALL, 'Give access on GitHub'), { className: 'button' }))),
      error, said ? h('p', { class: 'fine' }, said) : null, h('button', { class: 'quiet', onclick: again }, 'I have done this'),
      create ? null : h('button', { class: 'quiet', onclick: () => askAccess(credentials, known) }, 'Create a new library instead'));
  }

  function askRepository(credentials, choices, haveBooks, lead) {
    screen++;
    const error = problem();
    const input = h('input', { type: 'text', id: 'repo', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', placeholder: 'owner/repository', 'aria-label': 'Repository' });
    const pick = async (text) => {
      const name = parseRepository(text);
      if (!name) { error.say('Write it as owner/repository.'); return; }
      error.say('Checking…');
      try { await check(credentials, name); } catch (e) { error.say(advice(e, credentials, `${name.owner}/${name.repo}`)); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(input.value); });
    show({ step: 'repository', title: 'Where are your books?', back: credentials.refresh ? begin : askToken,
      lead: lead ?? (haveBooks ? 'More than one repository has a folder called epubs.'
        : 'No repository with a folder called epubs was found. Choose the one for your books, and put them in a folder with that name.') },
    choices.length ? h('div', { class: 'rows' }, choices.map((r) => h('button', { onclick: () => pick(r.full_name) }, r.full_name))) : null,
    h('label', { for: 'repo' }, choices.length ? 'Another repository' : 'Repository'),
    h('div', { class: 'field' }, input, h('button', { class: 'side', onclick: () => pick(input.value) }, 'Open')),
    error, credentials.refresh ? h('button', { class: 'quiet', onclick: () => askAccess(credentials, choices.map((r) => r.full_name)) }, 'Create a new library') : null);
  }

  if (returned) askGitHub(returned); else begin();
}
