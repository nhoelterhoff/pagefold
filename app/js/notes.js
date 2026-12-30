// The notes/<book>.md format of githubsync.koplugin (notes_export.lua), byte for byte.
import { luaList } from './lua.js';

const trim = (s) => s.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '');

function text(value) {
  if (typeof value === 'number') value = String(value);
  if (typeof value !== 'string') return null;
  // Every kind of line break counts, so that a quote stays quoted on each line and cannot pass as a note.
  return trim(value.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n').replace(/[ \t]+\n/g, '\n')) || null;
}

const line = (value) => text(value)?.replace(/[ \t\n\v\f\r]+/g, ' ') ?? null;
const number = (value) => (value == null || value === '' || Number.isNaN(Number(value)) ? null : Number(value));

/** Annotations in the shape KOReader stores them -> Markdown, or null when there is nothing to export. */
export function renderNotes({ title, author, filename, annotations }) {
  const entries = annotations.map((item, index) => ({
    index,
    quote: item.drawer || item.pos0 ? text(item.text) : null,
    note: text(item.note),
    chapter: line(item.chapter),
    page: number(item.pageno) ?? number(item.page),
    datetime: line(item.datetime),
  })).filter((e) => e.quote || e.note);
  if (!entries.length) return null;
  entries.sort((a, b) => (a.page ?? Infinity) - (b.page ?? Infinity) || a.index - b.index);

  const lines = [`# ${line(title) ?? filename.replace(/\.[^.]+$/, '')}`, ''];
  const by = text(author);
  if (by) lines.push(`- **Author:** ${by.replace(/[ \t\n\v\f\r]*\n[ \t\n\v\f\r]*/g, ', ')}`);
  lines.push(`- **File:** ${filename}`);
  for (const e of entries) {
    const heading = [e.chapter, e.page == null ? null : `Page ${Math.trunc(e.page)}`, e.datetime].filter(Boolean);
    lines.push('', `## ${heading.join(' · ') || 'Highlight'}`);
    if (e.quote) lines.push('', ...e.quote.split('\n').map((l) => (l ? `> ${l}` : '>')));
    if (e.note) lines.push('', `**Note:** ${e.note}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderSidecarNotes(meta, filename) {
  return renderNotes({
    title: line(meta.doc_props?.title) ?? line(meta.stats?.title),
    author: text(meta.doc_props?.authors) ?? text(meta.stats?.authors),
    filename,
    annotations: luaList(meta.annotations),
  });
}

function component(name) {
  return name.replace(/[\x01-\x1f\x7f<>:"\\|%?*]/g, ' ').replace(/[ \t\n\v\f\r]+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '') || 'book';
}

/**
 * Where this app writes a book's notes. The Kindle owns notes/<book>.md and replaces it
 * from its own highlights, so the phone gets a file of its own next to it.
 */
export function notesPath(rel, folder = 'notes') {
  const parts = rel.replace(/\.[^./]+$/, '').split('/').map(component);
  return `${folder}/${parts.join('/')}.iphone.md`;
}

/** KOReader's local "YYYY-MM-DD HH:MM:SS". */
export function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} `
    + `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}
