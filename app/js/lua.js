// Reads the table literal in a KOReader sidecar. Nothing is ever executed.
const ESCAPES = { n: 10, r: 13, t: 9, a: 7, b: 8, f: 12, v: 11 };

export function parseLua(source) {
  let i = 0;
  let depth = 0;
  const fail = (what) => { throw new Error(`Lua: ${what} at ${i}`); };

  function space() {
    for (;;) {
      while (/\s/.test(source[i] ?? '')) i++;
      if (!source.startsWith('--', i)) return;
      if (source.startsWith('--[[', i)) {
        const end = source.indexOf(']]', i);
        i = end < 0 ? source.length : end + 2;
      } else {
        const end = source.indexOf('\n', i);
        i = end < 0 ? source.length : end;
      }
    }
  }

  function string() {
    const quote = source[i++];
    const encoder = new TextEncoder();
    const parts = [];
    let from = i;
    const flush = () => { if (i > from) parts.push(encoder.encode(source.slice(from, i))); };
    while (source[i] !== quote) {
      if (i >= source.length) fail('unfinished string');
      if (source[i] !== '\\') { i++; continue; }
      flush();
      i++;
      const digits = /^\d{1,3}/.exec(source.slice(i, i + 3));
      if (digits) { // \ddd is a byte, not a character
        parts.push([Number(digits[0])]);
        i += digits[0].length;
      } else {
        const c = source[i];
        parts.push(c in ESCAPES ? [ESCAPES[c]] : encoder.encode(c));
        i++;
      }
      from = i;
    }
    flush();
    i++;
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    return new TextDecoder().decode(bytes);
  }

  function value() {
    space();
    const c = source[i];
    if (c === '{') return table();
    if (c === '"' || c === "'") return string();
    const word = /^(?:-?(?:0x[\da-f]+|\d+\.?\d*(?:e[-+]?\d+)?|\.\d+)|[A-Za-z_]\w*)/i.exec(source.slice(i, i + 64));
    if (!word) fail('unexpected character');
    i += word[0].length;
    if (word[0] === 'true') return true;
    if (word[0] === 'false') return false;
    if (word[0] === 'nil') return undefined;
    const number = Number(word[0]);
    if (Number.isNaN(number)) fail('unexpected name');
    return number;
  }

  function table() {
    if (++depth > 100) fail('nesting too deep');
    const out = Object.create(null);
    let next = 1;
    i++;
    for (;;) {
      space();
      if (source[i] === '}') break;
      let key;
      const name = /^([A-Za-z_]\w*)\s*=(?!=)/.exec(source.slice(i, i + 200));
      if (source[i] === '[') {
        i++;
        key = value();
        space();
        if (source[i++] !== ']') fail('expected ]');
        space();
        if (source[i++] !== '=') fail('expected =');
      } else if (name) {
        key = name[1];
        i += name[0].length;
      } else {
        key = next++;
      }
      const item = value();
      if (item !== undefined) out[key] = item;
      space();
      if (source[i] === ',' || source[i] === ';') i++;
      else if (source[i] !== '}') fail('expected , or }');
    }
    i++;
    depth--;
    return out;
  }

  space();
  if (/^return\b/.test(source.slice(i, i + 7))) i += 6;
  const result = value();
  space();
  if (i < source.length) fail('unexpected content after the table');
  return result;
}

/** The numbered entries of a Lua table, in order. */
export function luaList(table) {
  if (!table || typeof table !== 'object') return [];
  return Object.keys(table).filter((k) => /^\d+$/.test(k)).sort((a, b) => a - b).map((k) => table[k]);
}
