// Drives the app in a real browser. BROWSER=webkit runs it on Safari's engine.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { after, before, test } from 'node:test';
import playwright from 'playwright';
import { blobSha, mockGitHub } from './mock-github.mjs';

const OUTER = { width: 466, height: 678 };
const INNER = { width: 890, height: 626 };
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

async function phone(github, t, serviceWorkers = 'block') {
  const context = await browser.newContext({ viewport: OUTER, hasTouch: true, serviceWorkers });
  t.after(() => context.close());
  if (serviceWorkers === 'allow') await serveApi(github, t);
  else await context.route('https://api.github.com/**', github.handler);
  const page = await context.newPage();
  page.on('pageerror', (error) => {
    // WebKit reports a request that a reload cut off this way. A request that really fails also fails `synced`.
    if (!/^Fetch API cannot load .* due to access control checks/.test(error.message)) assert.fail(error);
  });
  await page.goto(base);
  await page.fill('#token', 'secret-token');
  await page.fill('#repo', 'me/library');
  await page.click('text=Open my library');
  await synced(page);
  return page;
}

const synced = (page) => page.waitForFunction(() => document.querySelector('#library small')?.textContent.match(/^Last sync: (?!never)/)
  && !document.querySelector('#library').innerText.includes('Tap to download'));
const status = (page) => page.textContent('.status');

async function open(page) {
  await page.click('.card');
  await page.waitForFunction(() => document.querySelector('.status').textContent && document.querySelector('.flow').style.visibility === '', null, { timeout: 10_000 })
    .catch(async () => assert.fail(`The book did not open: ${await page.textContent('#toast')}`));
  await page.waitForTimeout(400);
}

async function leave(page) {
  await page.mouse.click(230, 20);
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

async function highlight(page, action) {
  const box = await page.evaluate(() => {
    const clip = document.querySelector('.clip').getBoundingClientRect();
    const p = [...document.querySelectorAll('.flow p')].find((e) => {
      const r = e.getBoundingClientRect();
      return e.textContent.length > 120 && r.left >= clip.left - 1 && r.right <= clip.right + 1 && r.top > 100 && r.top < 450;
    });
    const r = p.getBoundingClientRect();
    return { x: r.left, y: r.top };
  });
  await page.mouse.move(box.x + 30, box.y + 12);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await page.mouse.move(box.x + 200, box.y + 40, { steps: 4 });
  await page.mouse.up();
  await page.click(`.box >> text="${action}"`);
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

  await page.mouse.click(400, 300);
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
  for (let i = 0; i < 5; i++) { await page.mouse.click(400, 300); await page.waitForTimeout(150); }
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
  for (let i = 0; i < 3; i++) { await page.mouse.click(400, 300); await page.waitForTimeout(150); }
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
  for (let i = 0; i < 3; i++) { await second.mouse.click(400, 300); await second.waitForTimeout(150); }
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
  for (let i = 0; i < 3; i++) { await page.mouse.click(400, 300); await page.waitForTimeout(150); }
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
  await page.mouse.click(400, 300);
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
  await page.waitForFunction(async () => (await caches.keys()).join() === 'pagefold-two');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.sameApp), true, 'reading is not interrupted');
  await page.mouse.click(230, 20);
  await page.click('[aria-label="Back to library"]');
  await page.waitForFunction(() => !window.sameApp && document.querySelector('.card'));
  assert.equal(await cache(), 'pagefold-two');
});

test('archiving moves the book in one commit', async (t) => {
  const github = mockGitHub({ [`epubs/${NAME}`]: sample });
  const page = await phone(github, t);
  await open(page);
  await page.mouse.click(230, 20);
  await page.click('.tabs >> text=Go to');
  await page.locator('input[type=range]').fill('1000');
  await page.waitForTimeout(500);
  await page.mouse.click(230, 200);
  await page.mouse.click(400, 300);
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
