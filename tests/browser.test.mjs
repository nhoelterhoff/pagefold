// Drives the app in a real browser. BROWSER=webkit runs it on Safari's engine.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { after, before, test } from 'node:test';
import playwright from 'playwright';
import { readSeconds } from '../app/js/stats.js';
import { makeEpub } from './make-epub.mjs';
import { blobSha, mockGitHub } from './mock-github.mjs';

const OUTER = { width: 382, height: 618 };
const INNER = { width: 951, height: 620 };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' };
const sample = readFileSync(new URL('fixtures/sample.epub', import.meta.url));
const NAME = 'Sample.epub';
const SHA = blobSha(sample);
const KINDLE = 'a'.repeat(32);
const now = () => Math.floor(Date.now() / 1000);
let server;
let browser;
let base;
let version = 'one';
let api = 'https://api.github.com';

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url, 'http://x').pathname;
    try {
      let file = readFileSync(new URL(`../app${path === '/' ? '/index.html' : path}`, import.meta.url));
      if (path === '/index.html' || path === '/' || path === '/js/github.js') file = file.toString().replaceAll('https://api.github.com', api);
      if (path === '/sw.js') file = file.toString().replace("'dev'", `'${version}'`);
      response.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] ?? 'application/octet-stream' }).end(file);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await playwright[process.env.BROWSER ?? 'chromium'].launch();
});
after(async () => { await browser?.close(); server?.close(); });

/** Puts the mock on a real port. WebKit cannot intercept requests of a page that a service worker controls. */
async function serveApi(github, t) {
  const host = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    await github.handler({
      request: () => ({
        url: () => `${api}${request.url}`,
        method: () => request.method,
        headers: () => request.headers,
        postDataJSON: () => JSON.parse(Buffer.concat(chunks)),
      }),
      abort: () => request.destroy(),
      fulfill: ({ status, headers, contentType, body }) => response
        .writeHead(status, { ...headers, 'access-control-allow-headers': request.headers['access-control-request-headers'] ?? '*', ...(contentType ? { 'content-type': contentType } : {}) }).end(body),
    });
  });
  await new Promise((resolve) => { host.listen(0, '127.0.0.1', resolve); });
  api = `http://127.0.0.1:${host.address().port}`;
  t.after(() => { api = 'https://api.github.com'; host.closeAllConnections(); host.close(); });
}

async function connect(page) {
  await page.click('text="Connect my library"');
  await page.click('text="Use a token instead"');
  await page.fill('#token', 'secret-token');
  await page.click('text="Connect"');
  // With books in one repository the app goes straight on.
  await page.waitForSelector('#library:not([hidden]), .rows');
  if (await page.isVisible('.rows')) await page.click('.rows button');
}

async function phone(github, t, serviceWorkers = 'block') {
  const page = await visit(github, t, { serviceWorkers });
  await connect(page);
  await synced(page);
  return page;
}

/** A new phone that has only opened the site. */
async function visit(github, t, { serviceWorkers = 'block', standalone, userAgent, screenWidth, ...options } = {}) {
  const context = await browser.newContext({ viewport: OUTER, hasTouch: true, serviceWorkers, userAgent, ...options });
  if (standalone !== undefined) await context.addInitScript((value) => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => value, configurable: true }), standalone);
  // Playwright changes the screen along with the page. iOS reports the outer screen for both displays.
  if (screenWidth) await context.addInitScript((value) => Object.defineProperty(Screen.prototype, 'width', { get: () => value }), screenWidth);
  t.after(() => context.close());
  if (serviceWorkers === 'allow') await serveApi(github, t);
  else await context.route('https://api.github.com/**', github.handler);
  await context.route(/^https:\/\/pagefold-signin\./, github.relayHandler);
  const page = await context.newPage();
  page.on('pageerror', (error) => {
    // WebKit reports a request that a reload cut off this way. A request that really fails also fails `synced`.
    if (!/due to access control checks/.test(error.message)) assert.fail(error);
  });
  await page.goto(base);
  return page;
}

/** GitHub's page for signing in, where the person decides at once. */
async function githubPage(page, github, answer = (state) => `code=${'c'.repeat(20)}&state=${state}`) {
  await page.context().route('https://github.com/login/oauth/authorize**', (route) => {
    const asked = Object.fromEntries(new URL(route.request().url()).searchParams);
    github.challenge = asked.code_challenge;
    github.authorize = asked;
    return route.fulfill({ contentType: 'text/html', body: `<script>location.replace('${base}?${answer(asked.state)}')</script>` });
  });
}

const synced = (page) => page.waitForFunction(() => document.querySelector('#library header small')?.textContent.startsWith('Synced')
  && !document.querySelector('#library').innerText.includes('Tap to download'));
const status = (page) => page.evaluate(() => document.querySelector('.status').dataset.place);

async function open(page) {
  await page.click('.card');
  await page.waitForFunction(() => document.querySelector('.status').dataset.place && document.querySelector('.flow').style.visibility === '', null, { timeout: 10_000 })
    .catch(async () => assert.fail(`The book did not open: ${await page.textContent('#toast')}`));
  await page.waitForTimeout(400);
  const guide = page.locator('text="Start reading"');
  if (await guide.isVisible()) await guide.click();
}

async function leave(page) {
  await page.mouse.click(190, 20);
  await page.click('[aria-label="Back to library"]');
  await page.waitForSelector('.card');
}

/** First words on the visible page. */
const firstWords = (page) => page.evaluate(() => {
  const clip = document.querySelector('.clip').getBoundingClientRect();
  const walker = document.createTreeWalker(document.querySelector('.flow'), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { data } = walker.currentNode;
    for (const m of data.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(walker.currentNode, m.index);
      range.setEnd(walker.currentNode, m.index + m[0].length);
      const r = range.getBoundingClientRect();
      if (r.width && r.left >= clip.left - 1 && r.right <= clip.right + 1) return data.slice(m.index, m.index + 30);
    }
  }
  return null;
});

async function highlight(page, action, watch = async () => {}) {
  const find = () => page.evaluate(() => {
    if (document.querySelector('.flow').style.visibility) return null; // still loading
    const clip = document.querySelector('.clip').getBoundingClientRect();
    const p = [...document.querySelectorAll('.flow:not(.measuring) p')].find((e) => { // not the hidden copy that pages are counted with
      const r = e.getBoundingClientRect();
      return e.textContent.length > 120 && r.left >= clip.left - 1 && r.right <= clip.right + 1 && r.top > 100 && r.top < 450;
    });
    const r = p?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top } : null;
  });
  let box = await find();
  for (let i = 0; !box && i < 8; i++) { await page.mouse.click(340, 300); await page.waitForTimeout(200); box = await find(); }
  await page.mouse.move(box.x + 30, box.y + 12);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await watch();
  await page.mouse.move(box.x + 160, box.y + 12, { steps: 4 });
  await watch();
  await page.mouse.move(box.x + 200, box.y + 40, { steps: 4 });
  await watch();
  await page.mouse.up();
  await page.waitForSelector('.box');
  if (action) await page.click(`.box >> text="${action}"`);
}

test('positions match KOReader', async (t) => {
  // positions.json holds the text KOReader v2026.07.1 returned for each pair of XPointers.
  const page = await phone(mockGitHub({}), t);
  const epub = readFileSync(new URL('fixtures/positions.epub', import.meta.url)).toString('base64');
  const golden = JSON.parse(readFileSync(new URL('fixtures/positions.json', import.meta.url)));
  const result = await page.evaluate(async ([data, rows]) => {
    const { Epub } = await import('./js/epub.js');
    const { Reader, DEFAULTS } = await import('./js/reader.js');
    const { parseXPointer, resolvePath, toXPointer } = await import('./js/xpointer.js');
    document.querySelector('#reader').hidden = false;
    const reader = new Reader(document.querySelector('.surface'), DEFAULTS);
    await reader.open(await Epub.open(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer));
    const out = [];
    for (const [from, to] of rows) {
      const { section, path } = parseXPointer(from);
      await reader.jump(section, () => 0);
      const a = resolvePath(reader.body, path);
      const b = resolvePath(reader.body, parseXPointer(to).path);
      if (!a || !b) { out.push([from, to, null]); continue; }
      const range = document.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      const back = ({ node, offset }) => toXPointer(reader.body, section, reader.book.sections.length, node, offset);
      out.push([back(a), back(b), range.toString().replace(/[\s\u00ad]+/g, '')]);
    }
    return out;
  }, [epub, golden]);
  assert.deepEqual(result, golden);
});

test('resumes from the Kindle and pushes a position the plugin accepts', async (t) => {
  const github = mockGitHub({
    [`epubs/${NAME}`]: sample,
    [`metadata/progress/${SHA}/${KINDLE}.json`]: JSON.stringify({
      schema: 1, source: 'KOReader', contentSHA: SHA, timestamp: now() - 60, progress: 0.5, xpointer: '/body/DocFragment[4]/body/p[3]/text().0',
    }),
  });
  const page = await phone(github, t);
  await open(page);
  await page.waitForSelector('#toast:has-text("from your e-reader")');
  assert.match(await page.textContent('#toast'), /Resumed at/);
  assert.match(await page.evaluate(() => {
    const p = [...document.querySelectorAll('.flow p')].find((e) => e.textContent.startsWith('A note does not have to be'));
    const { left } = p.getClientRects()[0];
    return left >= 0 && left < innerWidth ? p.textContent : 'not on this page';
  }), /^A note/);
  assert.deepEqual(github.writes, [], 'opening a book must not write anything');

  await page.mouse.click(340, 300);
  await page.waitForTimeout(200);
  await leave(page);
  await page.waitForTimeout(500);
  const [path] = github.writes;
  assert.match(path, new RegExp(`^metadata/progress/${SHA}/[0-9a-f]{32}\\.json$`));
  const saved = JSON.parse(github.text(path));
  assert.equal(saved.schema, 1);
  assert.equal(saved.source, 'iPhone');
  assert.equal(saved.contentSHA, SHA);
  assert.match(saved.xpointer, /^\/body\/[\w[\]()./-]+$/);
  assert.ok(Number.isInteger(saved.timestamp) && saved.progress > 0 && saved.progress <= 1);
  assert.ok(!saved.passage || (Buffer.byteLength(saved.passage) >= 24 && Buffer.byteLength(saved.passage) <= 288));
});

test('uses the Kindle backup when the plugin does not share progress yet', async (t) => {
  const github = mockGitHub({
    [`epubs/${NAME}`]: sample,
    'metadata/Sample.metadata.lua': `return { ["doc_path"] = "/mnt/us/documents/Daily/${NAME}", ["percent_finished"] = 0.5,
      ["last_xpointer"] = "/body/DocFragment[4]/body/p[3]/text().0", ["annotations"] = {} }`,
  });
  const page = await phone(github, t);
  await open(page);
  await page.waitForSelector('#toast:has-text("from your e-reader")');
});

test('folding and unfolding keeps the place', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  for (let i = 0; i < 5; i++) { await page.mouse.click(340, 300); await page.waitForTimeout(150); }
  const words = await firstWords(page);
  const label = await status(page);
  for (let i = 0; i < 3; i++) {
    await page.setViewportSize(INNER);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.querySelector('.surface').classList.contains('two')), true);
    assert.ok(await page.evaluate((w) => document.querySelector('.flow').textContent.includes(w), words));
    // No text may cross the fold in the middle of the screen.
    assert.equal(await page.evaluate(() => {
      const walker = document.createTreeWalker(document.querySelector('.flow'), NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode);
        for (const r of range.getClientRects()) if (r.width && r.left < innerWidth / 2 - 1 && r.right > innerWidth / 2 + 1) return walker.currentNode.data;
      }
      return null;
    }), null);
    await page.setViewportSize(OUTER);
    await page.waitForTimeout(300);
    assert.equal(await firstWords(page), words);
  }
  assert.equal((await status(page)).split('%')[0].split(' / ')[0].replace('~', ''), label.split(' / ')[0].replace('~', ''));
});

test('highlights and notes go to their own files and survive a second phone', async (t) => {
  const kindleNotes = '# Kindle notes\n';
  const github = mockGitHub({ [`epubs/${NAME}`]: sample, 'notes/Sample.md': kindleNotes });
  const page = await phone(github, t);
  await open(page);
  for (let i = 0; i < 3; i++) { await page.mouse.click(340, 300); await page.waitForTimeout(150); }
  await highlight(page, 'Add note');
  await page.fill('textarea', 'Summarize this');
  await page.click('.box >> text="Save"');
  await page.waitForTimeout(200);
  await page.click('.ribbon');
  await page.waitForSelector('.ribbon.on');
  await leave(page);
  await page.waitForTimeout(800);

  assert.equal(github.text('notes/Sample.md'), kindleNotes);
  const markdown = github.text('notes/Sample.iphone.md');
  assert.match(markdown, /\n> .+\n\n\*\*Note:\*\* Summarize this\n$/);
  assert.ok(!markdown.includes('Bookmark'));
  const stored = JSON.parse(github.text(`metadata/annotations/${SHA}/iphone.json`));
  assert.equal(stored.annotations.length, 2);
  assert.ok(stored.annotations.some((a) => a.pos0 && a.pos1 && a.text && a.note === 'Summarize this'));

  // Another phone adds one of its own without losing the first.
  const second = await phone(github, t);
  await open(second);
  for (let i = 0; i < 3; i++) { await second.mouse.click(340, 300); await second.waitForTimeout(150); }
  await highlight(second, 'Highlight');
  await leave(second);
  await second.waitForTimeout(800);
  assert.equal(JSON.parse(github.text(`metadata/annotations/${SHA}/iphone.json`)).annotations.length, 3);
});

