// Reads and writes just enough of SQLite's file format (https://sqlite.org/fileformat.html) for
// KOReader's statistics, so that no library is needed.
const PAGE = 4096;
const encoder = new TextEncoder();

// ---- reading -------------------------------------------------------------------------------

/** The rows of one table, with the first four columns of each. */
export function readRows(b, name) {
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

// ---- writing -------------------------------------------------------------------------------

const big = (n, bytes) => Array.from({ length: bytes }, (_, i) => Math.floor(n / 256 ** (bytes - 1 - i)) % 256);

function varint(n) {
  const out = [n % 128];
  for (let rest = Math.floor(n / 128); rest; rest = Math.floor(rest / 128)) out.unshift((rest % 128) + 128);
  return out;
}

/** One row as SQLite stores it. Takes null, text, and whole numbers from 0. */
function record(values) {
  const types = [];
  const body = [];
  for (const value of values) {
    if (value === null) types.push(0);
    else if (typeof value === 'string') {
      const bytes = encoder.encode(value);
      types.push(...varint(13 + bytes.length * 2));
      for (const byte of bytes) body.push(byte);
    } else if (value < 2) types.push(8 + value);
    else {
      const [type, bytes] = [[1, 1], [2, 2], [3, 3], [4, 4], [5, 6]].find(([, n]) => value < 2 ** (n * 8 - 1));
      types.push(type);
      body.push(...big(value, bytes));
    }
  }
  return [types.length + 1, ...types, ...body]; // the head stays below 128 bytes with these tables
}

/** Lays cells out on one page. `last` is the child after them, on pages that have children. */
function page(kind, cells, last, offset = 0) {
  const bytes = new Uint8Array(PAGE);
  let end = PAGE;
  const starts = cells.map((cell) => { end -= cell.length; bytes.set(cell, end); return end; });
  bytes.set([kind, 0, 0, ...big(cells.length, 2), ...big(end, 2), 0, ...(last ? big(last, 4) : []), ...starts.flatMap((s) => big(s, 2))], offset);
  return bytes;
}

/** Splits cells into groups that fit on a page. In an index, the entry between two pages moves up to their parent. */
function split(cells, room, lift) {
  const groups = [[]];
  const between = [];
  let used = 0;
  for (const cell of cells) {
    if (used + cell.length + 2 > room) {
      groups.push([]);
      used = 0;
      if (lift) between.push(groups.at(-2).pop()); // the last one, so that no page stays empty
    }
    groups.at(-1).push(cell);
    used += cell.length + 2;
  }
  return { groups, between };
}

/**
 * A database from tables `{ name, sql, rows, key }` and others `{ type, name, of, sql, columns }`. `key` says that the
 * first column is the row's number, counted from 1. An index names its columns by number.
 */
export function writeDatabase(items, version) {
  const pages = [null];
  const add = (bytes) => pages.push(bytes);
  const table = (rows, key) => {
    let level = split(rows.map((row, i) => {
      const body = record(key ? [null, ...row.slice(1)] : row);
      return Object.assign([...varint(body.length), ...varint(i + 1), ...body], { number: i + 1 });
    }), PAGE - 8).groups.map((cells) => ({ page: add(page(13, cells)), number: cells.at(-1)?.number }));
    while (level.length > 1) {
      // Every page but the last child of its parent gets an entry, and 13 bytes is the most that takes.
      const size = Math.floor((PAGE - 12) / 15);
      const parents = [];
      for (let i = 0; i < level.length; i += size) parents.push(level.slice(i, i + size));
      if (parents.length > 1 && parents.at(-1).length === 1) parents.at(-1).unshift(parents.at(-2).pop());
      level = parents.map((children) => ({
        page: add(page(5, children.slice(0, -1).map((c) => [...big(c.page, 4), ...varint(c.number)]), children.at(-1).page)), number: children.at(-1).number,
      }));
    }
    return level[0].page;
  };
  const index = (rows, columns) => {
    const entries = rows.map((row, i) => [...columns.map((c) => row[c]), i + 1]).sort((a, b) => {
      const at = a.findIndex((value, i) => value !== b[i]);
      return typeof a[at] === 'number' ? a[at] - b[at] : compare(a[at], b[at]);
    }).map((values) => { const body = record(values); return [...varint(body.length), ...body]; });
    let { groups, between } = split(entries, PAGE - 8, true);
    let children = groups.map((cells) => add(page(10, cells)));
    while (children.length > 1) {
      const cells = between.map((entry, i) => Object.assign([...big(children[i], 4), ...entry], { entry }));
      const parts = split(cells, PAGE - 12, true);
      let next = 0;
      const last = children;
      children = parts.groups.map((group) => { next += group.length + 1; return add(page(2, group, last[next - 1])); });
      between = parts.between.map((cell) => cell.entry);
    }
    return children[0];
  };
  const rows = new Map(items.filter((i) => i.rows).map((i) => [i.name, i.rows]));
  const schema = items.map(({ type = 'table', name, of = name, sql = null, key, columns }) => (
    [type, name, of, type === 'view' ? 0 : type === 'index' ? index(rows.get(of), columns) : table(rows.get(name), key), sql]));
  const cells = schema.map((row, i) => { const body = record(row); return [...varint(body.length), i + 1, ...body]; });
  pages[0] = page(13, cells, 0, 100);
  pages[0].set([...encoder.encode('SQLite format 3\0'), ...big(PAGE, 2), 1, 1, 0, 64, 32, 32, ...big(1, 4), ...big(pages.length, 4), ...big(0, 8),
    ...big(1, 4), ...big(4, 4), ...big(0, 8), ...big(1, 4), ...big(version, 4)]);
  pages[0].set([...big(1, 4), ...big(3045000, 4)], 92);
  const out = new Uint8Array(pages.length * PAGE);
  pages.forEach((bytes, i) => out.set(bytes, i * PAGE));
  return out;
}

/** SQLite's own order of texts: byte by byte. */
function compare(a, b) {
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  for (let i = 0; i < x.length && i < y.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}
