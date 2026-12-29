// GitHub's device sign-in and its short-lived tokens, through the relay in relay/worker.js.
import { RELAY } from './config.js';
import { kv } from './store.js';

const now = () => Math.floor(Date.now() / 1000);
const LEEWAY = 600; // seconds; refreshed early, so leaving the app can still push

export class SignInError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function relay(path, fields = {}) {
  // A form body needs no preflight request.
  const response = await fetch(RELAY + path, {
    method: 'POST', body: new URLSearchParams(fields), credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok && !data.error) throw new SignInError('relay', 'Sign-in is not available right now.');
  return data;
}

const credentials = (data) => ({
  token: data.access_token,
  refresh: data.refresh_token ?? null,
  expires: data.expires_in ? now() + Number(data.expires_in) : null,
});

/** A code to type on GitHub. Kept for as long as it is valid, because iOS may close the app meanwhile. */
export async function requestCode() {
  const saved = await kv.get('code');
  if (saved?.until > now() + 60) return saved;
  const data = await relay('/device');
  if (!data.device_code) throw new SignInError(data.error ?? 'relay', data.error_description ?? 'GitHub did not answer with a code.');
  const code = { device: data.device_code, user: data.user_code, url: 'https://github.com/login/device', interval: data.interval ?? 5, until: now() + (data.expires_in ?? 900) };
  await kv.set('code', code);
  return code;
}

export const forgetCode = () => kv.delete('code');

/** null while the person has not finished on GitHub. `code.interval` grows when GitHub asks for it. */
export async function redeem(code) {
  const data = await relay('/token', { device_code: code.device });
  if (data.access_token) { await forgetCode(); return credentials(data); }
  if (data.error === 'authorization_pending') return null;
  if (data.error === 'slow_down') { code.interval = Math.max(code.interval + 5, data.interval ?? 0); return null; }
  if (data.error === 'too_many_requests' || data.error === 'github_unreachable') return null;
  await forgetCode();
  throw new SignInError(data.error, data.error_description ?? 'GitHub did not complete the sign-in.');
}

/**
 * Gives GitHub calls a token that works. A refresh token works once, so refreshes run one at a time,
 * also across windows, and the answer is saved before it is used.
 */
export class Session {
  constructor(account, save = async () => {}) { this.account = account; this.save = save; }

  async token(force = false) {
    const { refresh, expires, token } = this.account;
    if (!refresh || (!force && !(expires && expires - now() < LEEWAY))) return token;
    this.refreshing ??= this.renew(token).finally(() => { this.refreshing = null; });
    await this.refreshing;
    return this.account.token;
  }

  async renew(old) {
    const run = async () => {
      const stored = await kv.get('account');
      if (stored?.refresh && stored.token !== old && stored.repo === this.account.repo) { Object.assign(this.account, stored); return; }
      const data = await relay('/token', { refresh_token: this.account.refresh });
      if (data.access_token) {
        Object.assign(this.account, credentials(data));
        await this.save(this.account);
      } else if (['bad_refresh_token', 'incorrect_client_credentials', 'unauthorized'].includes(data.error)) {
        this.account.refresh = null; // signed out by GitHub: the next call answers 401 and the app asks to sign in
        await this.save(this.account);
      } else throw new TypeError('Could not refresh the sign-in'); // treated like being offline
    };
    await (navigator.locks ? navigator.locks.request('pagefold-refresh', run) : run());
  }
}
