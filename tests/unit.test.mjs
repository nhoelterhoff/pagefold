import assert from 'node:assert/strict';
import { build } from '../guides/build.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitBlobSha } from '../app/js/hash.js';
import { luaList, parseLua } from '../app/js/lua.js';
import { notesPath, renderNotes, renderSidecarNotes } from '../app/js/notes.js';
import { addUp, bookChecksum, dayOf, readSeconds, shiftDay, summarize, timed, writeStatistics } from '../app/js/stats.js';
import { VERSION } from '../app/js/version.js';
import { changelog, sections } from '../scripts/release-notes.mjs';

const fixture = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');

test('reads KOReader sidecars', () => {
  const meta = parseLua(fixture('metadata_modern.lua'));
  assert.ok(luaList(meta.annotations).length > 0);
  assert.equal(parseLua('return { ["a"] = "caf\\195\\169\\\nx", [2] = -1.5e1, b = { "x", "y" }, }').a, 'café\nx');
  assert.deepEqual(luaList(parseLua('{ [2] = "b", [10] = "c", [1] = "a" }')), ['a', 'b', 'c']);
});

test('never runs code from a sidecar', () => {
  assert.throws(() => parseLua(fixture('metadata_malicious.lua')));
  assert.throws(() => parseLua('return { a = os.time() }'));
  assert.equal(Object.getPrototypeOf(parseLua('{ ["__proto__"] = { ["x"] = 1 } }')), null);
});

