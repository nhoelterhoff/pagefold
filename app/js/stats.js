// Reading days, from KOReader's statistics.sqlite3 and from the days this app saved a position.
// The plugin counts the same way in reading_streak.lua, so that both show the same numbers.
const MINUTE = 60; // seconds of reading that make a day count on the e-reader

/** The calendar day in this time zone, as "2026-01-31". */
export function dayOf(time = Date.now()) {
  const d = new Date(time);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

export function shiftDay(day, by) {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + by, 12)); // noon, so a change of the clocks cannot skip a day
}

/** The rows of one table in a SQLite file, with the first four columns of each. */
function sqliteRows(b, name) {
  const num = (at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[at + i]; return v; };
  const varint = (at) => {
    let v = 0;
    for (let i = 0; i < 8; i++) { v = v * 128 + (b[at + i] & 127); if (b[at + i] < 128) return [v, at + i + 1]; }
    return [v * 256 + b[at + 8], at + 9];
  };
  const size = num(16, 2) === 1 ? 65536 : num(16, 2);
  const row = (at) => {
    let [length, p] = varint(at);
    const end = at + length;
    let body = end;
    const out = [];
    while (p < end && out.length < 4) {
      let type;
      [type, p] = varint(p);
      const width = type < 12 ? [0, 1, 2, 3, 4, 6, 8, 8, 0, 0, 0, 0][type] : (type - (type % 2 ? 13 : 12)) >> 1;
      out.push(type === 9 ? 1 : type >= 12 ? String.fromCharCode(...b.subarray(body, body + Math.min(width, 40))) : num(body, width));
      body += width;
    }
    return out;
  };
  const table = (root) => {
    const rows = [];
    const todo = [root];
    const seen = new Set();
    while (todo.length) {
      const page = todo.pop();
      const base = (page - 1) * size;
      const head = base + (page === 1 ? 100 : 0);
      const leaf = b[head] === 13;
      if (seen.has(page) || (!leaf && b[head] !== 5)) throw new Error('Unreadable statistics file');
      seen.add(page);
      if (!leaf) todo.push(num(head + 8, 4));
      for (let i = 0; i < num(head + 3, 2); i++) {
        const cell = base + num(head + (leaf ? 8 : 12) + i * 2, 2);
        if (leaf) rows.push(row(varint(varint(cell)[1])[1])); else todo.push(num(cell, 4));
      }
    }
    return rows;
  };
  const found = table(1).find((r) => r[0] === 'table' && r[1] === name);
  return found ? table(found[3]) : [];
}

/** Days with at least a minute of reading on the e-reader. Takes the bytes of statistics.sqlite3. */
export function kindleDays(bytes) {
  const seconds = new Map();
  for (const [, , start, duration] of sqliteRows(bytes, 'page_stat_data')) {
    const day = dayOf(start * 1000);
    seconds.set(day, (seconds.get(day) ?? 0) + duration);
  }
  return [...seconds].filter(([, s]) => s >= MINUTE).map(([day]) => day).sort();
}

/** What the screen shows. A streak lasts until a whole day passes without reading, so today is never missing yet. */
export function summarize(days, today = dayOf()) {
  const read = new Set(days);
  const until = (day) => { let n = 0; for (let d = day; read.has(d); d = shiftDay(d, -1)) n++; return n; };
  const ends = [...read].filter((d) => !read.has(shiftDay(d, 1)));
  return {
    today: read.has(today),
    streak: until(read.has(today) ? today : shiftDay(today, -1)),
    longest: Math.max(0, ...ends.map(until)),
    month: [...read].filter((d) => d.startsWith(today.slice(0, 7))).length,
    week: Array.from({ length: 7 }, (_, i) => shiftDay(today, i - 6)).map((day) => ({ day, read: read.has(day) })),
  };
}
