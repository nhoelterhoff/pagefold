// Sign-in relay for Pagefold, a Cloudflare Worker.
//
// GitHub does not let web pages read the answers of its sign-in, and asks for the app's secret when someone
// comes back from its own page. A web page cannot keep a secret, so this adds it. It is not a general proxy:
// it only calls the two addresses below, only for Pagefold's GitHub App, and only answers Pagefold's own site.
// It stores and logs nothing. CLIENT_SECRET is a Cloudflare secret and is never part of an answer.
// Books, notes and positions never come through here.
const CODE = 'https://github.com/login/device/code';
const TOKEN = 'https://github.com/login/oauth/access_token';
const FIELDS = ['device_code', 'user_code', 'verification_uri', 'expires_in', 'interval',
  'access_token', 'token_type', 'refresh_token', 'refresh_token_expires_in', 'error', 'error_description'];

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin');
    // Each address of the app is also where GitHub sends people back to.
    const site = env.SITES.split(/\s+/).find((address) => address && new URL(address).origin === origin);
    if (!site) return new Response('Not allowed', { status: 403 });
    const headers = {
      'access-control-allow-origin': origin, vary: 'Origin', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    };
    const answer = (status, body) => Response.json(body, { status, headers });
    if (request.method !== 'POST') return answer(405, { error: 'method_not_allowed' });

    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: request.headers.get('cf-connecting-ip') ?? '' });
      if (!success) return answer(429, { error: 'too_many_requests' });
    }

    const { pathname } = new URL(request.url);
    const send = new URLSearchParams({ client_id: env.CLIENT_ID });
    if (pathname === '/token') {
      if (Number(request.headers.get('content-length') ?? 0) > 2048) return answer(413, { error: 'too_large' });
      const form = new URLSearchParams((await request.text()).slice(0, 2048));
      const grants = ['device_code', 'refresh_token', 'code'].filter((name) => form.has(name));
      const value = form.get(grants[0]);
      if (grants.length !== 1 || !/^[\w-]{20,512}$/.test(value)) return answer(400, { error: 'invalid_request' });
      // Tokens from a sign-in with a code to type are renewed without the secret, so they do not depend on it.
      if (grants[0] === 'code' || form.get('via') === 'web') {
        if (!env.CLIENT_SECRET) return answer(501, { error: 'not_configured' });
        send.set('client_secret', env.CLIENT_SECRET);
      }
      if (grants[0] === 'device_code') send.set('grant_type', 'urn:ietf:params:oauth:grant-type:device_code');
      if (grants[0] === 'refresh_token') send.set('grant_type', 'refresh_token');
      send.set(grants[0], value);
      if (grants[0] === 'code') {
        const verifier = form.get('code_verifier') ?? '';
        if (!/^[\w.~-]{43,128}$/.test(verifier)) return answer(400, { error: 'invalid_request' });
        send.set('code_verifier', verifier);
        send.set('redirect_uri', site);
      }
    } else if (pathname !== '/device') return answer(404, { error: 'not_found' });

    try {
      const response = await fetch(pathname === '/device' ? CODE : TOKEN, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'pagefold-signin' },
        body: send.toString(),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      const data = await response.json();
      return answer(response.ok ? 200 : 502, Object.fromEntries(FIELDS.filter((f) => f in data).map((f) => [f, data[f]])));
    } catch {
      return answer(502, { error: 'github_unreachable' });
    }
  },
};
