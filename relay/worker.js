// Sign-in relay for Pagefold, a Cloudflare Worker.
//
// GitHub does not let web pages read the two answers of its device sign-in, so this passes them on.
// It is not a general proxy: it only calls the two addresses below, only for Pagefold's GitHub App,
// and only answers Pagefold's own site. It stores and logs nothing, and has no secret.
// Books, notes and positions never come through here.
const CODE = 'https://github.com/login/device/code';
const TOKEN = 'https://github.com/login/oauth/access_token';
const FIELDS = ['device_code', 'user_code', 'verification_uri', 'expires_in', 'interval',
  'access_token', 'token_type', 'refresh_token', 'refresh_token_expires_in', 'error', 'error_description'];

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin');
    if (origin !== env.ALLOWED_ORIGIN) return new Response('Not allowed', { status: 403 });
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
      const [device, refresh] = [form.get('device_code'), form.get('refresh_token')];
      const valid = (value) => /^[\w-]{20,512}$/.test(value ?? '');
      if (valid(device) && refresh === null) {
        send.set('grant_type', 'urn:ietf:params:oauth:grant-type:device_code');
        send.set('device_code', device);
      } else if (valid(refresh) && device === null) {
        send.set('grant_type', 'refresh_token');
        send.set('refresh_token', refresh);
      } else return answer(400, { error: 'invalid_request' });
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
