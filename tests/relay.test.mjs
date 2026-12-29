import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import relay from '../relay/worker.js';

const SITE = 'https://site.example';
const env = { ALLOWED_ORIGIN: SITE, CLIENT_ID: 'Iv-test' };
const real = globalThis.fetch;
let calls;
let reply;
beforeEach(() => {
  calls = [];
  reply = { status: 200, body: {} };
  globalThis.fetch = async (url, options) => { calls.push([url, options.body, options.headers]); return Response.json(reply.body, { status: reply.status }); };
});
afterEach(() => { globalThis.fetch = real; });
const ask = (path, form, { origin = SITE, method = 'POST', extra } = {}) => relay.fetch(new Request(`https://relay.example${path}`, {
  method, headers: origin ? { origin } : {}, body: method === 'POST' ? new URLSearchParams(form) : undefined,
}), { ...env, ...extra });
const DEVICE = 'd'.repeat(40);

test('passes on only the two sign-in steps, always for this app', async () => {
  reply.body = { device_code: DEVICE, user_code: 'ABCD-1234', surprise: 'x' };
  const answer = await ask('/device', { client_id: 'other', scope: 'repo' });
  assert.deepEqual(await answer.json(), { device_code: DEVICE, user_code: 'ABCD-1234' });
  assert.equal(answer.headers.get('access-control-allow-origin'), SITE);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  await ask('/token', { device_code: DEVICE, client_id: 'other' });
  await ask('/token', { refresh_token: `ghr_${DEVICE}` });
  assert.deepEqual(calls.map(([url, body]) => `${url} ${body}`), [
    'https://github.com/login/device/code client_id=Iv-test',
    `https://github.com/login/oauth/access_token client_id=Iv-test&grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code&device_code=${DEVICE}`,
    `https://github.com/login/oauth/access_token client_id=Iv-test&grant_type=refresh_token&refresh_token=ghr_${DEVICE}`,
  ]);
});

test('refuses everything else without calling GitHub', async () => {
  const cases = [
    [403, ask('/device', {}, { origin: 'https://evil.example' })], [403, ask('/device', {}, { origin: null })],
    [405, ask('/device', {}, { method: 'GET' })], [404, ask('/https://evil.example/', {})], [404, ask('/user', {})],
    [400, ask('/token', {})], [400, ask('/token', { device_code: DEVICE, refresh_token: DEVICE })], [400, ask('/token', { device_code: 'a b&c' })],
    [413, relay.fetch(new Request('https://relay.example/token', { method: 'POST', headers: { origin: SITE, 'content-length': '9999' }, body: 'x' }), env)],
    [429, ask('/device', {}, { extra: { LIMIT: { limit: async () => ({ success: false }) } } })],
  ];
  for (const [status, answer] of cases) assert.equal((await answer).status, status);
  assert.equal(calls.length, 0);
});

test('says so when GitHub cannot be reached', async () => {
  globalThis.fetch = async () => { throw new TypeError('down'); };
  const answer = await ask('/device', {});
  assert.equal(answer.status, 502);
  assert.equal((await answer.json()).error, 'github_unreachable');
});