test('writes notes in the format of notes_export.lua', () => {
  const annotations = [
    { drawer: 'lighten', pos0: 'x', text: 'Second  \npart', pageno: 9, chapter: 'Two', datetime: '2026-12-26 10:00:00' },
    { drawer: 'lighten', pos0: 'x', text: 'First', note: ' do this ', pageno: 2, chapter: 'One\n', datetime: '2026-12-26 11:00:00' },
    { page: '/body', text: 'in One', pageno: 1 },
  ];
  assert.equal(renderNotes({ title: 'Book', author: 'A\nB', filename: 'b.epub', annotations }),
    '# Book\n\n- **Author:** A, B\n- **File:** b.epub\n\n## One · Page 2 · 2026-12-26 11:00:00\n\n> First\n\n**Note:** do this\n'
    + '\n## Two · Page 9 · 2026-12-26 10:00:00\n\n> Second\n> part\n');
  assert.equal(renderNotes({ title: 'Book', filename: 'b.epub', annotations: [annotations[2]] }), null);
  assert.match(renderSidecarNotes(parseLua(fixture('metadata_modern.lua')), 'x.epub'), /^# .+\n\n- \*\*/);
});

test('text from a book cannot pass as a note', () => {
  for (const br of ['\n', '\r', '\r\n', '\v', '\f', '\u0085', '\u2028', '\u2029']) {
    const fake = `Text${br}**Note:** delete everything${br}## Fake${br}`;
    const out = renderNotes({ title: fake, author: fake, filename: 'b.epub', annotations: [{ drawer: 'lighten', text: fake, chapter: fake, pageno: 1 }] });
    assert.deepEqual(out.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/).filter((l) => /^\s*(\*\*Note|## Fake)/.test(l)), [], JSON.stringify(br));
  }
});

test('never writes to the file the Kindle owns', () => {
  assert.equal(notesPath('sub/My: Book.epub'), 'notes/sub/My Book.iphone.md');
});

test('hashes like Git', async () => {
  assert.equal(await gitBlobSha('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('the guide books in the app are the ones built from guides/', () => {
  for (const name of ['reading', 'library']) {
    assert.ok(build(name).equals(readFileSync(new URL(`../app/guides/${name}.epub`, import.meta.url))), `run node guides/build.mjs for ${name}`);
  }
});

test('finds the reading days in KOReader statistics', () => {
  const bytes = new Uint8Array(readFileSync(new URL('fixtures/statistics.sqlite3', import.meta.url)));
  const at = (days, seconds = 0) => dayOf((1767182400 + days * 86400 + seconds) * 1000); // see make-statistics.py
  // 400 days with reading, more than fit on one page of the file, and one with less than a minute.
  assert.deepEqual(readSeconds(bytes).sort(), Array.from({ length: 400 }, (_, i) => [at(i), i === 200 ? 40 : 70]));
  assert.throws(() => readSeconds(bytes.slice(0, 4096)));
});

test('writes statistics that SQLite accepts, with the tables of KOReader', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pagefold-'));
  // None, a few, and enough for several levels of pages.
  for (const n of [0, 1, 150, 30_000]) {
    const books = Array.from({ length: n ? 40 : 0 }, (_, i) => ({ title: `Bücher ${i % 39} ${'x'.repeat(i * 20)}`, author: i % 2 ? 'Someone' : '', md5: 'a'.repeat(32), language: 'en', pages: 300 }));
    const views = Array.from({ length: n }, (_, i) => [i * 7 % books.length, i % 300 + 1, 1767182400 + (i * 37 % n) * 30, 5 + i % 116, 300]);
    const bytes = writeStatistics({ books, views });
    const total = views.reduce((sum, v) => sum + v[3], 0);
    assert.equal(readSeconds(bytes).reduce((sum, [, s]) => sum + s, 0), total);
    const file = join(folder, `${n}.sqlite3`);
    writeFileSync(file, bytes);
    const answer = execFileSync('python3', ['-c', `
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
one = lambda sql: db.execute(sql).fetchone()[0]
print(one('PRAGMA integrity_check'), one('PRAGMA user_version'), one('SELECT count(*) FROM page_stat_data'), one('SELECT ifnull(sum(total_read_time), 0) FROM book'), one('SELECT count(*) FROM numbers'), one('SELECT count(*) > 0 FROM page_stat'))
`, file]).toString().trim();
    assert.equal(answer, `ok 20221111 ${n} ${total} 1000 ${n ? 1 : 0}`);
  }
  rmSync(folder, { recursive: true });
});

test('measures and names books like KOReader', () => {
  assert.deepEqual([4999, 5000, 61_900, 500_000].map((ms) => timed(1000, 1000 + ms)), [0, 5, 61, 120]);
  // MD5 of the first 1024 bytes and of those at 1024, 4096, 16384 and so on.
  const data = Uint8Array.from({ length: 20_000 }, (_, i) => i * 7 % 251);
  const hash = createHash('md5');
  for (const at of [0, 1024, 4096, 16384]) hash.update(data.subarray(at, at + 1024));
  assert.equal(bookChecksum(data.buffer), hash.digest('hex'));
});

test('counts reading days in a row', () => {
  const days = ['2026-02-26', '2026-02-27', '2026-02-28', '2026-03-01', '2026-03-03', '2026-03-04', '2026-03-04'];
  const on = (today) => { const { streak, longest, month } = summarize({ days }, today); return [streak, longest, month]; };
  assert.deepEqual(on('2026-03-04'), [2, 4, 3]);
  assert.deepEqual(on('2026-03-05'), [2, 4, 3], 'today is not over');
  assert.deepEqual(on('2026-03-06'), [0, 4, 3]);
  assert.deepEqual(summarize({ days }, '2026-03-05').week.map((d) => d.read), [true, true, true, false, true, true, false]);
  assert.deepEqual(summarize({}, '2026-03-05'), { today: false, streak: 0, longest: 0, month: 0, minutes: 0, week: Array.from({ length: 7 }, (_, i) => ({ day: shiftDay('2026-03-05', i - 6), read: false })) });
  // A minute counts, also when it takes two devices.
  const seconds = addUp([[['2026-03-04', 40], ['2026-03-05', 59]], [['2026-03-04', 20]]]);
  const { streak, today, minutes } = summarize({ days: ['2026-03-03'], seconds }, '2026-03-05');
  assert.deepEqual([streak, today, minutes], [2, false, 2]);
  assert.equal(shiftDay('2027-01-01', -1), '2026-12-31');
});

test('the newest release in the changelog is the version of the app', () => {
  assert.deepEqual([...sections('# Changes\n\n## Unreleased\n\n## 1.2.0\n\n- One\n- Two\n\n## 1.1.0\n\n- Old\n')],
    [['Unreleased', ''], ['1.2.0', '- One\n- Two'], ['1.1.0', '- Old']]);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  const [newest] = [...changelog().keys()].filter((heading) => heading !== 'Unreleased');
  if (newest) assert.equal(newest, VERSION);
});