test('reads offline and pushes later', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  github.offline = true;
  await open(page);
  for (let i = 0; i < 3; i++) { await page.mouse.click(340, 300); await page.waitForTimeout(150); }
  await highlight(page, 'Highlight');
  await leave(page);
  await page.waitForTimeout(400);
  assert.deepEqual(github.writes, []);
  github.offline = false;
  await page.click('[aria-label="Sync now"]');
  await page.waitForTimeout(1000);
  assert.equal(github.writes.length, 3);
});

/** iOS suspends the app and later wakes the same page. */
async function suspend(page, meanwhile) {
  const show = (hidden) => page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await show(true);
  await page.waitForTimeout(400);
  await meanwhile();
  await show(false);
}

test('returning to the app fetches the new position and new books', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  await open(page);
  await page.mouse.click(340, 300);
  await page.waitForTimeout(200);
  await suspend(page, () => {
    assert.equal(github.writes.length, 1, 'leaving the app pushes the position');
    github.files.set(`metadata/progress/${SHA}/${KINDLE}.json`, Buffer.from(JSON.stringify({
      schema: 1, source: 'KOReader', contentSHA: SHA, timestamp: now() + 5, progress: 0.5, xpointer: '/body/DocFragment[4]/body/p[3]/text().0',
    })));
    github.files.set('epubs/New.epub', readFileSync(new URL('fixtures/positions.epub', import.meta.url)));
  });
  await page.waitForSelector('#toast:has-text("Resumed at 50%")');
  await page.waitForTimeout(500);
  await leave(page);
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
});

test('a new app version waits until the book is closed', async (t) => {
  version = 'one';
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t, 'allow');
  const cache = () => page.evaluate(async () => (await caches.keys()).join());
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await open(page);
  await page.evaluate(() => { window.sameApp = true; });
  await suspend(page, () => { version = 'two'; });
  const cached = () => page.evaluate(async () => (await caches.keys()).join()).catch(() => ''); // the update reloads the page
  for (let i = 0; i < 100 && await cached() !== 'pagefold-two'; i++) await page.waitForTimeout(100);
  assert.equal(await cached(), 'pagefold-two');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.sameApp), true, 'reading is not interrupted');
  await page.mouse.click(190, 20);
  await page.click('[aria-label="Back to library"]');
  await page.waitForFunction(() => !window.sameApp && document.querySelector('.card'));
  assert.equal(await cache(), 'pagefold-two');
});

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1';

test('Safari explains the Home Screen first, the installed app does not', async (t) => {
  const page = await visit(mockGitHub({}), t, { standalone: false, userAgent: SAFARI });
  await page.waitForSelector('#setup h1');
  assert.match(await page.innerText('#setup'), /menu button next to the address[\s\S]*Add to Home Screen[\s\S]*Open as Web App/);
  assert.equal(await page.locator('#setup input').count(), 0);
  await page.click('text="Continue in the browser instead"');
  await page.waitForSelector('text="Connect my library"');
  const other = await visit(mockGitHub({}), t, { standalone: false, userAgent: SAFARI.replace('Version/27.1', 'CriOS/143.0') });
  await other.waitForSelector('#setup h1');
  assert.match(await other.innerText('#setup'), /works best in Safari/);
  const app = await visit(mockGitHub({}), t, { standalone: true, userAgent: SAFARI });
  await app.waitForSelector('text="Connect my library"');
});

test('someone who signed in with a code stays signed in, and the short-lived token is renewed', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await visit(github, t, { standalone: true });
  const account = (change) => page.evaluate(async (values) => {
    const { kv } = await import('./js/store.js');
    const stored = await kv.get('account');
    if (values) await kv.set('account', { ...stored, ...values });
    return stored;
  }, change);
  // waitForFunction takes a promise for a true answer, so this asks again itself.
  const renewed = async (token) => {
    for (let i = 0; i < 100 && (await account()).token !== token; i++) await page.waitForTimeout(100);
    assert.equal((await account()).token, token);
  };
  Object.assign(github, { issued: 1, valid: 'ghu_1', refresh: 'ghr_1' });
  await page.evaluate(async (expires) => (await import('./js/store.js')).kv.set('account', { token: 'ghu_1', refresh: 'ghr_1', expires, owner: 'me', repo: 'library', branch: 'main' }), now() + 28800);
  await page.reload();
  await synced(page);

  // About to end: one refresh, although a sync makes many requests.
  await account({ expires: now() + 60 });
  await page.reload();
  await synced(page);
  await renewed('ghu_2');
  // Ended early: GitHub's 401 leads to a refresh as well.
  github.valid = 'something else';
  await page.click('[aria-label="Sync now"]');
  await renewed('ghu_3');
  assert.equal(github.relay.filter((r) => r === '/token refresh_token').length, 2);

  // Revoked on GitHub: the books stay, and signing in again is enough.
  Object.assign(github, { valid: 'revoked', refresh: 'revoked' });
  await page.click('[aria-label="Sync now"]');
  await githubPage(page, github);
  await page.click('header >> text="Sign in again"');
  await page.click('text="Continue with GitHub"');
  await synced(page);
  assert.equal(await page.locator('.card').count(), 1);
  assert.equal((await account()).repo, 'library');
});

test('signs in on GitHub and comes back, without a code to type', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await visit(github, t);
  const stored = () => page.evaluate(async () => (await import('./js/store.js')).kv.get('account'));
  await githubPage(page, github);
  await page.click('text="Connect my library"');
  await page.click('text="Continue with GitHub"');
  await synced(page);
  assert.equal(new URL(page.url()).search, '', 'the answer does not stay in the address');
  assert.equal(github.authorize.redirect_uri, 'https://nhoelterhoff.github.io/pagefold/');
  assert.equal(github.authorize.code_challenge_method, 'S256');
  assert.deepEqual(github.relay, ['/token code code_verifier']);
  assert.equal((await stored()).web, true);

  // Renewing says which kind of sign-in it is, because this one needs the relay's secret.
  github.valid = 'something else';
  await page.click('[aria-label="Sync now"]');
  for (let i = 0; i < 100 && (await stored()).token !== 'ghu_2'; i++) await page.waitForTimeout(100);
  assert.equal((await stored()).token, 'ghu_2');
  assert.equal(github.relay.at(-1), '/token refresh_token via');

  // Revoked: signing in again keeps the books.
  Object.assign(github, { valid: 'revoked', refresh: 'revoked' });
  await page.click('[aria-label="Sync now"]');
  await page.click('header >> text="Sign in again"');
  await page.click('text="Continue with GitHub"');
  await synced(page);
  assert.equal(await page.locator('.card').count(), 1);
  assert.equal((await stored()).repo, 'library');

  // A link with someone else's answer changes nothing.
  const [before, calls] = [await stored(), github.relay.length];
  await page.goto(`${base}?code=${'x'.repeat(20)}&state=made-up`);
  await synced(page);
  assert.deepEqual(await stored(), before);
  assert.equal(github.relay.length, calls);
});

test('a sign-in that GitHub did not finish can be repeated, or done with a token', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await visit(github, t);
  await githubPage(page, github, (state) => `error=access_denied&state=${state}`);
  await page.click('text="Connect my library"');
  await page.click('text="Continue with GitHub"');
  await page.waitForSelector('.error:has-text("cancelled on GitHub")');
  await page.goto(`${base}?code=${'x'.repeat(20)}&state=made-up`);
  await page.waitForSelector('.error:has-text("not started here")');
  assert.deepEqual(github.relay, []);
  // The one other way needs no relay.
  assert.deepEqual(await page.locator('.quiet').allTextContents(), ['Use a token instead']);
  await page.click('text="Use a token instead"');
  await page.fill('#token', 'secret-token');
  await page.click('text="Connect"');
  await synced(page);
  assert.deepEqual(github.relay, []);
});

test('the Home Screen app signs in on GitHub’s page, wherever iOS comes back', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await visit(github, t, { standalone: true });
  const account = (p) => p.evaluate(async () => (await import('./js/store.js')).kv.get('account'));
  // It comes back to the app.
  await githubPage(page, github);
  await page.click('text="Connect my library"');
  await page.click('text="Continue with GitHub"');
  await synced(page);
  assert.equal((await account(page)).web, true);

  // It ends in a page on top that shares the app's storage: the app picks the sign-in up.
  await page.click('[aria-label="Menu"]');
  await page.click('text="Sign in again"');
  await page.evaluate(async () => {
    const { kv } = await import('./js/store.js');
    await kv.set('account', { ...await kv.get('account'), token: 'ghu_other' });
    window.before = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => !window.before);
  await page.waitForSelector('#library .card');

  // It ends in Safari. Back in the app, there is a way that works.
  const other = await visit(github, t, { standalone: true });
  await other.context().route('https://github.com/login/oauth/authorize**', (route) => route.fulfill({ status: 204 })); // the app stays as it was
  await other.click('text="Connect my library"');
  assert.equal(await other.locator('.waiting').textContent(), '');
  await other.click('text="Continue with GitHub"');
  await other.waitForTimeout(500);
  await other.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await other.waitForSelector('.waiting:has-text("use a token here")');

  // Safari itself knows nothing of the app: that is said there, and nothing is signed in.
  const safari = await visit(github, t, { standalone: false });
  await safari.goto(`${base}?code=${'c'.repeat(20)}&state=from-the-app`);
  await safari.waitForSelector('.error:has-text("app on your Home Screen")');
  assert.equal(await account(safari), undefined);
  // Also when Safari has a library of its own.
  await githubPage(safari, github);
  await safari.goto(base);
  await safari.click('text="Continue in the browser instead"');
  await safari.click('text="Connect my library"');
  await safari.click('text="Continue with GitHub"');
  await synced(safari);
  await safari.goto(`${base}?code=${'c'.repeat(20)}&state=from-the-app`);
  await safari.waitForSelector('#toast:has-text("app on your Home Screen")');
});

test('asks for the repository when the app has none, or there is a choice', async (t) => {
  const github = mockGitHub({});
  Object.assign(github, { repos: [] });
  const page = await visit(github, t, { standalone: true });
  await githubPage(page, github);
  await page.click('text="Connect my library"');
  await page.click('text="Continue with GitHub"');
  await page.waitForSelector('text="Set it up on GitHub"');
  github.repos = ['me/library', 'me/other'];
  await page.click('text="I have done this"');
  await page.click('.rows >> text="me/library"');
  await page.waitForSelector('text="No books yet"');
});

const PAPERS = ['README.md', 'AGENTS.md', 'CLAUDE.md', '.agents/skills/daily-edition/SKILL.md', '.claude/skills/daily-edition/SKILL.md', '.agents/skills/handle-notes/SKILL.md', '.claude/skills/handle-notes/SKILL.md'];
const SEEDED = ['epubs/README.md', 'epubs/Reading in Pagefold.epub', 'epubs/Your Library on GitHub.epub', 'epubs/The Daily Edition - Sample.epub'];

test('a new library can be made on GitHub when Pagefold may not', async (t) => {
  const github = mockGitHub({});
  Object.assign(github, { repos: ['me/work'], empty: true, accepted: true });
  const page = await visit(github, t, { standalone: true });
  await githubPage(page, github);
  await page.click('text="Create a new library"');
  await page.click('text="Continue with GitHub"');
  await page.click('text="Create my library"');
  await page.waitForSelector('text="Set it up on GitHub"'); // GitHub refused
  await page.waitForSelector('text=/Resource not accessible by integration \\(403\\)/');
  assert.equal(github.asked.length, 1);
  const form = new URL(await page.getAttribute('text="Create on GitHub"', 'href'));
  assert.equal(form.origin + form.pathname, 'https://github.com/new');
  assert.deepEqual([form.searchParams.get('name'), form.searchParams.get('visibility')], ['my-library', 'private']);
  // Back from creating it, the app still has no access.
  await suspend(page, () => {});
  await page.waitForTimeout(300);
  assert.ok(await page.isVisible('text="Set it up on GitHub"'));
  // It was made public by mistake, which a new library may not be.
  github.public = true;
  await suspend(page, () => { github.repos = ['me/work', 'me/library']; });
  await page.waitForSelector('text="This repository is public"');
  assert.equal(await page.locator('text="Use it although it is public"').count(), 0);
  assert.deepEqual(github.writes, []);
  github.public = false;
  await page.click('text="Check again"');
  await synced(page);
  assert.deepEqual(github.writes, [SEEDED[0], ...PAPERS, ...SEEDED.slice(1)]);
  assert.equal(await page.locator('.card').count(), 3);
});

