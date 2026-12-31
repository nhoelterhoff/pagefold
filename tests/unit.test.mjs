import assert from 'node:assert/strict';
import { build } from '../guides/build.mjs';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gitBlobSha } from '../app/js/hash.js';
import { luaList, parseLua } from '../app/js/lua.js';
import { notesPath, renderNotes, renderSidecarNotes } from '../app/js/notes.js';
import { dayOf, kindleDays, shiftDay, summarize } from '../app/js/stats.js';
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
  assert.deepEqual(kindleDays(bytes), Array.from({ length: 400 }, (_, i) => at(i)).filter((d) => d !== at(200)));
  assert.throws(() => kindleDays(bytes.slice(0, 4096)));
});

test('counts reading days in a row', () => {
  const days = ['2026-02-26', '2026-02-27', '2026-02-28', '2026-03-01', '2026-03-03', '2026-03-04', '2026-03-04'];
  const on = (today) => { const { streak, longest, month } = summarize(days, today); return [streak, longest, month]; };
  assert.deepEqual(on('2026-03-04'), [2, 4, 3]);
  assert.deepEqual(on('2026-03-05'), [2, 4, 3], 'today is not over');
  assert.deepEqual(on('2026-03-06'), [0, 4, 3]);
  assert.deepEqual(summarize(days, '2026-03-05').week.map((d) => d.read), [true, true, true, false, true, true, false]);
  assert.deepEqual(summarize([], '2026-03-05'), { today: false, streak: 0, longest: 0, month: 0, week: Array.from({ length: 7 }, (_, i) => ({ day: shiftDay('2026-03-05', i - 6), read: false })) });
  assert.equal(shiftDay('2027-01-01', -1), '2026-12-31');
});

test('the newest release in the changelog is the version of the app', () => {
  assert.deepEqual([...sections('# Changes\n\n## Unreleased\n\n## 1.2.0\n\n- One\n- Two\n\n## 1.1.0\n\n- Old\n')],
    [['Unreleased', ''], ['1.2.0', '- One\n- Two'], ['1.1.0', '- Old']]);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  const [newest] = [...changelog().keys()].filter((heading) => heading !== 'Unreleased');
  if (newest) assert.equal(newest, VERSION);
});
