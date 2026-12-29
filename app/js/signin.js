// Signing in: a code to type on GitHub, or a token as the second choice. Both end in the same place:
// find the repository with the books, check that Pagefold can read and save there, and call `done`.
import { requestCode, forgetCode, redeem, Session, SignInError } from './auth.js';
import { APP_URL } from './config.js';
import { GitHub } from './github.js';
import { h, link } from './ui.js';

// GitHub fills in the name, the expiry date and the permission from this address.
const NEW_TOKEN = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Pagefold', description: 'Reads books and saves notes and progress from the Pagefold app', expires_in: '366', contents: 'write',
})}`;
const INSTALL = `${APP_URL}/installations/new`;

const offline = (error) => error instanceof TypeError || error.name === 'TimeoutError';

export function parseRepository(text) {
  const [owner, repo] = text.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/(\.git)?\/*$/, '').split('/');
  return owner && repo ? { owner, repo } : null;
}

const button = (label, href, onclick) => Object.assign(link(href, label), { className: 'primary button', onclick });
const step = (title, detail, ...more) => h('li', {}, h('div', {}, h('strong', {}, title), detail ? h('small', {}, detail) : null, ...more));

function problem() {
  const box = h('p', { class: 'error', role: 'alert' });
  box.hidden = true;
  return Object.assign(box, { say(text) { box.textContent = text; box.hidden = !text; } });
}

/**
 * show(...elements) draws a screen. done(account) is called with a sign-in that works.
 * With `account`, only the sign-in is replaced: its books and unsent notes stay.
 */
export function signIn({ show, done, account, back }) {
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
  async function check(credentials, { owner, repo }) {
    const github = new GitHub({ owner, repo, session: new Session(credentials) });
    const info = await github.info();
    if (!await github.canWrite()) throw new Error('read-only');
    await done({ ...credentials, owner: info.owner.login, repo: info.name });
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
    show({ step: 'code', title: account ? 'Sign in again' : 'Connect GitHub', back: back && (() => { screen++; back(); }),
      lead: account ? `Your books and unsent notes stay on this phone. Use the account that can open ${account.owner}/${account.repo}.`
        : 'Sign in with the same GitHub app that your e-reader uses.' },
    h('ol', { class: 'steps' },
      step('Copy this code', null, code),
      step('Enter it on GitHub', 'Sign in there if it asks, then allow KOReader GitHub Sync.'),
      step('Come back here', 'Pagefold continues by itself.')),
    error, open, again, status, h('button', { class: 'quiet', onclick: askToken }, 'Use a token instead'));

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
      if (account) await check(credentials, account).catch((e) => { throw Object.assign(e, { advice: advice(e, credentials, `${account.owner}/${account.repo}`) }); });
      else await findBooks(credentials);
    } catch (e) {
      if (mine !== screen) return;
      error.say(e.advice ?? (e.code === 'expired_token' ? 'This code has expired.' : e.code === 'access_denied' ? 'The sign-in was cancelled on GitHub.'
        : e instanceof SignInError ? `${e.message} You can use a token instead.` : advice(e, { refresh: true }, 'your repository')));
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
    show({ step: 'token', title: 'Use a token', back: askCode, lead: 'A token of your own opens one repository and nothing else in your account.' },
      h('ol', { class: 'steps' },
        step('Open GitHub’s token page', 'The name, permission and one-year expiry are already filled in.', Object.assign(link(NEW_TOKEN, 'Open GitHub'), { className: 'button' })),
        step('Choose your books repository', 'Under “Repository access”, tap “Only select repositories” and pick it.'),
        step('Tap “Generate token” and copy it', 'GitHub shows it only once.'),
        step('Paste it here', null, h('div', { class: 'field' }, input, paste || null), h('small', {}, 'It stays on this device and is sent only to GitHub.'))),
      error, connect);
  }

  /** Goes straight on when one repository has books. Otherwise asks. */
  async function findBooks(credentials) {
    const session = new Session(credentials);
    const app = Boolean(credentials.refresh);
    const github = new GitHub({ session });
    const found = (await (app ? github.installed() : github.repos())).filter((r) => r.permissions?.push);
    if (app && !found.length) { askAccess(credentials); return; }
    const withBooks = (await Promise.all(found.slice(0, 20).map((r) => new GitHub({ session, ...parseRepository(r.full_name) })
      .exists('epubs').then((has) => has && r, () => null)))).filter(Boolean);
    if (withBooks.length === 1) await check(credentials, parseRepository(withBooks[0].full_name));
    else askRepository(credentials, withBooks.length ? withBooks : app ? found : found.filter((r) => r.private), withBooks.length > 0);
  }

  /** Signed in, but the GitHub app may not open any repository yet. */
  function askAccess(credentials) {
    const mine = ++screen;
    const error = problem();
    const again = async (event) => {
      if (mine !== screen) { document.removeEventListener('visibilitychange', again); return; }
      if (document.hidden) return;
      try {
        const found = await new GitHub({ session: new Session(credentials) }).installed();
        if (mine !== screen) return;
        if (found.length) { document.removeEventListener('visibilitychange', again); await findBooks(credentials); }
        else if (event?.type === 'click') error.say('The GitHub app has no repository yet.');
      } catch (e) { error.say(advice(e, credentials, 'your repository')); }
    };
    document.addEventListener('visibilitychange', again);
    show({ step: 'access', title: 'Choose your repository', back: askCode, lead: 'You are signed in. Now give the GitHub app access to the repository with your books, and only that one.' },
      h('ol', { class: 'steps' },
        step('Install the app on GitHub', 'Choose “Only select repositories” and pick your books repository.'),
        step('Come back here', 'Pagefold continues by itself.')),
      error, button('Choose on GitHub', INSTALL), h('button', { class: 'quiet', onclick: again }, 'I have done this'));
  }

  function askRepository(credentials, choices, haveBooks) {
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
    show({ step: 'repository', title: 'Where are your books?', back: credentials.refresh ? askCode : askToken,
      lead: haveBooks ? 'More than one repository has a folder called epubs.'
        : 'No repository with a folder called epubs was found. Choose the one your e-reader syncs with. You can add books later.' },
    choices.length ? h('div', { class: 'rows' }, choices.map((r) => h('button', { onclick: () => pick(r.full_name) }, r.full_name))) : null,
    h('label', { for: 'repo' }, choices.length ? 'Another repository' : 'Repository'),
    h('div', { class: 'field' }, input, h('button', { class: 'side', onclick: () => pick(input.value) }, 'Open')),
    error);
  }

  askCode();
}