test('creates a private library with the guides in it, and what was marked in them', async (t) => {
  const github = mockGitHub({});
  Object.assign(github, { repos: [], creates: 'taken' });
  const page = await visit(github, t, { standalone: true });
  await githubPage(page, github);
  // First the guides without GitHub, with a highlight.
  await page.click('text="Read the guides without GitHub"');
  await page.waitForFunction(() => document.querySelectorAll('.shelf .card img').length === 3);
  await open(page);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(300); }
  await highlight(page, 'Highlight');
  await page.waitForFunction(() => document.querySelector('.marks .highlight i'));
  await leave(page);

  await page.click('.invitation >> text="Connect GitHub"');
  await page.click('text="Create a new library"');
  await page.click('text="Continue with GitHub"');
  await page.waitForSelector('text="Create my library"');
  assert.deepEqual(github.asked, []);
  await page.click('text="Create my library"');
  await page.waitForSelector('text=/already have a repository called my-library/');
  assert.equal(await page.locator('text="Create on GitHub"').count(), 0);
  await page.click('.back');
  github.creates = true;
  github.failOn = 'epubs/Your Library on GitHub.epub'; // the connection drops halfway
  await page.click('text="Create my library"');
  await page.waitForSelector('header.problem');
  assert.deepEqual([github.asked[1].name, github.asked[1].private], ['my-library', true]);
  github.failOn = null;
  await page.reload();
  await synced(page);
  await page.waitForSelector('.card.resume:has-text("Reading in Pagefold")');
  assert.equal(await page.locator('.card').count(), 3);
  assert.deepEqual(github.writes.filter((w) => w.startsWith('epubs/')), SEEDED);
  assert.deepEqual(github.writes.filter((w) => PAPERS.includes(w)), PAPERS);
  assert.match(github.text('AGENTS.md'), /^# Instructions for AI agents/);
  assert.match(github.text(PAPERS[3]), /^---\nname: daily-edition\n/);
  // The very same bytes, so that an e-reader shares the position.
  const file = readFileSync(new URL('../app/guides/reading.epub', import.meta.url));
  assert.ok(github.files.get(SEEDED[1]).equals(file));
  assert.equal(JSON.parse(github.text(`metadata/annotations/${blobSha(file)}/iphone.json`)).annotations.length, 1);
  const place = JSON.parse(github.text(github.writes.find((w) => w.startsWith(`metadata/progress/${blobSha(file)}/`))));
  assert.ok(place.contentSHA === blobSha(file) && place.progress > 0);

  // The guides in the settings are the same books, and a deleted one does not come back.
  await page.click('[aria-label="Menu"]');
  await page.click('text="Guide books"');
  await page.waitForSelector('.sheet .card:has-text("Reading in Pagefold") .meter');
  await page.click('[aria-label="Back to the library"]');
  github.files.delete(SEEDED[3]);
  await page.click('[aria-label="Sync now"]');
  await page.waitForFunction(() => document.querySelectorAll('.shelf .card').length === 2);
  assert.ok(!github.files.has(SEEDED[3]));
});

test('says which permission is missing when GitHub refuses to create', async (t) => {
  const github = mockGitHub({});
  Object.assign(github, { repos: ['me/work'] });
  const page = await visit(github, t, { standalone: true });
  await githubPage(page, github);
  await page.click('text="Create a new library"');
  await page.click('text="Continue with GitHub"');
  await page.click('text="Create my library"');
  await page.waitForSelector('text="One permission is missing"');
  assert.equal(await page.getAttribute('text="Open the app’s settings"', 'href'), 'https://github.com/settings/installations/1');
  Object.assign(github, { creates: true, accepted: true });
  await page.click('text="Try again"');
  await page.click('text="Create my library"');
  await synced(page);
  assert.equal(await page.locator('.card').count(), 3);
  // Without any installation the reason is another one.
  const other = mockGitHub({});
  Object.assign(other, { repos: [] });
  const second = await visit(other, t, { standalone: true });
  await githubPage(second, other);
  await second.click('text="Create a new library"');
  await second.click('text="Continue with GitHub"');
  await second.click('text="Create my library"');
  await second.waitForSelector('text=/not installed in your account yet/');
});

test('connecting adds nothing, and warns when the repository is public', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  Object.assign(github, { public: true });
  const page = await visit(github, t, { standalone: true });
  await githubPage(page, github);
  await page.click('text="Connect my library"');
  await page.click('text="Continue with GitHub"');
  await page.waitForSelector('text="This repository is public"');
  await page.click('text="Use it although it is public"');
  await synced(page);
  assert.equal(await page.locator('.card').count(), 1);
  assert.deepEqual(github.writes, []);
});

test('without GitHub there are guides to read, and nothing about them is ever sent', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await visit(github, t);
  const requests = [];
  page.on('request', (r) => { if (!r.url().startsWith(base) && !/^(blob|data):/.test(r.url())) requests.push(r.url()); });
  await page.click('text="Read the guides without GitHub"');
  await page.waitForFunction(() => document.querySelectorAll('.shelf .card img').length === 3);
  await open(page);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(300); }
  await highlight(page, 'Highlight');
  await page.waitForFunction(() => document.querySelector('.marks .highlight i'));
  await leave(page);
  // The place and the library are still there after a restart.
  await page.reload();
  await page.waitForSelector('.card.resume:has-text("Reading in Pagefold")');
  assert.deepEqual(requests, []);
  const record = () => page.evaluate(async () => (await import('./js/store.js')).books.get('guide-reading'));
  const kept = await record();
  assert.ok(kept.position.progress > 0 && kept.annotations.length === 1);

  // Connecting is one tap away, and going back returns to the library.
  await page.click('.invitation >> text="Connect GitHub"');
  assert.equal(await page.locator('text="Read the guides without GitHub"').count(), 0);
  await page.click('.back');
  await page.click('.invitation >> text="Connect GitHub"');
  await page.click('text="Connect my library"');
  await page.click('text="Use a token instead"');
  await page.fill('#token', 'secret-token');
  await page.click('text="Connect"');
  await synced(page);
  assert.equal(await page.locator('.card').count(), 1, 'only the own book');
  assert.equal(await page.locator('.invitation').count(), 0);

  // The guides are in the settings now, at the same place, and still private.
  await page.click('[aria-label="Menu"]');
  await page.click('text="Guide books"');
  await page.click('.sheet .card:has-text("Reading in Pagefold")');
  await page.waitForSelector('#reader:not([hidden])');
  await page.waitForFunction(() => document.querySelector('.flow').textContent && !document.querySelector('.flow').style.visibility);
  await page.waitForTimeout(400);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  await highlight(page, 'Highlight');
  await suspend(page, () => {});
  await leave(page);
  await page.click('[aria-label="Sync now"]');
  await synced(page);
  await page.waitForTimeout(500);
  assert.equal((await record()).annotations.length, 2);
  assert.deepEqual(github.writes, []);
});

test('says what is wrong with a token', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await visit(github, t);
  const attempt = async (message) => {
    await page.fill('#token', 'secret-token');
    await page.click('text="Connect"');
    await page.waitForSelector(`.error:has-text("${message}")`);
  };
  await page.click('text="Connect my library"');
  await page.click('text="Use a token instead"');
  github.expired = true;
  await attempt('does not accept this token');
  Object.assign(github, { expired: false, readOnly: true });
  await attempt('can read your repository but not save');
  Object.assign(github, { readOnly: false, offline: true });
  await attempt('could not be reached');
  github.offline = false;
  await page.click('text="Connect"');
  await synced(page);
});

test('counts the days read on the e-reader and the phone together', async (t) => {
  const saved = (day, message = 'Save iPhone reading position') => ({ commit: { message, author: { date: `${day}T12:00:00Z` } } });
  // The e-reader has every day from 20 July 2026 to 3 February 2027. See make-statistics.py.
  const statistics = readFileSync(new URL('fixtures/statistics.sqlite3', import.meta.url));
  const github = mockGitHub({ [`epubs/${NAME}`]: sample, 'stats/statistics.sqlite3': statistics });
  github.commits = [saved('2027-02-06', 'Save KOReader reading position'), saved('2027-02-05'), saved('2027-02-05'), saved('2027-02-04')];
  const page = await visit(github, t);
  await page.clock.setFixedTime(new Date('2027-02-06T12:00:00Z'));
  await connect(page);
  await synced(page);
  const stats = () => page.innerText('.stats');
  await page.click('role=tab[name="Stats"]');
  await page.waitForSelector('.streak');
  assert.match(await stats(), /^201\s+days in a row[\s\S]*Read today to make it 202\.[\s\S]*Longest streak\s+201 days\s+Read in February\s+5 days\s+Last seven days\s+5 min/);
  assert.equal(await page.locator('.streak li.read').count(), 6);
  assert.equal(await page.locator('.streak li.open').count(), 1);

  // Half an hour on one page is a break. Like in KOReader, two minutes of it count.
  const read = async (from, to) => {
    await page.click('role=tab[name="Books"]');
    await page.clock.setFixedTime(new Date(from));
    await open(page);
    await page.clock.setFixedTime(new Date(to));
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(400);
    await leave(page);
    await page.click('role=tab[name="Stats"]');
  };
  await read('2027-02-06T12:00:00Z', '2027-02-06T12:30:00Z');
  await page.waitForSelector('text="You have read today."');
  assert.match(await stats(), /Last seven days\s+7 min/);
  const own = [...github.files.keys()].filter((path) => path.startsWith('stats/iphone/'));
  assert.match(own.join(), /^stats\/iphone\/[\da-f]{32}\/2027-02\.sqlite3$/);
  assert.deepEqual(readSeconds(new Uint8Array(github.files.get(own[0]))), [['2027-02-06', 120]]);
  assert.deepEqual(github.files.get('stats/statistics.sqlite3'), statistics);

  assert.match(await stats(), /^202\s+days in a row/);
  // The book that was opened is the one to finish, and one tap away.
  await page.click('.near');
  await page.waitForSelector('#reader:not([hidden])');
  await page.waitForFunction(() => document.querySelector('.status').dataset.place);
  await page.waitForTimeout(400);
  await page.mouse.click(190, 20);
  await page.click('[aria-label="Back to library"]');
  await page.waitForSelector('.streak');

  // A file that cannot be read never turns the streak into nothing.
  github.files.set('stats/statistics.sqlite3', Buffer.from('damaged'));
  await page.click('[aria-label="Sync now"]');
  await synced(page);
  assert.match(await stats(), /^202\s+days in a row/);

  // Read without a connection and sent a day later, it still counts on its own day.
  github.offline = true;
  await read('2027-02-07T12:00:00Z', '2027-02-07T12:01:30Z');
  await page.waitForSelector('text="203"');
  github.offline = false;
  await page.clock.setFixedTime(new Date('2027-02-08T12:00:00Z'));
  await page.click('[aria-label="Sync now"]');
  await page.waitForSelector('text="Read today to make it 204."');
  assert.match(await stats(), /^203\s+days in a row/);
  // The numbers come from the phone, so they are there before the sync has sent the file.
  const sent = () => readSeconds(new Uint8Array(github.files.get(own[0])));
  for (let i = 0; i < 100 && sent().length < 2; i++) await page.waitForTimeout(50);
  assert.deepEqual(sent(), [['2027-02-06', 120], ['2027-02-07', 90]]);

  // A new phone finds all of it in the library, and what the first one sent late does not count as read on that day.
  github.commits.unshift(saved('2027-02-08'));
  const other = await visit(github, t);
  await other.clock.setFixedTime(new Date('2027-02-08T12:00:00Z'));
  await connect(other);
  await synced(other);
  await other.click('role=tab[name="Stats"]');
  await other.waitForSelector('.streak');
  assert.match(await other.innerText('.stats'), /^4\s+days in a row/); // the e-reader's file is damaged now
});

test('counts reading days without GitHub too', async (t) => {
  const page = await visit(mockGitHub({}), t);
  await page.click('text="Read the guides without GitHub"');
  await page.click('role=tab[name="Stats"]');
  await page.waitForSelector('text="Read today to start."');
  await page.click('role=tab[name="Books"]');
  await open(page);
  await page.clock.setFixedTime(Date.now() + 61_000);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(400);
  await leave(page);
  await page.click('role=tab[name="Stats"]');
  await page.waitForSelector('text="You have read today."');
  assert.match(await page.innerText('.stats'), /^1\s+day in a row/);
});

test('archiving moves the book in one commit', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  await open(page);
  await page.mouse.click(190, 20);
  await page.click('.tabs >> text=Go to');
  await page.locator('input[type=range]').fill('1000');
  await page.waitForTimeout(500);
  await page.mouse.click(190, 200);
  await page.mouse.click(340, 300);
  await page.click('.box >> text="Archive"');
  await page.waitForSelector('#toast:has-text("Moved to the archive")');
  assert.ok(github.files.has(`archive/${NAME}`));
  assert.ok(!github.files.has(`epubs/${NAME}`));
});

test('a book cannot run code or load anything from the network', async (t) => {
  const page = await phone(mockGitHub({}), t);
  const requests = [];
  page.on('request', (r) => { if (!r.url().startsWith(base) && !/^(blob|data):/.test(r.url())) requests.push(r.url()); });
  const left = await page.evaluate(async () => {
    const { Epub } = await import('./js/epub.js');
    const book = Object.assign(new Epub(), { urls: new Map(), css: new Map(), zip: { has: () => false } });
    const doc = new DOMParser().parseFromString(`<html xmlns="http://www.w3.org/1999/xhtml"><body onload="window.pwned=1">
      <script>window.pwned=1</script><img src="https://evil.example/x.png" onerror="window.pwned=1"/><iframe src="https://evil.example"/>
      <p style="background:url(https://evil.example/y.png)">x</p><a href="javascript:window.pwned=1">a</a>
      <svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:1"><text>t</text></a></svg></body></html>`, 'application/xhtml+xml');
    await book.sanitize(doc, 'a.xhtml');
    document.querySelector('.flow').append(document.importNode(doc.documentElement, true));
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    return [window.pwned, document.querySelector('.flow').innerHTML];
  });
  assert.equal(left[0], undefined);
  assert.doesNotMatch(left[1].replace(/data-href="[^"]*"/g, ''), /evil|javascript:|onload|onerror/);
  assert.deepEqual(requests, []);
});

/** The installed app on iOS 27.2: the screen is 466 wide, the page gets 382, and touches beyond that reach only the root. */
async function duo(github, t) {
  const page = await visit(github, t, { standalone: true, isMobile: true, viewport: { width: 382, height: 678 }, screenWidth: 466 });
  await page.waitForSelector('html.taken.rail', { state: 'attached' });
  await connect(page);
  await synced(page);
  return page;
}
const touchStrip = (page, label, dx = 0) => page.evaluate(([name, move]) => {
  const button = [...document.querySelectorAll('#rail button')].find((b) => (b.ariaLabel ?? b.textContent) === name);
  const { left, top, width, height } = button.getBoundingClientRect();
  const [x, y] = [left + width / 2, top + height / 2];
  const send = (type, clientX) => document.documentElement.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, clientX, clientY: y }));
  send('pointerdown', x);
  send('pointerup', x + move);
}, [label, dx]);

