// Reading time and reading days, in the format of KOReader's statistics.
// The plugin counts the same way in reading_streak.lua, so that both show the same numbers.
import { md5 } from './hash.js';
import { readRows, writeDatabase } from './sqlite.js';

const MINUTE = 60; // seconds of reading that make a day count

/** The calendar day in this time zone, as "2026-01-31". */
export function dayOf(time = Date.now()) {
  const d = new Date(time);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

export function shiftDay(day, by) {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + by, 12)); // noon, so a change of the clocks cannot skip a day
}

// ---- KOReader's statistics.sqlite3 ----------------------------------------------------------

/** Seconds of reading for each day, as [day, seconds]. Takes the bytes of the file. */
export function readSeconds(bytes) {
  return sumDays(readRows(bytes, 'page_stat_data').map(([, , start, duration]) => [start, duration]));
}

export function sumDays(views) {
  const seconds = new Map();
  for (const [start, duration] of views) {
    const day = dayOf(start * 1000);
    seconds.set(day, (seconds.get(day) ?? 0) + duration);
  }
  return [...seconds];
}

/** Like KOReader: less than five seconds is leafing, and nobody needs more than two minutes for a page. */
export function timed(from, to) {
  const seconds = Math.floor((to - from) / 1000);
  return seconds < 5 ? 0 : Math.min(seconds, 120);
}

/** KOReader's checksum of a book: the MD5 of twelve samples. With title and author it says which book this is. */
export function bookChecksum(data) {
  const bytes = new Uint8Array(data);
  const samples = [];
  for (let i = -1; i <= 10; i++) {
    const at = i < 0 ? 0 : 1024 * 4 ** i;
    if (at >= bytes.length) break;
    samples.push(...bytes.subarray(at, at + 1024));
  }
  return md5(samples);
}

const short = (text) => {
  let out = text || 'N/A'; // as KOReader writes it
  while (new TextEncoder().encode(out).length > 300) out = [...out].slice(0, -10).join('');
  return out;
};

/**
 * A file like KOReader's, with the same tables. Views are [book, page, start, duration, pages], where `book` is the
 * place in `books`: { title, author, md5, language, pages, notes, highlights }.
 */
export function writeStatistics({ books, views }) {
  const ids = new Map(); // the same book under two names is one here
  const place = books.map((b) => {
    const key = [short(b.title), short(b.author), b.md5];
    const id = ids.get(key.join('\n'))?.id ?? ids.size + 1;
    ids.set(key.join('\n'), { id, key, ...b });
    return id;
  });
  const once = new Map(views.map(([book, ...rest]) => [place[book], ...rest]).map((v) => [v.slice(0, 3).join(), v]));
  const rows = [...once.values()];
  const book = [...ids.values()].map(({ id, key: [title, author, md5], language, pages = 0, notes = 0, highlights = 0 }) => {
    const mine = rows.filter((r) => r[0] === id);
    return [id, title, author, notes, Math.max(0, ...mine.map((r) => r[2] + r[3])), highlights, pages, 'N/A', short(language), md5,
      mine.reduce((sum, r) => sum + r[3], 0), new Set(mine.map((r) => r[1])).size];
  });
  return writeDatabase([
    { name: 'book', key: true, rows: book, sql: 'CREATE TABLE book (id integer PRIMARY KEY autoincrement, title text, authors text, notes integer, last_open integer, highlights integer, pages integer, series text, language text, md5 text, total_read_time integer, total_read_pages integer)' },
    { name: 'sqlite_sequence', rows: [['book', book.length]], sql: 'CREATE TABLE sqlite_sequence(name,seq)' },
    { type: 'index', name: 'book_title_authors_md5', of: 'book', columns: [1, 2, 9], sql: 'CREATE UNIQUE INDEX book_title_authors_md5 ON book(title, authors, md5)' },
    { name: 'page_stat_data', rows, sql: 'CREATE TABLE page_stat_data (id_book integer, page integer NOT NULL DEFAULT 0, start_time integer NOT NULL DEFAULT 0, duration integer NOT NULL DEFAULT 0, total_pages integer NOT NULL DEFAULT 0, UNIQUE (id_book, page, start_time), FOREIGN KEY(id_book) REFERENCES book(id))' },
    { type: 'index', name: 'sqlite_autoindex_page_stat_data_1', of: 'page_stat_data', columns: [0, 1, 2] },
    { type: 'index', name: 'page_stat_data_start_time', of: 'page_stat_data', columns: [2], sql: 'CREATE INDEX page_stat_data_start_time ON page_stat_data(start_time)' },
    { name: 'numbers', key: true, rows: Array.from({ length: 1000 }, (_, i) => [i + 1]), sql: 'CREATE TABLE numbers (number INTEGER PRIMARY KEY)' },
    { type: 'view', name: 'page_stat', sql: `CREATE VIEW page_stat AS SELECT id_book, first_page + idx - 1 AS page, start_time, duration / (last_page - first_page + 1) AS duration FROM (SELECT id_book, page, total_pages, pages, start_time, duration, ((page - 1) * pages) / total_pages + 1 AS first_page, max(((page - 1) * pages) / total_pages + 1, (page * pages) / total_pages) AS last_page, idx FROM page_stat_data JOIN book ON book.id = id_book JOIN (SELECT number as idx FROM numbers) AS N ON idx <= (last_page - first_page + 1))` },
  ], 20221111);
}

// ---- days in a row -------------------------------------------------------------------------

/** The days that count: at least a minute, on all devices together. `sources` are lists like those of readSeconds. */
export function addUp(sources) {
  const seconds = new Map();
  for (const [day, s] of sources.flat()) seconds.set(day, (seconds.get(day) ?? 0) + s);
  return seconds;
}

/** What the screen shows, from the seconds of each day and from days that are known without them. A streak lasts until a whole day passes without reading, so today is never missing yet. */
export function summarize({ days = [], seconds = new Map() }, today = dayOf()) {
  const read = new Set([...days, ...[...seconds].filter(([, s]) => s >= MINUTE).map(([day]) => day)]);
  const until = (day) => { let n = 0; for (let d = day; read.has(d); d = shiftDay(d, -1)) n++; return n; };
  const ends = [...read].filter((d) => !read.has(shiftDay(d, 1)));
  const week = Array.from({ length: 7 }, (_, i) => shiftDay(today, i - 6));
  return {
    today: read.has(today),
    streak: until(read.has(today) ? today : shiftDay(today, -1)),
    longest: Math.max(0, ...ends.map(until)),
    month: [...read].filter((d) => d.startsWith(today.slice(0, 7))).length,
    week: week.map((day) => ({ day, read: read.has(day) })),
    minutes: Math.round(week.reduce((sum, day) => sum + (seconds.get(day) ?? 0), 0) / 60),
  };
}
