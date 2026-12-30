import assert from 'node:assert/strict';
import { build } from '../guides/build.mjs';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gitBlobSha } from '../app/js/hash.js';
import { luaList, parseLua } from '../app/js/lua.js';
import { notesPath, renderNotes, renderSidecarNotes } from '../app/js/notes.js';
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

test('the newest release in the changelog is the version of the app', () => {
  assert.deepEqual([...sections('# Changes\n\n## Unreleased\n\n## 1.2.0\n\n- One\n- Two\n\n## 1.1.0\n\n- Old\n')],
    [['Unreleased', ''], ['1.2.0', '- One\n- Two'], ['1.1.0', '- Old']]);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  const [newest] = [...changelog().keys()].filter((heading) => heading !== 'Unreleased');
  if (newest) assert.equal(newest, VERSION);
});