test('uses the strip beside the clock on the iPhone Duo', async (t) => {
  const page = await duo(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  assert.equal(await page.evaluate(() => document.documentElement.clientWidth), 466);
  // iOS moves the clock down to 239 for a timer and music, without telling the page.
  const clear = async (where) => {
    const boxes = await page.evaluate(() => [...document.querySelectorAll('#rail button')].map((b) => {
      const { top, bottom } = b.getBoundingClientRect();
      return [Math.round(top), Math.round(bottom)];
    }));
    assert.ok(boxes.length >= 4 && boxes.every(([top, bottom], i) => top >= 248 && bottom - top >= 44 && bottom <= 668 && top >= (boxes[i - 1]?.[1] ?? 0)), `${where}: ${JSON.stringify(boxes)}`);
  };
  await clear('the library');
  await touchStrip(page, 'Archive');
  await page.waitForSelector('.empty:has-text("archive appear here")');
  await touchStrip(page, 'Books');
  await open(page);
  await clear('a book');
  const page0 = await firstWords(page);
  const line = () => page.evaluate(() => {
    const [bar, done] = [...document.querySelectorAll('#rail .bar, #rail .bar i')].map((e) => e.getBoundingClientRect().height);
    return { bar, done, chapter: document.querySelector('#rail .chapter').textContent, numbers: document.querySelectorAll('#rail .metric b').length };
  });
  const line0 = await line();
  assert.ok(line0.bar > 150 && line0.numbers === 1, JSON.stringify(line0));
  await touchStrip(page, 'Next page');
  await page.waitForTimeout(200);
  const line1 = await line();
  assert.ok(line1.done > line0.done && line1.chapter, JSON.stringify(line1));
  // Marks where chapters start: the ones already read stand out against the filled part.
  const marks = await page.evaluate(() => [...document.querySelectorAll('#rail .bar b')].map((b) => [parseFloat(b.style.top), b.className, getComputedStyle(b).backgroundColor]));
  assert.ok(marks.length >= 3, JSON.stringify(marks));
  assert.ok(marks.every(([at], i) => at >= (marks[i - 1]?.[0] ?? 0) + 2 && at <= 98));
  const page1 = await firstWords(page);
  assert.notEqual(page1, page0);
  await touchStrip(page, 'Next page', -120); // a swipe that starts at the edge
  await page.waitForTimeout(200);
  assert.notEqual(await firstWords(page), page1);
  await touchStrip(page, 'Bookmark this page');
  await page.waitForSelector('#rail [aria-label="Bookmark this page"][aria-pressed=true]', { state: 'attached' });
  await touchStrip(page, 'Menu');
  await page.waitForSelector('.panel.up');
  // Nothing in the strip answers while a menu covers it.
  await touchStrip(page, 'Next page');
  await page.click('[aria-label="Back to library"]');
  await page.waitForSelector('.card');
  // Unfolded, the page gives the strip back and takes the new size.
  await page.setViewportSize({ width: 867, height: 669 });
  await page.waitForSelector('html:not(.taken):not(.rail)', { state: 'attached' });
  await page.waitForFunction(() => document.documentElement.clientWidth === 867 && getComputedStyle(document.querySelector('#rail')).display === 'none');
  await page.setViewportSize({ width: 382, height: 678 });
  await page.waitForFunction(() => document.documentElement.clientWidth === 466 && document.querySelector('html.taken.rail'));
});

test('a tap at the very right turns the page on every screen', async (t) => {
  const github = () => mockGitHub({ [`epubs/${NAME}`]: sample });
  const forward = async (page, act, where) => {
    const before = await firstWords(page);
    await act();
    await page.waitForTimeout(250);
    assert.notEqual(await firstWords(page), before, where);
  };
  // What iOS does with a touch in the strip that it left out of the page.
  const lost = (page, x, y) => page.evaluate(([clientX, clientY]) => {
    for (const type of ['pointerdown', 'pointerup']) document.documentElement.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, clientX, clientY }));
  }, [x, y]);

  const outer = await duo(github(), t);
  await open(outer);
  const menu = await outer.evaluate(() => { const { top, height } = document.querySelector('#rail [aria-label="Menu"]').getBoundingClientRect(); return top + height / 2; });
  await forward(outer, () => outer.touchscreen.tap(465, menu), 'beside the menu button');
  await forward(outer, () => outer.touchscreen.tap(465, 120), 'below the clock');
  await forward(outer, () => outer.touchscreen.tap(465, 300), 'on the progress line');
  await forward(outer, () => lost(outer, 465, menu), 'beside the menu button, sent to the root');
  await forward(outer, () => lost(outer, 465, 120), 'below the clock, sent to the root');
  await touchStrip(outer, 'Menu');
  await outer.waitForSelector('.panel.up');
  const covered = await firstWords(outer);
  await lost(outer, 465, 120);
  await outer.waitForTimeout(250);
  assert.equal(await firstWords(outer), covered, 'nothing turns behind a menu');

  const inner = await visit(github(), t, { standalone: true, isMobile: true, viewport: { width: 867, height: 669 }, screenWidth: 466 });
  await connect(inner);
  await synced(inner);
  await lost(inner, 900, 300); // does nothing in the library
  await open(inner);
  await forward(inner, () => inner.touchscreen.tap(866, 300), 'the edge of the open Duo');
  await forward(inner, () => lost(inner, 900, 300), 'the strip beside the open Duo\'s page');

  const plain = await phone(github(), t);
  await open(plain);
  const { width, height } = plain.viewportSize();
  await forward(plain, () => plain.touchscreen.tap(width - 1, height / 2), 'the edge of a phone');
});

test('quick taps turn pages and nothing moves the app', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  const before = await status(page);
  await page.touchscreen.tap(250, 300);
  await page.touchscreen.tap(250, 300);
  await page.waitForTimeout(300);
  const number = (text) => Number(text.match(/\d+/)[0]);
  assert.equal(number(await status(page)), number(before) + 2);
  // iOS can move the page as a whole. The app moves it back.
  await page.evaluate(() => {
    document.documentElement.style.cssText += ';overflow:auto';
    document.body.style.marginBottom = '400px';
    window.scrollTo(0, 300);
  });
  await page.waitForFunction(() => window.scrollY === 0);
});

test('an open phone on its side shows four books in a row, and the open book takes the space of two', async (t) => {
  const files = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`epubs/${n}.epub`, n === 1 ? sample : Buffer.concat([sample.subarray(0, -2), Buffer.from([1, 0, 64 + n])])]));
  const page = await visit(mockGitHub(files), t, { standalone: true, viewport: { width: 867, height: 669 }, screenWidth: 466 });
  await connect(page);
  await synced(page);
  await open(page);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(500);
  await page.mouse.click(430, 20);
  await page.click('[aria-label="Back to library"]');
  await page.waitForSelector('.card.resume');
  const places = await page.evaluate(() => [...document.querySelectorAll('.shelf .card')].map((card) => {
    const { left, top } = card.getBoundingClientRect();
    return { left: Math.round(left), top: Math.round(top), cover: Math.round(card.querySelector('.cover').getBoundingClientRect().width) };
  }));
  const rows = [...new Set(places.map((p) => p.top))];
  assert.deepEqual(rows.map((top) => places.filter((p) => p.top === top).length), [3, 4]);
  assert.equal(places[3].left, places[0].left, 'nothing is left empty below the open book');
  assert.ok(places.every((p) => Math.abs(p.cover - places[0].cover) <= 1), 'all covers are as wide');
});

test('asks iOS for the space it can keep above the app on a phone on its side', async (t) => {
  const page = await visit(mockGitHub({}), t, { standalone: true, viewport: { width: 867, height: 669 }, screenWidth: 466 });
  const back = (gap) => page.evaluate(async (height) => {
    const meta = document.querySelector('meta[name=viewport]');
    const seen = [];
    const watch = new MutationObserver(() => seen.push(meta.content.includes('viewport-fit=cover')));
    watch.observe(meta, { attributes: true });
    // What iOS does: the page gets shorter, and the height it could have stays.
    Object.defineProperty(document.documentElement, 'clientHeight', { get: () => height, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => { setTimeout(resolve, 700); });
    delete document.documentElement.clientHeight;
    watch.disconnect();
    return [...seen, meta.content.includes('viewport-fit=cover')];
  }, 669 - gap);
  await page.waitForTimeout(3200);
  assert.deepEqual(await back(0), [true], 'nothing is missing, so nothing is touched');
  await page.waitForTimeout(3200);
  const asked = await back(82);
  assert.ok(asked.length > 1, 'the edges were asked for anew');
  assert.equal(asked.at(-1), true, 'and the page asks for them as before');
});

test('a highlight is drawn on its words, and its ends can be moved', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  await open(page);
  for (let i = 0; i < 3; i++) { await page.mouse.click(340, 300); await page.waitForTimeout(150); }
  const boxes = (name) => page.evaluate((n) => [...document.querySelectorAll(`.marks .${n} i`)].map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })), name);
  const quote = () => page.textContent('.box .quote');
  // One gesture: the word lights up while the finger is still down, and the marking grows with it.
  const live = [];
  await highlight(page, null, async () => live.push((await boxes('selection')).reduce((sum, b) => sum + b.width, 0)));
  assert.ok(live[0] > 5, 'the pressed word is marked');
  assert.ok(live[1] > live[0] && live[2] > live[1], `grows while dragging: ${live}`);
  const lines = await boxes('selection');
  assert.ok(lines.length >= 2 && lines.every((l) => l.width > 5 && l.height > 10 && l.height < 40), JSON.stringify(lines));
  const menu = await page.locator('.box').boundingBox();
  assert.ok(lines.every((l) => l.y + l.height <= menu.y || l.y >= menu.y + menu.height), 'the menu leaves the words visible');
  const text = await quote();
  await page.click('[aria-label="Move the end right"]');
  const longer = await quote();
  assert.ok(longer.startsWith(text) && longer.length > text.length);
  await page.click('[aria-label="Move the end left"]');
  assert.equal(await quote(), text);
  await page.click('.box >> text="Highlight"');
  await page.waitForFunction(() => document.querySelectorAll('.marks .highlight i').length && !document.querySelectorAll('.marks .selection i').length);

  // The highlight itself opens the menu, and does not turn the page.
  const [first] = await boxes('highlight');
  await page.touchscreen.tap(first.x + first.width / 2, first.y + first.height / 2);
  await page.click('[aria-label="Move the start right"]');
  const shorter = await quote();
  assert.ok(text.endsWith(shorter) && shorter.length < text.length);
  await page.click('.box >> text="Done"');
  await page.waitForTimeout(200);
  await leave(page);
  await page.waitForTimeout(800);
  const stored = () => JSON.parse(github.text(`metadata/annotations/${SHA}/iphone.json`)).annotations;
  assert.deepEqual(stored().map((a) => a.text), [shorter]);
  assert.ok(github.text('notes/Sample.iphone.md').includes(shorter.slice(0, 20)));

  await open(page);
  const [again] = await boxes('highlight');
  await page.touchscreen.tap(again.x + again.width / 2, again.y + again.height / 2);
  await page.click('.box >> text="Delete"');
  await page.waitForFunction(() => !document.querySelector('.marks .highlight i'));
});

test('long chapters continue on the next page, with no text cut off', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  for (const [size, columns] of [[OUTER, 1], [INNER, 2]]) {
    await page.setViewportSize(size);
    await page.waitForFunction((n) => (document.querySelector('.surface.two') ? 2 : 1) === n, columns);
    await page.waitForTimeout(300);
    let widest = 1;
    for (let i = 0; i < 4; i++) {
      const found = await page.evaluate(() => {
        const flow = document.querySelector('.flow').getBoundingClientRect();
        const boxes = [...document.querySelectorAll('.flow p')].flatMap((p) => [...p.getClientRects()]).filter((r) => r.width);
        return { cut: boxes.filter((r) => r.bottom > flow.bottom + 1).length, lefts: new Set(boxes.map((r) => Math.round((r.left - flow.left) / (parseFloat(getComputedStyle(document.querySelector('.flow')).columnWidth))))).size };
      });
      assert.equal(found.cut, 0, 'text below the page');
      widest = Math.max(widest, found.lefts);
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(200);
    }
    assert.ok(widest > 1, 'a chapter has several pages');
  }
});

