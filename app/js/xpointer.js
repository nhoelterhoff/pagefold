// KOReader positions ("/body/DocFragment[4]/body/p[10]/text().57") <-> browser DOM positions.
//
// crengine, KOReader's EPUB engine, numbers text nodes and characters after its own
// whitespace clean-up. The rules here follow crengine's lvxml.cpp and lvtinydom.cpp:
//   - offsets count Unicode code points, and a run of whitespace counts as one;
//   - whitespace at the start of a block, or next to a block inside mixed content,
//     has no text node;
//   - a text node of 8192 characters or more is split.
const SPLIT = 8192;
const INLINE = new Set(('a abbr acronym b bdi bdo big br cite code data del dfn em font i image img ins kbd label '
  + 'map mark math object q rp rt ruby s samp script small span strike strong style sub sup svg time tt u var wbr '
  + 'audio video canvas input button select textarea option').split(' '));

const isSpace = (c) => c === ' ' || c === '\n' || c === '\t' || c === '\r';
const isBlank = (s) => /^[ \t\r\n]*$/.test(s);
const nameOf = (el) => el.localName.toLowerCase();
const isPre = (el) => Boolean(el.closest('pre, textarea'));

function isBlock(el) {
  if (el.isConnected) {
    const display = getComputedStyle(el).display;
    if (display) return !/^(inline|none|contents|ruby)/.test(display);
  }
  return !INLINE.has(nameOf(el));
}

function chunks(data) {
  if (data.length < SPLIT / 5) return [[0, data.length]];
  // crengine counts characters as written in the file, where & and < are entities.
  const written = (c) => ({ '&': 5, '<': 4 }[c] ?? (c >= '\udc00' && c <= '\udfff' ? 0 : 1));
  const out = [];
  let from = 0;
  let size = 0;
  for (let i = 0; i < data.length; i++) {
    size += written(data[i]);
    if (size < SPLIT) continue;
    let end = i + 1;
    while (end > from && !/[ \r\n]/.test(data[end - 1])) end--;
    if (end === from) end = i + 1;
    out.push([from, end]);
    from = end;
    i = end - 1;
    size = 0;
  }
  if (from < data.length) out.push([from, data.length]);
  return out;
}

/** The text nodes crengine has below one element: [{ node, start, end }] */
export function textRuns(parent) {
  const pre = isPre(parent);
  const kids = [...parent.childNodes].filter((n) => n.nodeType === 1 || ((n.nodeType === 3 || n.nodeType === 4) && n.data));
  const keep = new Set();
  if (pre) {
    kids.forEach((n) => keep.add(n));
  } else {
    const parentIsBlock = isBlock(parent);
    let seen = false;
    for (const n of kids) {
      if (n.nodeType !== 1 && isBlank(n.data) && parentIsBlock && !seen) continue;
      seen = true;
      keep.add(n);
    }
    if (parentIsBlock && kids.some((n) => n.nodeType === 1 && isBlock(n))) {
      let run = [];
      const close = () => {
        const solid = (n) => n.nodeType === 1 || !isBlank(n.data);
        const first = run.findIndex(solid);
        const last = run.findLastIndex(solid);
        run.forEach((n, i) => { if (first < 0 || i < first || i > last) keep.delete(n); });
        run = [];
      };
      for (const n of kids) {
        if (n.nodeType === 1 && isBlock(n)) close();
        else run.push(n);
      }
      close();
    }
  }
  return kids.filter((n) => n.nodeType !== 1 && keep.has(n))
    .flatMap((node) => chunks(node.data).map(([start, end]) => ({ node, start, end })));
}

// Walks a run and reports each crengine character as (offset in the node, crengine offset).
function walk({ node, start, end }, visit) {
  const data = node.data;
  const pre = isPre(node.parentElement);
  let count = 0;
  let column = 0;
  let at = start;
  if (pre && start === 0 && data[0] === '\n' && !node.previousSibling && nameOf(node.parentElement) === 'pre') {
    at = 1;
    column = 1;
  }
  while (at < end) {
    if (visit(at, count) === false) return count;
    const c = data[at];
    if (!pre && isSpace(c)) {
      while (at < end && isSpace(data[at])) at++;
      count++;
    } else if (pre && c === '\t') {
      const width = 8 - (column & 7);
      count += width;
      column += width;
      at++;
    } else {
      at += data.codePointAt(at) > 0xffff ? 2 : 1;
      count++;
      column = c === '\n' ? 1 : column + 1; // crengine counts the line break as a column
    }
  }
  visit(end, count);
  return count;
}

export function toEngineOffset(run, domOffset) {
  let result = 0;
  walk(run, (at, count) => {
    if (at > domOffset) return false;
    result = count;
    return true;
  });
  return result;
}

export function toDomOffset(run, engineOffset) {
  let result = run.start;
  walk(run, (at, count) => {
    if (count > engineOffset) return false;
    result = at;
    return true;
  });
  return result;
}

export const engineLength = (run) => walk(run, () => true);

function elementPath(el, body) {
  let path = '';
  for (let p = el; p !== body; p = p.parentElement) {
    const same = [...p.parentElement.children].filter((c) => nameOf(c) === nameOf(p));
    path = `/${nameOf(p)}${same.length > 1 ? `[${same.indexOf(p) + 1}]` : ''}${path}`;
  }
  return path;
}

/** A position in a displayed section, or null when crengine has no such text. */
export function toXPointer(body, section, sections, node, offset = 0) {
  const root = `/body/DocFragment${sections > 1 ? `[${section + 1}]` : ''}/body`;
  if (node.nodeType === 1) return `${root}${elementPath(node, body)}.0`;
  const parent = node.parentElement;
  const runs = textRuns(parent);
  const mine = runs.filter((r) => r.node === node);
  const run = mine.find((r) => offset >= r.start && offset < r.end) ?? mine.at(-1);
  if (!run) return null;
  const index = runs.length > 1 ? `[${runs.indexOf(run) + 1}]` : '';
  return `${root}${elementPath(parent, body)}/text()${index}.${toEngineOffset(run, offset)}`;
}

/** Splits an XPointer into a 0-based section and the path inside its body. */
export function parseXPointer(xpointer) {
  const match = /^\/body(?:\[1\])?\/DocFragment(?:\[(\d+)\])?(?:\/body(?:\[1\])?(\/.*|\.\d+)?)?$/.exec(xpointer ?? '');
  return match && { section: Number(match[1] ?? 1) - 1, path: match[2] ?? '' };
}

/** Finds { node, offset } for the path part of an XPointer, or null. */
export function resolvePath(body, path) {
  let el = body;
  let run = null;
  const point = /\.(\d+)$/.exec(path);
  for (const step of (point ? path.slice(0, point.index) : path).split('/').filter(Boolean)) {
    const match = /^([^[\]]+?)(?:\[(\d+)\])?$/.exec(step);
    if (!match || run) return null;
    const index = Number(match[2] ?? 1) - 1;
    if (match[1] === 'text()') {
      run = textRuns(el)[index];
      if (!run) return null;
    } else {
      el = [...el.children].filter((c) => nameOf(c) === match[1].toLowerCase())[index];
      if (!el) return null;
    }
  }
  const offset = Number(point?.[1] ?? 0);
  if (!run) return { node: el, offset: 0 };
  if (offset > engineLength(run)) return null;
  return { node: run.node, offset: toDomOffset(run, offset) };
}
