// GitHub's sign-in, on its own page or with a code to type, and its short-lived tokens, through relay/worker.js.
import { CALLBACK, CLIENT_ID, RELAY } from './config.js';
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

const credentials = (data, web = false) => ({
  web, // these are renewed with the relay's secret
  token: data.access_token,
  refresh: data.refresh_token ?? null,
  expires: data.expires_in ? now() + Number(data.expires_in) : null,
});

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** GitHub's page to go to. `context` comes back with the person. */
export async function webAddress(context) {
  const [state, verifier] = [random(), random()];
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  await kv.set('web', { state, verifier, context, until: now() + 900 });
  return `https://github.com/login/oauth/authorize?${new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: CALLBACK, state, code_challenge: challenge, code_challenge_method: 'S256',
  })}`;
}

/** Someone coming back from GitHub's page, or null. The answer leaves the address at once and counts one time. */
export async function comingBack() {
  const query = new URLSearchParams(location.search);
  const state = query.get('state');
  if (!state || !(query.has('code') || query.has('error'))) return null;
  history.replaceState(null, '', location.pathname);
  const started = await kv.get('web');
  // Only a sign-in that began here counts, or a link could sign someone in to another person's account.
  if (!started || started.state !== state || started.until < now()) return { error: 'unknown' };
  await kv.delete('web');
  return { context: started.context, verifier: started.verifier, code: query.get('code'), error: query.get('error') };
}

export async function redeemWeb({ code, verifier, error }) {
  if (error) throw new SignInError(error, error === 'unknown' ? navigator.standalone === false
    ? 'This sign-in was not started here, or took too long. If you started in the app on your Home Screen, go back there and use the code.'
    : 'This sign-in was not started here, or took too long. Please start again.' : 'GitHub did not complete the sign-in.');
  const data = await relay('/token', { code, code_verifier: verifier });
  if (!data.access_token) throw new SignInError(data.error ?? 'relay', data.error === 'bad_verification_code' ? 'This sign-in has expired. Please start again.' : 'GitHub did not complete the sign-in.');
  return credentials(data, true);
}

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
      const data = await relay('/token', { refresh_token: this.account.refresh, ...(this.account.web ? { via: 'web' } : {}) });
      if (data.access_token) {
        Object.assign(this.account, credentials(data, this.account.web));
        await this.save(this.account);
      } else if (['bad_refresh_token', 'unauthorized'].includes(data.error) || (data.error === 'incorrect_client_credentials' && !this.account.web)) {
        // With the relay's secret, wrong credentials are the relay's problem and pass.
        this.account.refresh = null; // signed out by GitHub: the next call answers 401 and the app asks to sign in
        await this.save(this.account);
      } else throw new TypeError('Could not refresh the sign-in'); // treated like being offline
    };
    await (navigator.locks ? navigator.locks.request('pagefold-refresh', run) : run());
  }
}