test('sliding along the edges changes brightness and warmth, like KOReader', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  const number = async () => (await status(page)).match(/\d+/)[0]; // the total is still being counted
  const before = await number();
  const slide = async (x, from, to) => {
    await page.mouse.move(x, from);
    await page.mouse.down();
    await page.mouse.move(x, to, { steps: 6 });
    await page.mouse.up();
  };
  const light = () => page.evaluate(() => (document.querySelector('#warm').hidden ? null : document.querySelector('#warm').style.background));
  // iOS paints the area around the clock in the background of the body on top of the root's.
  const around = () => page.evaluate(() => [document.body, document.documentElement].map((e) => getComputedStyle(e).backgroundColor)
    .find((color) => color !== 'rgba(0, 0, 0, 0)'));
  assert.equal(await light(), null);
  assert.equal(await around(), 'rgb(246, 245, 241)');
  await slide(28, 200, 325);
  assert.equal(await light(), 'rgb(153, 153, 153)');
  assert.equal(await around(), 'rgb(148, 147, 145)');
  await slide(28, 325, 200);
  assert.equal(await light(), null);
  await slide(350, 325, 200);
  assert.equal(await light(), 'rgb(255, 196, 137)');
  assert.equal(await around(), 'rgb(246, 188, 129)');
  assert.equal(await number(), before, 'the page stays');
  assert.equal(await page.locator('.panel').count(), 0);

  // A swipe from the edge that drifts up or down turns the page and leaves the light alone.
  const warm = await light();
  const swipe = async (...points) => {
    await page.mouse.move(...points[0]);
    await page.mouse.down();
    for (const point of points.slice(1)) await page.mouse.move(...point, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(250);
  };
  await swipe([350, 300], [230, 220]);
  assert.equal(await light(), warm);
  assert.equal(Number(await number()), Number(before) + 1);
  await swipe([28, 300], [150, 390]);
  assert.equal(await light(), warm);
  assert.equal(await number(), before);
  await swipe([28, 300], [60, 315], [70, 420]); // starts sideways, then bends down
  assert.equal(await light(), warm);
});

test('the gutter lies on the fold and lines stay readable', async (t) => {
  // Unfolded and installed on iOS 27.2: 951 wide, of which the page gets 867.
  const page = await visit(mockGitHub({ [`epubs/${NAME}`]: sample }), t, { standalone: true, viewport: { width: 867, height: 669 }, screenWidth: 466 });
  await connect(page);
  await synced(page);
  await open(page);
  await page.keyboard.press('ArrowRight'); // past the cover
  await page.waitForSelector('.flow:not(.plate)');
  const clip = () => page.locator('.clip').boundingBox();
  const wide = await clip();
  assert.ok(Math.abs(wide.x + wide.width / 2 - 951 / 2) <= 1.5, JSON.stringify(wide));
  assert.ok(wide.x >= 24 && wide.x + wide.width <= 867 - 20);
  assert.equal(await page.locator('.flow.justify').count(), 0, 'narrow columns are not stretched');
  await page.setViewportSize({ width: 669, height: 869 });
  await page.waitForSelector('.surface:not(.two)');
  await page.waitForSelector('.flow.justify');
  assert.ok((await clip()).width > 600);
});

test('a cover fills the screen, centred, on the color of the paper', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  const look = () => page.evaluate(() => {
    const image = document.querySelector('.flow img');
    const [box, clip] = [image.getBoundingClientRect(), document.querySelector('.clip').getBoundingClientRect()];
    const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
    return {
      classes: document.querySelector('.flow').className, blend: getComputedStyle(image).mixBlendMode,
      fits: box.left >= clip.left - 1 && box.right <= clip.right + 1 && box.top >= clip.top - 1 && box.bottom <= clip.bottom + 1,
      filled: Math.max(image.naturalWidth * scale / clip.width, image.naturalHeight * scale / clip.height),
      off: Math.abs((box.left + box.right) / 2 - (clip.left + clip.right) / 2) + Math.abs((box.top + box.bottom) / 2 - (clip.top + clip.bottom) / 2),
    };
  });
  for (const size of [null, { width: 951, height: 669 }, { width: 669, height: 951 }]) {
    if (size) { await page.setViewportSize(size); await page.waitForTimeout(500); }
    const { classes, blend, fits, filled, off } = await look();
    assert.match(classes, /plate/);
    assert.equal(blend, 'multiply');
    assert.ok(fits && filled > 0.98 && off < 2, JSON.stringify({ fits, filled, off }));
  }
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => !document.querySelector('.flow').classList.contains('plate'));
});

test('a book keeps its own look: no app styles, no overlap, white pictures on paper', async (t) => {
  const page = await phone(mockGitHub({}), t);
  const seen = await page.evaluate(async () => {
    const { Epub } = await import('./js/epub.js');
    const { Reader, DEFAULTS } = await import('./js/reader.js');
    const picture = (ground, mark) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 200 });
      const context = canvas.getContext('2d');
      for (const [color, ...box] of [[ground, 0, 0, 600, 200], [mark, 100, 80, 300, 40]]) { context.fillStyle = color; context.fillRect(...box); }
      return canvas.toDataURL();
    };
    const doc = new DOMParser().parseFromString(`<html xmlns="http://www.w3.org/1999/xhtml"><body>
      <p class="label">WHERE THIS PART SITS</p><p><img id="chart" src="${picture('#fff', '#000')}"/></p>
      <p class="note"><strong>API:</strong> an agreed way.</p><p class="meta quote row box">Text</p>
      <p><img id="photo" src="${picture('#345', '#a86')}"/></p><p>Beside <img id="inline" src="${picture('#fff', '#000')}"/></p></body></html>`, 'application/xhtml+xml');
    const epub = Object.assign(new Epub(), { urls: new Map(), css: new Map(), zip: { has: () => false } });
    const { rules } = await epub.styles('.label { font-size: .72em; margin: 1em 0 -1.6em 0 } .note { border-left: 2px solid; padding-left: .7em }', 'a.css');
    document.querySelector('#setup').hidden = true;
    document.querySelector('#reader').hidden = false;
    const reader = new Reader(document.querySelector('.surface'), { ...DEFAULTS });
    await reader.open({ sections: [{}], language: 'en', plainText: async () => 'text', section: async () => ({ html: doc.documentElement, rules, globals: '' }), close() {} });
    await reader.show(0);
    const $ = (selector) => document.querySelector(`.flow ${selector}`);
    const note = getComputedStyle($('.note'));
    const other = getComputedStyle($('.meta'));
    return {
      gap: $('#chart').getBoundingClientRect().top >= $('.label').getBoundingClientRect().bottom,
      note: [note.display, note.borderTopWidth, note.borderRadius], other: [other.display, other.position, other.borderTopWidth],
      pictures: ['chart', 'photo', 'inline'].map((id) => $(`#${id}`).className),
    };
  });
  assert.deepEqual(seen, { gap: true, note: ['block', '0px', '0px'], other: ['block', 'static', '0px'], pictures: ['on-paper ink', '', ''] });
});

test('shows the time left, and learns the pace from pages that were read', async (t) => {
  const page = await visit(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await connect(page);
  await synced(page);
  await page.waitForFunction(() => /\d min/.test(document.querySelector('.card small:last-child').textContent));
  await open(page);
  for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(250); }
  const pace = () => page.evaluate(async () => (await import('./js/store.js')).kv.get('pace'));
  assert.equal(await pace(), undefined, 'skimming does not count');
  // One number at a time. A tap shows the next, the last one is nothing, and the choice stays.
  const seen = [];
  for (let i = 0; i < 6; i++) { seen.push((await page.textContent('.status')).trim()); await page.click('.metric'); }
  for (const [i, pattern] of [/^\d+ min left in chapter$/, /^\d+ min left in book$/, /^~?\d+ of \d+$/, /^\d+% read$/, /^$/, /left in chapter$/].entries()) assert.match(seen[i], pattern);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(250);
  assert.match(await page.textContent('.status'), /left in book$/);
  // One page read slowly.
  await page.evaluate(() => { const { now } = Date; window.ahead = 0; Date.now = () => now() + window.ahead; });
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  const characters = await page.evaluate(() => {
    const clip = document.querySelector('.clip').getBoundingClientRect();
    return [...document.querySelectorAll('.flow p, .flow li')].filter((e) => { const r = e.getBoundingClientRect(); return r.left >= clip.left - 1 && r.right <= clip.right + 1; }).reduce((n, e) => n + e.textContent.length, 0);
  });
  assert.ok(characters > 150);
  await page.evaluate((ms) => { window.ahead += ms; }, characters / 400 * 60_000);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  const learned = await pace();
  assert.equal(learned.pages, 1);
  assert.ok(learned.rate > 200 && learned.rate < 900, String(learned.rate));
  // Hours on one page are a break.
  await page.evaluate(() => { window.ahead += 3 * 3_600_000; });
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  assert.equal((await pace()).pages, 1);
});

test('pages are measured again when a font arrives late', async (t) => {
  const page = await visit(mockGitHub({}), t);
  const counted = await page.evaluate(async () => {
    const { Reader, DEFAULTS } = await import('./js/reader.js');
    const doc = new DOMParser().parseFromString(`<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${'Some words that fill many lines and wrap differently in another font. '.repeat(150)}</p></body></html>`, 'application/xhtml+xml');
    document.querySelector('#setup').hidden = true;
    document.querySelector('#reader').hidden = false;
    const reader = new Reader(document.querySelector('.surface'), { ...DEFAULTS, font: 'book' });
    await reader.open({ sections: [{}], toc: [], language: 'en', plainText: async () => 'text', section: async () => ({ html: doc.documentElement, rules: 'p { font-family: Late, monospace }', globals: '' }), close() {} });
    await reader.show(0);
    const before = reader.pages;
    document.fonts.add(new FontFace('Late', 'url(fonts/noto-sans-latin-400-normal.woff2)'));
    void document.querySelector('.flow').offsetWidth;
    await document.fonts.ready;
    await new Promise((resolve) => { setTimeout(resolve, 1500); });
    const after = reader.pages;
    await reader.restyle();
    return { before, after, right: reader.pages };
  });
  assert.notEqual(counted.before, counted.right, 'the font makes a difference');
  assert.equal(counted.after, counted.right);
});

test('starts on a screen in the color it was left in, which matches the launch pictures', async (t) => {
  const page = await visit(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await connect(page);
  await synced(page);
  assert.equal(await page.locator('#splash').count(), 0, 'it goes once the library is there');
  // Without a saved copy of the app, and it never gets to start, so only the start screen shows.
  const context = await page.context().browser().newContext({ serviceWorkers: 'block', viewport: { width: 466, height: 678 } });
  t.after(() => context.close());
  await context.addInitScript(() => { localStorage.look = JSON.stringify({ night: true, was: true, paper: '#000000' }); });
  await context.route('**/js/main.js', () => {});
  const start = await context.newPage();
  await start.goto(base, { waitUntil: 'commit' });
  await start.waitForSelector('#splash .mark');
  const look = await start.evaluate(() => {
    const box = document.querySelector('#splash .mark').getBoundingClientRect();
    return [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor, Math.round(box.left + box.width / 2 - innerWidth / 2), Math.round(box.top + box.height / 2 - innerHeight / 2)];
  });
  assert.deepEqual(look, ['rgb(0, 0, 0)', 'rgba(0, 0, 0, 0)', 0, 0]);
  const pictures = await start.evaluate(async () => Promise.all([...document.querySelectorAll('link[rel=apple-touch-startup-image]')].map(async (link) => {
    const image = new Image();
    image.src = link.href;
    await image.decode();
    const [width, height, scale] = link.href.match(/(\d+)x(\d+)@(\d)/).slice(1).map(Number);
    if (!link.media.includes(`(device-width: ${width}px) and (-webkit-device-pixel-ratio: ${scale})`)) return false;
    const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
    context.drawImage(image, 0, 0);
    const paper = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).join();
    return image.naturalWidth === width * scale && image.naturalHeight === height * scale && paper === (link.media.includes('dark') ? '0,0,0' : '246,245,241');
  })));
  assert.ok(pictures.length >= 28 && pictures.every(Boolean));
  const media = await start.evaluate(() => [...document.querySelectorAll('link[rel=apple-touch-startup-image]')].map((link) => link.media));
  assert.equal(new Set(media).size, media.length, 'one picture for each screen');
  assert.ok(media.every((m) => !m.includes('device-height')), 'iOS 27 reports a wrong one');
});

test('holding a picture opens it, and it can be enlarged', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  const number = async () => /\d+/.exec(await status(page))[0];
  const before = await number();
  const box = await page.locator('.flow img').boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForSelector('.viewer img');
  await page.mouse.up();
  assert.equal(await number(), before, 'letting go does not turn the page');
  const width = async () => (await page.locator('.viewer img').boundingBox()).width;
  const fitted = await width();
  await page.mouse.dblclick(x, y);
  assert.ok(Math.abs(await width() / fitted - 2.5) < 0.02);
  const left = async () => (await page.locator('.viewer img').boundingBox()).x;
  const from = await left();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 60, y, { steps: 4 });
  await page.mouse.up();
  assert.ok(Math.abs(from - 60 - await left()) < 2);
  // Two fingers.
  await page.evaluate(() => {
    const view = document.querySelector('.viewer');
    view.setPointerCapture = () => {};
    const send = (type, pointerId, clientX) => view.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, clientX, clientY: 300 }));
    send('pointerdown', 11, 150); send('pointerdown', 12, 250); send('pointermove', 11, 180); send('pointermove', 12, 220);
    send('pointerup', 11, 180); send('pointerup', 12, 220);
  });
  assert.ok(Math.abs(await width() / fitted - 1) < 0.02, 'pinched back to the whole picture');
  await page.click('[aria-label="Close the picture"]');
  assert.equal(await page.locator('.viewer').count(), 0);
});

test('night mode follows the iPhone until someone chooses', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  const night = () => page.evaluate(() => [document.documentElement.classList.contains('night'), document.querySelector('meta[name=theme-color]').content]);
  await page.emulateMedia({ colorScheme: 'light' });
  assert.deepEqual(await night(), [false, '#f6f5f1']);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.classList.contains('night'));
  assert.deepEqual(await night(), [true, '#000000']);
  await page.click('[aria-label="Menu"]:visible, [aria-label="Settings"]:visible');
  await page.click('text="Night mode: like the iPhone"');
  await page.click('text="Night mode: on"');
  await page.waitForSelector('text="Night mode: off"');
  assert.equal((await night())[0], false, 'off stays off, also when iOS is dark');
  await page.reload();
  await page.waitForSelector('.card');
  assert.equal((await night())[0], false);
});

test('leaves the page to the app: no other dark mode, and on the iPhone no smaller page for the keyboard', async (t) => {
  for (const [standalone, resizes] of [[true, false], [undefined, true]]) {
    const page = await visit(mockGitHub({}), t, { standalone, ...(standalone ? {} : { userAgent: ANDROID }) });
    const [viewport, scheme] = await page.evaluate(() => [document.querySelector('meta[name=viewport]').content, getComputedStyle(document.documentElement).colorScheme]);
    assert.equal(viewport.includes('interactive-widget=resizes-content'), resizes);
    assert.match(scheme, /only/);
  }
});

test('the library stays put while it is scrolled and synced', async (t) => {
  const many = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`epubs/Book ${i + 10}.epub`, Buffer.concat([sample, Buffer.from([i])])]));
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample, ...many }), t);
  await page.waitForFunction(() => document.querySelectorAll('.shelf .card').length > 20);
  await page.waitForTimeout(1500);
  const moved = await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
    const finger = (type, on) => { const event = new Event(type); event.touches = on ? [{}] : []; dispatchEvent(event); };
    const shelf = document.querySelector('.shelf');
    window.shelf = shelf;
    window.card = shelf.children[5];
    const meta = document.querySelector('meta[name=viewport]');
    let flips = 0;
    new MutationObserver((list) => { flips += list.length; }).observe(meta, { attributes: true });
    finger('touchstart', true);
    shelf.scrollTop = 300;
    // The bounce at the end of a list: iOS shifts the page and brings it back by itself.
    let shift = 0;
    let corrections = 0;
    Object.defineProperty(visualViewport, 'offsetTop', { get: () => shift, configurable: true });
    const { scrollTo } = window;
    window.scrollTo = (...to) => { corrections++; scrollTo.apply(window, to); };
    for (shift = 30; shift > 0; shift -= 5) { visualViewport.dispatchEvent(new Event('scroll')); await wait(50); }
    visualViewport.dispatchEvent(new Event('scroll'));
    finger('touchend', false);
    await wait(600);
    const bounce = [corrections, flips];
    // A shift that stays is put right.
    shift = 30;
    visualViewport.dispatchEvent(new Event('scroll'));
    await wait(600);
    return { bounce, stays: corrections > 0, top: shelf.scrollTop };
  });
  assert.deepEqual(moved, { bounce: [0, 0], stays: true, top: 300 });
  await page.click('[aria-label="Sync now"]:visible');
  await page.waitForTimeout(1200);
  assert.deepEqual(await page.evaluate(() => [document.querySelector('.shelf') === window.shelf, window.shelf.children[5] === window.card, window.shelf.scrollTop]), [true, true, 300]);
});

test('reads aloud across pages and chapters, and stops when asked', async (t) => {
  const page = await visit(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await page.addInitScript(() => {
    window.spoken = [];
    window.hold = true;
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    let timer;
    const synth = {
      speaking: false, pending: false, paused: false,
      getVoices: () => [{ lang: 'en-US', name: 'Bells', voiceURI: 'com.apple.speech.synthesis.voice.Bells' }, { lang: 'en-US', name: 'Samantha', voiceURI: 'com.apple.voice.compact.en-US.Samantha' }],
      speak(u) {
        if (performance.now() - (synth.stopped ?? -1000) < 200) return; // iOS drops it, without an event
        window.voice = u.voice?.name;
        synth.speaking = true; window.spoken.push(u.text); const end = () => { if (window.hold) timer = setTimeout(end, 20); else { synth.speaking = false; u.onend(); } };
        timer = setTimeout(end, 20);
      },
      cancel() { clearTimeout(timer); synth.speaking = false; synth.stopped = performance.now(); },
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  });
  await page.reload();
  await connect(page);
  await synced(page);
  await open(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  await page.mouse.click(190, 20);
  await page.click('[aria-label="Read aloud"]');
  await page.waitForFunction(() => window.spoken.length === 1 && document.querySelector('.marks .spoken i'));
  const first = await page.evaluate(() => window.spoken[0]);
  assert.ok(first.length > 3);
  assert.equal(await page.evaluate(() => window.voice), 'Samantha');
  // The marked words are on the page, above the controls.
  const [mark, bar] = [await page.locator('.marks .spoken i').first().boundingBox(), await page.locator('#speaker').boundingBox()];
  assert.ok(mark.x >= 0 && mark.x < 382 && mark.y + mark.height <= bar.y + 1);
  await page.click('[aria-label="Next sentence"]');
  await page.waitForFunction(() => window.spoken.length === 2);
  await page.click('[aria-label="Pause"]');
  assert.equal(await page.evaluate(() => speechSynthesis.speaking), false);
  await page.evaluate(() => { window.section = document.querySelector('.flow').textContent.slice(0, 200); window.hold = false; });
  await page.click('[aria-label="Play"]');
  await page.waitForFunction(() => window.section !== document.querySelector('.flow').textContent.slice(0, 200) && window.spoken.length > 12);
  await page.evaluate(() => { window.hold = true; });
  const texts = await page.evaluate(() => window.spoken);
  assert.equal(texts[2], texts[1], 'playing starts the paused sentence again');
  assert.ok(texts.slice(3).every((text, i) => text !== texts[i + 2]), 'and then goes on');
  await page.click('[aria-label="Stop reading aloud"]');
  await page.waitForSelector('#speaker', { state: 'hidden' });
  assert.equal(await page.locator('.marks .spoken i').count(), 0);
});

test('shares a quote with its source, and all notes as a file', async (t) => {
  const page = await visit(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await page.addInitScript(() => {
    window.shared = [];
    navigator.share = async (data) => { window.shared.push({ text: data.text, files: await Promise.all((data.files ?? []).map(async (f) => [f.name, await f.text()])) }); };
    navigator.canShare = () => true;
  });
  await page.reload();
  await connect(page);
  await synced(page);
  await open(page);
  await highlight(page, 'Share');
  await page.waitForFunction(() => window.shared.length === 1);
  assert.match(await page.evaluate(() => window.shared[0].text), /^“.+”\n— .+/s);
  await highlight(page, 'Highlight');
  await page.waitForTimeout(200);
  await page.mouse.click(190, 20);
  await page.click('text="Notes"');
  await page.click('text="Share all as a file"');
  await page.waitForFunction(() => window.shared.length === 2);
  const [[name, text]] = await page.evaluate(() => window.shared[1].files);
  assert.equal(name, 'Sample.md');
  assert.match(text, /^# .+\n[^]+\n> /);
});

test('warm light takes out blue, always or in the evening', async (t) => {
  const page = await visit(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await page.clock.setFixedTime(new Date(2026, 11, 29, 15));
  await connect(page);
  await synced(page);
  const warm = () => page.evaluate(() => !document.querySelector('#warm').hidden);
  await page.click('[aria-label="Menu"]');
  assert.equal(await warm(), false);
  await page.click('text="Warm light: off"');
  await page.waitForSelector('text="Warm light: in the evening"');
  assert.equal(await warm(), false, 'not in the afternoon');
  await page.clock.setFixedTime(new Date(2026, 11, 29, 21));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => !document.querySelector('#warm').hidden);
  assert.equal(await page.getAttribute('meta[name=theme-color]', 'content'), '#f6bc81');
  await page.click('text="Warm light: in the evening"');
  await page.click('text="Warm light: always"');
  await page.waitForFunction(() => document.querySelector('#warm').hidden);
});

test('menus and library follow the text size of iOS, the book does not', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  const sizes = () => page.evaluate(() => ({
    ui: getComputedStyle(document.documentElement).getPropertyValue('--ui').trim(),
    heading: parseFloat(getComputedStyle(document.querySelector('#toast')).fontSize),
    book: parseFloat(getComputedStyle(document.querySelector('.flow')).fontSize),
  }));
  const before = await sizes();
  await page.evaluate(async () => {
    Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => true });
    const real = window.getComputedStyle;
    // What iOS answers for its body text at a large setting.
    window.getComputedStyle = (element, ...rest) => (element.style.visibility === 'hidden' && !element.className ? { fontSize: '23px' } : real(element, ...rest));
    const { followTextSize } = await import('./js/access.js');
    followTextSize();
    window.getComputedStyle = real;
  });
  const after = await sizes();
  assert.equal(after.ui, '1.353');
  assert.ok(after.heading > before.heading * 1.3);
  assert.equal(after.book, before.book);
});

test('works without tap zones: buttons, focus, and scrolling by a screen reader', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  const number = async () => Number(/\d+/.exec(await status(page))[0]);
  const first = await number();
  const press = (name) => page.evaluate((selector) => { const b = document.querySelector(selector); b.focus(); b.click(); }, name);
  await press('.to-next');
  await page.waitForFunction(() => /\d/.test(document.querySelector('.page-turned').textContent));
  assert.equal(await number(), first + 1);
  await press('.to-previous');
  await page.waitForTimeout(200);
  assert.equal(await number(), first);
  // A screen reader scrolls to the text it reads next, here on the following page.
  while (await page.evaluate(() => { const clip = document.querySelector('.clip'); return clip.scrollWidth < clip.clientWidth * 1.5 || Boolean(document.querySelector('.flow.plate')); })) {
    await press('.to-next');
    await page.waitForTimeout(150);
  }
  const long = await number();
  await page.evaluate(() => { const clip = document.querySelector('.clip'); clip.scrollLeft = clip.clientWidth; });
  await page.waitForTimeout(300);
  assert.equal(await number(), long + 1);
  assert.equal(await page.evaluate(() => document.querySelector('.clip').scrollLeft), 0);
  // A menu holds the focus, hides what is behind it, and gives the focus back.
  await press('.to-menu');
  await page.waitForSelector('.panel.up');
  const state = () => page.evaluate(() => [document.querySelector('.clip').closest('[inert]') !== null, document.querySelector('#layer').contains(document.activeElement)]);
  assert.deepEqual(await state(), [true, true]);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#layer').childElementCount);
  assert.equal((await state())[0], false);
  assert.ok(await page.evaluate(() => document.activeElement.classList.contains('to-menu')));
});

test('Increase Contrast makes the quiet text dark', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  const soft = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--soft').trim());
  const before = await soft();
  await page.emulateMedia({ contrast: 'more' });
  assert.notEqual(await soft(), before);
  assert.equal(await soft(), '#222');
});

test('suggestions go to a public form, with the device and nothing about the library', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await page.evaluate(() => { window.open = (url) => { window.opened = url; }; });
  for (const [label, template] of [['Suggest', 'feature_request.yml'], ['Report a problem', 'bug_report.yml']]) {
    await page.click('#library [aria-label="Menu"]');
    await page.click('text="Suggest an improvement"');
    await page.waitForSelector('text="Everyone can read it there,"');
    await page.click(`.box button:text-is("${label}")`);
    const url = new URL(await page.evaluate(() => window.opened));
    assert.equal(url.origin + url.pathname, 'https://github.com/nhoelterhoff/pagefold/issues/new');
    assert.deepEqual([...url.searchParams.keys()], ['template', 'device']);
    assert.equal(url.searchParams.get('template'), template);
    assert.match(url.searchParams.get('device'), /Screen \d+ × \d+.*, Pagefold \d+\.\d+\.\d+ \(dev\)$/);
    assert.doesNotMatch(url.href, /sample|library|secret/i);
  }
});

test('the settings show the version that is running and lead to the changes', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await page.evaluate(() => { window.open = (url) => { window.opened = url; }; });
  await page.click('#library [aria-label="Menu"]');
  const item = page.locator('.list button', { hasText: /^Version \d+\.\d+\.\d+/ });
  assert.match(await item.textContent(), /\(dev\)/);
  await item.click();
  assert.equal(await page.evaluate(() => window.opened), 'https://github.com/nhoelterhoff/pagefold/blob/main/CHANGELOG.md');
});

const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const hasBack = (page) => page.evaluate(() => 'CloseWatcher' in window);

test('back on Android closes what is open, one step at a time, before it leaves the app', async (t) => {
  const page = await visit(mockGitHub({ [`epubs/${NAME}`]: sample }), t, { userAgent: ANDROID });
  if (!await hasBack(page)) { t.skip('this browser has no close requests'); return; }
  const back = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }; // the same request as Android's gesture
  await page.click('text="Continue in the browser instead"');
  await page.click('text="Connect my library"');
  await page.click('text="Use a token instead"');
  await page.waitForSelector('#token');
  await back();
  assert.match(await page.textContent('#setup h1'), /Connect GitHub/);
  await back();
  await connect(page);
  await synced(page);

  await page.click('#library [aria-label="Menu"]');
  await page.click('text="Sign out"');
  await page.waitForSelector('.box');
  await back();
  assert.equal(await page.locator('#layer > *').count(), 0);
  await page.click('text="Archive"');
  await back();
  assert.equal(await page.getAttribute('text="Books"', 'aria-selected'), 'true');

  await open(page);
  await page.mouse.click(190, 20);
  await page.click('text="Contents"');
  await back();
  assert.equal(await page.locator('#layer > *').count(), 0);
  await page.mouse.click(190, 20);
  await back();
  assert.equal(await page.locator('#layer > *').count(), 0);
  await highlight(page);
  await back();
  assert.equal(await page.locator('.box, .marks .selection i').count(), 0);
  assert.ok(await page.isVisible('#reader'), 'the book is still open');

  // After a link in the book, back returns to where it was.
  const place = await firstWords(page);
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.dataset.href = document.querySelector('.flow').dataset.last ?? '';
    link.className = 'try';
    link.textContent = 'link';
    link.style.cssText = 'position:fixed;left:150px;top:200px;z-index:9';
    document.querySelector('.surface').append(link);
  });
  const chapter = await page.evaluate(async () => {
    const { Epub } = await import('./js/epub.js');
    const { files } = await import('./js/store.js');
    const book = await Epub.open((await files.all())[0]);
    return book.sections.at(-1).path;
  });
  await page.evaluate((path) => { document.querySelector('.try').dataset.href = `/${path}`; }, chapter);
  await page.mouse.click(160, 210);
  await page.waitForTimeout(500);
  assert.notEqual(await firstWords(page), place);
  await back();
  await page.waitForTimeout(300);
  assert.equal(await firstWords(page), place);

  await back();
  await page.waitForSelector('#library:not([hidden]) .card');
  assert.ok(await page.isHidden('#reader'));
  // Nothing is left to close, so the next one belongs to Android.
  assert.equal(await page.evaluate(() => {
    let mine = false;
    const probe = new CloseWatcher();
    probe.onclose = () => { mine = true; };
    probe.requestClose();
    return mine;
  }), true);
});

test('Android offers to install, with the button of the browser once it is there', async (t) => {
  const page = await visit(mockGitHub({}), t, { userAgent: ANDROID });
  await page.waitForSelector('#setup h1:text-is("Install Pagefold")');
  assert.match(await page.innerText('#setup'), /three dots[\s\S]*Install app/);
  assert.doesNotMatch(await page.innerText('#setup'), /iPhone|iOS|Safari/);
  const offer = (outcome) => page.evaluate((answer) => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    event.prompt = async () => { window.asked = (window.asked ?? 0) + 1; };
    event.userChoice = Promise.resolve({ outcome: answer });
    dispatchEvent(event);
  }, outcome);
  await offer('dismissed');
  await page.click('#setup button:text-is("Install")');
  await page.waitForSelector('text="Open your browser’s menu"'); // the button works once
  assert.equal(await page.evaluate(() => window.asked), 1);
  await offer('accepted');
  await page.click('#setup button:text-is("Install")');
  await page.waitForSelector('#setup h1:text-is("Pagefold is on its way")');
  await page.click('text="Continue in the browser instead"');
  assert.equal(await page.textContent('#setup h1'), 'Your books, on your phone');

  // Later it is in the settings.
  await page.click('text="Read the guides without GitHub"');
  await page.click('#library [aria-label="Menu"]');
  assert.doesNotMatch(await page.innerText('.list'), /iPhone|iOS/);
  await offer('dismissed');
  await page.click('text="Install Pagefold"');
  assert.equal(await page.evaluate(() => window.asked), 3);
});

test('on Android the light can be changed beside the edge that belongs to back', async (t) => {
  const page = await visit(mockGitHub({}), t, { userAgent: ANDROID, viewport: { width: 412, height: 839 } });
  await page.click('text="Continue in the browser instead"');
  await page.click('text="Read the guides without GitHub"');
  await open(page);
  await page.mouse.move(66, 300);
  await page.mouse.down();
  await page.mouse.move(66, 425, { steps: 6 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => document.querySelector('#warm').style.background), 'rgb(153, 153, 153)');
});

// Sizes in points, with what the clock, the camera and the home bar take away: top, right, bottom, left.
const PHONES = {
  'iPhone SE in Safari': [375, 553, [0, 0, 0, 0]],
  'iPhone 16': [393, 852, [59, 0, 34, 0]],
  'iPhone 17 Pro': [402, 874, [62, 0, 34, 0]],
  'iPhone 17 Pro Max': [440, 956, [62, 0, 34, 0]],
  'iPhone 17 Pro sideways': [874, 402, [0, 62, 21, 62]],
  'small Android': [360, 640, [0, 0, 0, 0], ANDROID],
  'Galaxy S': [360, 780, [0, 0, 24, 0], ANDROID],
  Pixel: [412, 915, [0, 0, 24, 0], ANDROID],
  'Pixel sideways': [915, 412, [0, 0, 24, 0], ANDROID],
  'open Android foldable': [841, 701, [0, 0, 24, 0], ANDROID],
};
for (const [name, [width, height, edges, userAgent = SAFARI]] of Object.entries(PHONES)) {
  test(`everything fits on: ${name}`, async (t) => {
    const page = await visit(mockGitHub({}), t, { userAgent, viewport: { width, height }, standalone: userAgent === SAFARI ? true : undefined });
    // Chromium can report real edges. WebKit gets them as styles.
    const [top, right, bottom, left] = edges;
    if (browser.browserType().name() === 'chromium') await (await page.context().newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets: { top, right, bottom, left } });
    else await page.addStyleTag({ content: `:root { --top: ${top}px !important; --right: ${right}px !important; --bottom: ${bottom}px !important; --left: ${left}px !important; }` });
    await page.evaluate(() => dispatchEvent(new Event('resize')));
    const fits = async (where, scope) => {
      await page.waitForTimeout(150);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name.replaceAll(' ', '-')}-${where}.png` });
      assert.deepEqual(await page.evaluate(([selector, [top, right, , left]]) => {
        const problems = [];
        if (document.documentElement.scrollWidth > innerWidth) problems.push('the page is too wide');
        for (const e of document.querySelectorAll(`${selector} :is(button, h1, h2, input, output, .heading)`)) {
          const box = e.getBoundingClientRect();
          if (!box.width || !box.height || e.closest('.spoken-only, .flow') || e.matches('.ribbon, .scrim')) continue;
          const label = e.ariaLabel ?? e.textContent.slice(0, 30);
          if (box.left < left - 1 || box.right > innerWidth - right + 1) problems.push(`${label}: ${Math.round(box.left)} to ${Math.round(box.right)} of ${innerWidth}`);
          const top0 = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          let scrolls = e.parentElement;
          while (scrolls && !/auto|scroll/.test(getComputedStyle(scrolls).overflowY)) scrolls = scrolls.parentElement;
          if (!scrolls && (box.top < top - 1 || box.bottom > innerHeight + 1)) problems.push(`${label}: ${Math.round(box.top)} down to ${Math.round(box.bottom)} of ${innerHeight}`);
          if (!scrolls && e.matches('button') && !e.contains(top0)) problems.push(`${label} is covered`);
        }
        return problems;
      }, [scope, edges]), [], where);
    };
    if (userAgent === ANDROID) { await fits('install', '#setup'); await page.click('text="Continue in the browser instead"'); }
    await page.waitForSelector('text="Connect my library"');
    await fits('welcome', '#setup');
    await page.click('text="Read the guides without GitHub"');
    await page.waitForFunction(() => document.querySelectorAll('.shelf .card img').length === 3);
    await fits('library', '#library');
    await page.click('role=tab[name="Stats"]');
    await fits('stats', '#library');
    await page.click('role=tab[name="Books"]');
    await page.click('#library [aria-label="Menu"]');
    await fits('settings', '#layer');
    await page.click('[aria-label="Back to the library"]');
    await page.click('.card');
    await page.waitForSelector('text="Start reading"');
    await fits('guide', '#layer');
    await page.click('text="Start reading"');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(500);
    await fits('page', '#reader');
    const text = await page.evaluate(() => { const r = document.querySelector('.clip').getBoundingClientRect(); return [r.top, innerWidth - r.right, innerHeight - r.bottom, r.left]; });
    assert.ok(text.every((gap, i) => gap >= edges[i]), `text keeps clear of the edges: ${text}`);

    // One swipe is one page, wherever it starts.
    const number = async () => Number((await status(page)).match(/\d+/)[0]);
    const before = await number();
    const step = (await status(page)).includes('–') ? 2 : 1;
    await page.mouse.move(width - 20, height / 2);
    await page.mouse.down();
    await page.mouse.move(width - 160, height / 2, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    assert.equal(await number(), before + step);

    await page.mouse.click(width / 2, 20);
    for (const tab of ['Page', 'Text', 'Display']) { await page.click(`.panel.down .tabs button:text-is("${tab}")`); await fits(`menu-${tab}`, '#layer'); }
    await page.mouse.click(width / 2, height / 2);
  });
}

// ---- nothing gets lost -----------------------------------------------------------------------

const ANNOTATIONS = `metadata/annotations/${SHA}/iphone.json`;
const saved = (github, path = ANNOTATIONS) => JSON.parse(github.text(path)).annotations;
const forward = async (page, times) => { for (let i = 0; i < times; i++) { await page.mouse.click(340, 300); await page.waitForTimeout(150); } };
const until = async (check, what) => { for (let i = 0; i < 60; i++) { if (await check()) return; await new Promise((resolve) => { setTimeout(resolve, 100); }); } assert.fail(what); };
const kindleAt = (timestamp, more = {}) => Buffer.from(JSON.stringify({
  schema: 1, source: 'KOReader', contentSHA: SHA, timestamp, progress: 0.5, xpointer: '/body/DocFragment[4]/body/p[3]/text().0', ...more,
}));
const backup = (...annotations) => `return { ["doc_path"] = "/mnt/us/documents/${NAME}", ["percent_finished"] = 0.5,
  ["last_xpointer"] = "/body/DocFragment[4]/body/p[3]/text().0", ["annotations"] = { ${annotations.join()} } }`;
const words = (n, word = 'words') => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ');

test('two phones that have the same book open keep each other\'s notes', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const [first, second] = [await phone(github, t), await phone(github, t)];
  for (const page of [first, second]) { await open(page); await forward(page, 3); await highlight(page, 'Highlight'); }
  await leave(first);
  await until(() => github.text(ANNOTATIONS), 'the first phone did not save');
  // A third one saves in the moment between reading the file and writing it.
  github.before = (request) => {
    if (request.method() !== 'PUT' || !request.url().includes('annotations')) return;
    github.before = null;
    const data = JSON.parse(github.text(ANNOTATIONS));
    data.annotations.push({ id: 'third', page: '/body/DocFragment[2]/body/p/text().0', fraction: 0.1, updated: 5 });
    github.files.set(ANNOTATIONS, Buffer.from(JSON.stringify(data)));
  };
  await leave(second);
  await until(() => saved(github).length === 3, `only ${saved(github).length} of 3 are left`);
  assert.ok(saved(github).some((a) => a.id === 'third'));
});

test('notes and place are saved after iOS dropped the connection to the storage', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  await open(page);
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    const lost = new WeakSet();
    let first = true;
    IDBDatabase.prototype.transaction = function begin(...args) {
      if (first) { lost.add(this); first = false; }
      if (lost.has(this)) throw new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError');
      return transaction.apply(this, args);
    };
  });
  await forward(page, 3);
  await highlight(page, 'Highlight');
  await leave(page);
  await until(() => github.text(ANNOTATIONS) && github.writes.some((w) => w.startsWith('metadata/progress/')), 'nothing was saved');
});

test('an edit wins over the older version, also when the clock of the other phone was ahead', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  const result = await page.evaluate(async (sha) => {
    const { Sync } = await import('./js/sync.js');
    const sync = new Sync();
    await sync.load();
    await sync.update(sha, (b) => { b.rel = 'Sample.epub'; b.annotations = [{ id: 'a', text: 'x', note: 'old', updated: Date.now() + 3_600_000 }]; b.notesDirty = true; });
    await sync.push(sha);
    await sync.saveAnnotation(sha, { id: 'a', text: 'x', note: 'new' });
    await sync.push(sha);
    // One more, saved while the last one is on its way.
    const write = sync.github.write.bind(sync.github);
    sync.github.write = async (...args) => { sync.github.write = write; await sync.saveAnnotation(sha, { id: 'b', text: 'y' }); return write(...args); };
    await sync.saveAnnotation(sha, { id: 'a', text: 'x', note: 'newer' });
    await sync.push(sha);
    const { notesDirty } = await sync.book(sha);
    return { notesDirty };
  }, SHA);
  assert.equal(saved(github).find((a) => a.id === 'a').note, 'newer');
  assert.ok(saved(github).some((a) => a.id === 'b') || result.notesDirty, 'the last one is neither sent nor waiting');
});

test('a backup the e-reader sends late does not take the phone back to an old place', async (t) => {
  const github = mockGitHub({
    [`epubs/${NAME}`]: sample, [`metadata/progress/${SHA}/${KINDLE}.json`]: kindleAt(now() - 9000), 'metadata/x.metadata.lua': backup(),
  });
  github.kindleTime = new Date(Date.now() - 9_000_000).toISOString();
  const page = await phone(github, t);
  await open(page);
  await forward(page, 2);
  const share = async () => (await status(page)).split(' ').at(-1); // page numbers are only counted a moment later
  const place = await share();
  await leave(page);
  github.kindleTime = new Date(Date.now() + 5000).toISOString();
  github.files.set('metadata/x.metadata.lua', Buffer.from(`${github.text('metadata/x.metadata.lua')}\n`));
  await page.click('[aria-label="Sync now"]');
  await page.waitForTimeout(1000);
  await open(page);
  assert.equal(await share(), place);
});

test('a book opened before the first sync is done still finds the newest place', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  github.files.set(`metadata/progress/${SHA}/${KINDLE}.json`, kindleAt(now()));
  github.before = (request) => (request.url().includes('/git/trees/') ? new Promise((resolve) => { setTimeout(resolve, 1500); }) : null);
  await page.reload();
  await open(page);
  await page.waitForSelector('#toast:has-text("Resumed at 50%")');
});

test('one book or note that fails does not hold back the others', async (t) => {
  const bad = makeEpub({ 'a.xhtml': '<body><p>Bad</p></body>' });
  const github = mockGitHub({ 'epubs/Z.epub': bad, [`epubs/${NAME}`]: sample, [`metadata/annotations/${blobSha(bad)}/iphone.json`]: '{ broken' });
  github.handler = ((handler) => (route) => (route.request().url().endsWith(`/git/blobs/${blobSha(bad)}`)
    ? route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, body: '{}' }) : handler(route)))(github.handler);
  const page = await visit(github, t);
  await connect(page);
  await page.waitForSelector('#library header.problem');
  await page.waitForFunction(() => [...document.querySelectorAll('.card')].filter((c) => !c.textContent.includes('Tap to download')).length === 1);
});

test('a note is kept when someone taps beside it, and one on a highlight from the e-reader can be opened again', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  await open(page);
  await forward(page, 3);
  await highlight(page, 'Add note');
  await page.fill('textarea', 'Half a thought');
  await page.mouse.click(5, 610);
  await page.waitForTimeout(300);
  await leave(page);
  await until(() => github.text(ANNOTATIONS), 'the note is lost');
  const [note] = saved(github);
  assert.equal(note.note, 'Half a thought');

  // The same words, marked on the e-reader too.
  github.files.set('metadata/x.metadata.lua', Buffer.from(backup(`{ ["pos0"] = "${note.pos0}", ["pos1"] = "${note.pos1}", ["page"] = "${note.pos0}", ["text"] = ${JSON.stringify(note.text)}, ["drawer"] = "lighten" }`)));
  await page.click('[aria-label="Sync now"]');
  await page.waitForTimeout(800);
  await open(page);
  await page.waitForFunction(() => document.querySelector('.marks .highlight i'));
  const box = await page.evaluate(() => { const r = document.querySelector('.marks .noted i').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 10 }; });
  await page.mouse.click(box.x, box.y);
  assert.ok(await page.isVisible('text="Half a thought"'));
});

test('a second finger does not end a highlight', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  await forward(page, 3);
  let touched = false;
  await highlight(page, null, async () => {
    if (touched) return;
    touched = true;
    await page.evaluate(() => document.querySelector('.surface').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 77, isPrimary: false, clientX: 30, clientY: 500, bubbles: true })));
  });
  assert.ok(await page.isVisible('.box >> text="Highlight"'));
});

// ---- books that are unusual --------------------------------------------------------------------

test('names and styles in a book do not reach the app', async (t) => {
  const book = makeEpub({ 'a.xhtml': `<body><style>button, #library { display: none !important; }</style><div id="toast" class="status">Strength 12</div><p class="ribbon" id="warm">${words(80)}</p></body>` });
  const page = await phone(mockGitHub({ 'epubs/B.epub': book }), t);
  await page.click('.card');
  await page.click('text="Start reading"');
  await page.waitForFunction(() => document.querySelector('#reader > .status').dataset.place);
  assert.equal(await page.textContent('.flow .status'), 'Strength 12');
  await page.mouse.click(190, 20);
  assert.ok(await page.isVisible('[aria-label="Back to library"]'));
});

test('words with soft hyphens can be marked whole, found and matched', async (t) => {
  const book = makeEpub({ 'a.xhtml': `<body><p>Donau\u00addampf\u00adschiff f\u00e4hrt. It\u2019s late. ${words(60)}</p></body>` }, { language: 'de' });
  const page = await phone(mockGitHub({ 'epubs/B.epub': book }), t);
  await open(page);
  const box = await page.evaluate(() => { const r = document.querySelector('.flow p').getClientRects()[0]; return { x: r.left, y: r.top }; });
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await page.mouse.up();
  assert.equal(await page.textContent('.quote'), 'Donaudampfschiff');
  await page.click('.box >> text="Highlight"');
  await page.waitForFunction(() => document.querySelectorAll('.marks .highlight i').length);
  for (const query of ['dampfschiff', "it's late"]) {
    await page.mouse.click(190, 20);
    await page.click('.tabs >> text="Search"');
    await page.fill('input[type=search]', query);
    await page.press('input[type=search]', 'Enter');
    await page.click('.list button');
    await page.waitForFunction(() => document.querySelectorAll('.marks .found i').length);
  }
});

test('a chapter that is missing from the file does not end the book', async (t) => {
  const book = makeEpub({ 'a.xhtml': '<body><p>First</p></body>', 'b.xhtml': null, 'c.xhtml': '<body><p>Third</p></body>' });
  const page = await phone(mockGitHub({ 'epubs/B.epub': book }), t);
  await open(page);
  await forward(page, 1);
  await page.waitForFunction(() => /missing/.test(document.querySelector('.flow').textContent));
  await forward(page, 1);
  await page.waitForFunction(() => document.querySelector('.flow').textContent.includes('Third'));
});

test('the book tapped last is the one that opens', async (t) => {
  const [a, b] = ['Apple', 'Bread'].map((w) => makeEpub({ 'a.xhtml': `<body><p>${w}</p></body>` }, { title: w }));
  const github = mockGitHub({ 'epubs/A.epub': a, 'archive/Slow.epub': b });
  const page = await phone(github, t);
  github.before = (request) => (request.url().endsWith(blobSha(b)) ? new Promise((resolve) => { setTimeout(resolve, 1500); }) : null);
  await page.click('text="Archive"');
  await page.click('.card');
  await page.click('text="Books"');
  await open(page);
  await page.waitForTimeout(1800);
  assert.equal(await page.textContent('.flow'), 'Apple');
});

test('a saved percentage opens its own page, and the slider for it is wide enough to use', async (t) => {
  const page = await phone(mockGitHub({ [`epubs/${NAME}`]: sample }), t);
  await open(page);
  await page.mouse.click(190, 20);
  await page.click('.tabs >> text="Go to"');
  assert.ok((await page.locator('.skim input').boundingBox()).width > 300);
  const wrong = await page.evaluate(async (sha) => {
    const { Epub } = await import('./js/epub.js');
    const { Reader, DEFAULTS } = await import('./js/reader.js');
    const { files } = await import('./js/store.js');
    const reader = new Reader(document.querySelector('.surface'), DEFAULTS);
    await reader.open(await Epub.open(await files.get(sha)));
    const out = [];
    await reader.goToFraction(0);
    for (let last = false; !last;) {
      const [section, number, place] = [reader.section, reader.page, reader.location()];
      last = place.atEnd;
      await reader.goToFraction(place.progress);
      if (reader.section !== section || reader.page !== number) out.push(`${section}/${number} opened ${reader.section}/${reader.page}`);
      await reader.jump(section, () => number);
      if (!last) await reader.next();
    }
    return out;
  }, SHA);
  assert.deepEqual(wrong, []);
});

test('two quick taps on the bookmark leave none behind', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  await open(page);
  await page.evaluate(() => { const ribbon = document.querySelector('#reader > .ribbon'); ribbon.click(); ribbon.click(); });
  await page.waitForTimeout(300);
  await leave(page);
  await until(() => github.text(ANNOTATIONS), 'nothing was saved');
  assert.deepEqual(saved(github).filter((a) => !a.deleted), []);
});

test('folding the phone while a chapter loads does no harm', async (t) => {
  const dot = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const book = makeEpub(Object.fromEntries([1, 2, 3].map((n) => [`${n}.xhtml`, `<body><p>Part ${n}. ${words(400)}</p><p><img src="${dot}"/></p></body>`])));
  const page = await phone(mockGitHub({ 'epubs/B.epub': book }), t);
  await open(page);
  await page.evaluate(() => { const { decode } = HTMLImageElement.prototype; HTMLImageElement.prototype.decode = async function slow() { await new Promise((r) => { setTimeout(r, 700); }); return decode.call(this); }; });
  while (!await page.evaluate(() => document.querySelector('.flow').textContent.startsWith('Part 2'))) await forward(page, 1);
  await page.setViewportSize(INNER);
  await page.waitForFunction(() => document.querySelector('.flow').style.visibility === '' && document.querySelector('.surface.two'));
  assert.equal(await firstWords(page).then((w) => w.slice(0, 7)), 'Part 2.');
  assert.match(await status(page), /–/);
  await page.mouse.click(800, 300);
  await page.waitForTimeout(300);
  await page.mouse.click(400, 20);
  assert.ok(await page.isVisible('[aria-label="Back to library"]'));
});

const chapter = (text) => ({ 'a.xhtml': `<body><h1>One</h1><p>${text}</p></body>` });
const file = (name, buffer) => ({ name, mimeType: 'application/epub+zip', buffer });
async function addBook(page, ...chosen) {
  await page.click('[aria-label="Menu"]:visible, [aria-label="Settings"]:visible');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('text="Add a book"')]);
  await chooser.setFiles(chosen);
}

/** Waits for the files themselves: the library can still say "Synced" from before while a new book is being sent. */
const sent = (github, ...names) => until(() => names.every((name) => github.files.has(`epubs/${name}`)), `Not sent: ${names.join()}`);

test('adds books from the phone, never over another one', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample, 'archive/Old.epub': makeEpub(chapter('old'), { title: 'Old one' }) });
  const page = await phone(github, t);
  const novel = makeEpub(chapter('new '.repeat(300)), { title: 'A Novel' });
  await addBook(page, file('A: Novel?.epub', novel));
  await page.waitForSelector('#toast:has-text("A Novel added")');
  await page.waitForFunction(() => document.querySelectorAll('.shelf .card').length === 2);
  await sent(github, 'A Novel.epub');
  await synced(page);
  assert.ok(github.files.get('epubs/A Novel.epub').equals(novel), 'byte for byte, under a name every device can store');

  // Another book with the name of one that is there, in any folder and case, gets its own.
  await addBook(page, file('sample.epub', makeEpub(chapter('x'), { title: 'Other' })), file('OLD.epub', makeEpub(chapter('y'), { title: 'Newer' })));
  await page.waitForSelector('#toast:has-text("2 books added")');
  await sent(github, 'sample (2).epub', 'OLD (2).epub');
  await synced(page);
  assert.ok(github.files.get(`epubs/${NAME}`).equals(sample));

  const writes = github.writes.length;
  await addBook(page, file('Copy.epub', sample));
  await page.waitForSelector('#toast:has-text("is already in your library")');
  await addBook(page, file('Broken.epub', Buffer.from('no book')));
  await page.waitForSelector('.box:has-text("not an EPUB that Pagefold can read")');
  await page.click('.box >> text="OK"');
  await synced(page);
  assert.equal(github.writes.length, writes);
});

test('a book added offline can be read, and goes to GitHub later', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  github.offline = true;
  await addBook(page, file('Trip.epub', makeEpub(chapter('far '.repeat(300)), { title: 'Trip' })));
  await page.click('#toast >> text="Read"');
  await page.waitForFunction(() => document.querySelector('.flow').textContent.includes('far'));
  await page.reload();
  await page.waitForSelector('.card:has-text("Trip")');
  assert.ok(!github.files.has('epubs/Trip.epub'));
  // Meanwhile another book took the name.
  github.files.set('epubs/Trip.epub', makeEpub(chapter('z'), { title: 'Another trip' }));
  github.offline = false;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.waitForFunction(() => document.querySelectorAll('.shelf .card').length === 3);
  await sent(github, 'Trip (2).epub');
  await synced(page);
});

test('takes a book from the share menu of Android', async (t) => {
  if (browser.browserType().name() !== 'chromium') return; // only Android has it
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t, 'allow');
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const book = makeEpub(chapter('gift '.repeat(50)), { title: 'Gift' });
  const landed = await page.evaluate(async (bytes) => {
    const form = new FormData();
    form.append('books', new File([new Uint8Array(bytes)], 'Gift & more.epub', { type: 'application/epub+zip' }));
    return (await fetch('./share', { method: 'POST', body: form, redirect: 'manual' })).type;
  }, [...book]);
  assert.equal(landed, 'opaqueredirect', 'the page opens by itself afterwards');
  await page.goto(`${base}?shared`);
  await page.waitForSelector('#toast:has-text("Gift added")');
  assert.equal(new URL(page.url()).search, '');
  await sent(github, 'Gift & more.epub');
  await synced(page);
  assert.ok(github.files.get('epubs/Gift & more.epub').equals(book));
  await page.reload();
  await synced(page);
  assert.equal(await page.locator('.shelf .card').count(), 2, 'only once');
});
