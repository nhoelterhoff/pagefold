// Opens an EPUB: metadata, spine, table of contents, and sections ready to display.
import { Zip } from './zip.js';

const parse = (source, type) => new DOMParser().parseFromString(source, type);
const byName = (root, name) => [...root.getElementsByTagName('*')].filter((e) => e.localName === name);
const MIME = { css: 'text/css', svg: 'image/svg+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', webp: 'image/webp', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2' };
const REMOVED = 'script, iframe, object, embed, form, base, meta[http-equiv], link, audio, video, foreignObject';
const URL_ATTRIBUTES = ['src', 'href', 'poster', 'data', 'srcset', 'action', 'formaction', 'background'];

/** Without soft hyphens, which only say where a word may break. */
export const plain = (text) => text.replace(/\u00ad/g, '');

/** Resolves a relative link inside the ZIP. External links give null. */
export function resolveHref(base, href) {
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) return null;
  const [path, fragment = ''] = href.split('#');
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  if (!path) return { path: base, fragment: decode(fragment) };
  const parts = path.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const part of decode(path).split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return { path: parts.join('/'), fragment: decode(fragment) };
}

export class Epub {
  static async open(buffer) {
    const book = new Epub();
    book.zip = new Zip(buffer);
    book.urls = new Map();
    book.css = new Map();
    const container = parse(await book.zip.text('META-INF/container.xml'), 'application/xml');
    const opf = byName(container, 'rootfile')[0]?.getAttribute('full-path');
    if (!opf) throw new Error('This EPUB has no content list');
    const doc = parse(await book.zip.text(opf), 'application/xml');
    const meta = (name) => byName(doc, name).map((e) => e.textContent.trim()).filter(Boolean);
    book.title = meta('title')[0] ?? '';
    book.author = meta('creator').join('\n');
    book.language = meta('language')[0] ?? '';
    book.description = meta('description')[0] ?? '';

    const manifest = new Map();
    for (const item of byName(doc, 'item')) {
      const target = resolveHref(opf, item.getAttribute('href') ?? '');
      if (target) manifest.set(item.getAttribute('id'), {
        path: target.path, type: item.getAttribute('media-type') ?? '', properties: item.getAttribute('properties') ?? '',
      });
    }
    const spine = byName(doc, 'spine')[0];
    // Same rule as crengine, so section numbers match DocFragment numbers.
    book.sections = byName(spine ?? doc, 'itemref').map((r) => manifest.get(r.getAttribute('idref'))).filter(Boolean);
    if (!book.sections.length) throw new Error('This EPUB has no readable sections');
    book.sectionOf = new Map(book.sections.map((s, i) => [s.path, i]).reverse());

    const items = [...manifest.values()];
    const coverId = byName(doc, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
    book.cover = (items.find((i) => /\bcover-image\b/.test(i.properties)) ?? manifest.get(coverId))?.path ?? null;
    const nav = items.find((i) => /\bnav\b/.test(i.properties));
    const ncx = manifest.get(spine?.getAttribute('toc')) ?? items.find((i) => i.type === 'application/x-dtbncx+xml');
    book.toc = (nav && await book.readNav(nav.path).catch(() => [])) || [];
    if (!book.toc.length && ncx) book.toc = await book.readNcx(ncx.path).catch(() => []);
    return book;
  }

  async parseMarkup(path) {
    const source = await this.zip.text(path);
    const doc = parse(source, 'application/xhtml+xml');
    return doc.getElementsByTagName('parsererror').length ? parse(source, 'text/html') : doc;
  }

  tocEntry(base, label, href, depth) {
    const target = href && resolveHref(base, href);
    const section = target ? this.sectionOf.get(target.path) : undefined;
    return section === undefined ? null
      : { label: label.replace(/\s+/g, ' ').trim(), section, fragment: target.fragment, depth };
  }

  async readNav(path) {
    const doc = await this.parseMarkup(path);
    const navs = byName(doc, 'nav');
    const nav = navs.find((n) => /\btoc\b/.test(n.getAttribute('epub:type') ?? '')) ?? navs[0];
    if (!nav) return [];
    return byName(nav, 'a').map((a) => {
      let depth = -1;
      for (let p = a.parentElement; p && p !== nav; p = p.parentElement) if (p.localName === 'ol') depth++;
      return this.tocEntry(path, a.textContent, a.getAttribute('href'), Math.max(0, depth));
    }).filter(Boolean);
  }

  async readNcx(path) {
    const doc = parse(await this.zip.text(path), 'application/xml');
    return byName(doc, 'navPoint').map((point) => {
      let depth = 0;
      for (let p = point.parentElement; p; p = p.parentElement) if (p.localName === 'navPoint') depth++;
      return this.tocEntry(path, byName(point, 'text')[0]?.textContent ?? '',
        byName(point, 'content')[0]?.getAttribute('src'), depth);
    }).filter(Boolean);
  }

  /** A blob: address for a file in the EPUB, or null. */
  url(path) {
    if (!this.urls.has(path)) {
      this.urls.set(path, !this.zip.has(path) ? Promise.resolve(null) : this.zip.bytes(path)
        .then((bytes) => URL.createObjectURL(new Blob([bytes], { type: MIME[path.split('.').pop().toLowerCase()] ?? '' })))
        .catch(() => null));
    }
    return this.urls.get(path);
  }

  /** Inlines @import, points url() at blobs, and limits every rule to the page. */
  async styles(source, base, depth = 0) {
    let css = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(charset|namespace)[^;]*;/gi, '');
    let globals = '';
    const swap = async (pattern, make) => {
      const found = [...css.matchAll(pattern)];
      const made = await Promise.all(found.map(make));
      let i = 0;
      css = css.replace(pattern, () => made[i++]);
    };
    await swap(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gi, async (m) => {
      const target = resolveHref(base, m[1]);
      if (!target || depth > 4 || !this.zip.has(target.path)) return '';
      const inner = await this.styles(await this.zip.text(target.path), target.path, depth + 1);
      globals += inner.globals;
      return inner.rules;
    });
    await swap(/url\(\s*(["']?)(.*?)\1\s*\)/gi, async (m) => {
      if (/^(data|blob):/i.test(m[2])) return m[0];
      const target = resolveHref(base, m[2]);
      const url = target && await this.url(target.path);
      return url ? `url("${url}")` : 'none';
    });
    css = css.replace(/@font-face\s*\{[^}]*\}/gi, (rule) => { globals += rule; return ''; })
      .replace(/@page[^{]*\{[^}]*\}/gi, '')
      .replace(/:root\b/g, 'html')
      // Pulled up or out, things would cover each other: the reader's line height is not the one the book was made for.
      .replace(/(\bmargin(?:-[a-z-]+)?\s*:)([^;}]*)/gi, (_, name, value) => name + (/\(/.test(value) ? value : value.replace(/(^|\s)-\d*\.?\d+[a-z%]*/gi, (_all, space) => `${space}0`)));
    return { rules: css, globals };
  }

  async stylesheet(path) {
    if (!this.css.has(path)) {
      this.css.set(path, !this.zip.has(path) ? { rules: '', globals: '' } : await this.styles(await this.zip.text(path), path));
    }
    return this.css.get(path);
  }

  /** One spine item as an inert <html> element plus its CSS. */
  async section(index) {
    const { path, type } = this.sections[index];
    if (!this.zip.has(path)) throw new Error('This part is missing from the EPUB file.');
    let doc;
    if (/^image\/(?!svg)/.test(type)) {
      doc = parse('<html><body><img/></body></html>', 'text/html');
      doc.querySelector('img').setAttribute('src', path.split('/').pop());
    } else {
      doc = await this.parseMarkup(path);
      if (doc.documentElement.localName === 'svg') {
        const page = parse('<html><body></body></html>', 'text/html');
        page.body.append(page.importNode(doc.documentElement, true));
        doc = page;
      }
    }
    const sheets = [];
    for (const el of doc.querySelectorAll('link, style')) {
      if (el.localName === 'style') sheets.push(await this.styles(el.textContent, path));
      else if (/\bstylesheet\b/i.test(el.getAttribute('rel') ?? '')) {
        const target = resolveHref(path, el.getAttribute('href') ?? '');
        if (target) sheets.push(await this.stylesheet(target.path));
      }
    }
    // Those inside the text would apply to the whole app. Only the copy above is limited to the page.
    for (const el of doc.querySelectorAll('style')) el.textContent = '';
    await this.sanitize(doc, path);
    for (const head of byName(doc.documentElement, 'head')) head.remove();
    return {
      html: doc.documentElement,
      globals: sheets.map((s) => s.globals).join('\n'),
      rules: sheets.map((s) => s.rules).join('\n'),
    };
  }

  /** Empties active content but keeps its elements, so positions still count correctly. */
  async sanitize(doc, base) {
    for (const el of doc.querySelectorAll(REMOVED)) {
      if (el.localName === 'link' || el.localName === 'base' || el.localName === 'meta') { el.remove(); continue; }
      if (el.localName === 'form') continue;
      const empty = doc.createElementNS('http://www.w3.org/1999/xhtml', el.localName === 'script' ? 'script' : 'span');
      if (el.localName === 'script') empty.setAttribute('type', 'text/plain');
      el.replaceWith(empty);
    }
    const work = [];
    for (const el of doc.documentElement.querySelectorAll('*')) {
      for (const { name, value } of [...el.attributes]) {
        const plain = name.toLowerCase().replace(/^xlink:/, '');
        if (plain.startsWith('on') || plain === 'autofocus' || plain === 'contenteditable') { el.removeAttribute(name); continue; }
        if (plain === 'style') {
          work.push(this.styles(value, base).then((s) => el.setAttribute('style', s.rules)));
          continue;
        }
        if (!URL_ATTRIBUTES.includes(plain)) continue;
        el.removeAttribute(name);
        if (el.localName === 'a') { if (plain === 'href') el.dataset ? (el.dataset.href = value) : el.setAttribute('data-href', value); continue; }
        if (plain !== 'src' && plain !== 'href') continue;
        if (/^#/.test(value)) { el.setAttribute(name, value); continue; }
        if (/^data:image\//i.test(value)) { el.setAttribute(plain, value); continue; }
        const target = resolveHref(base, value);
        if (target) work.push(this.url(target.path).then((url) => { if (url) el.setAttribute(plain, url); }));
      }
    }
    await Promise.all(work);
  }

  async plainText(index) {
    const { path, type } = this.sections[index];
    if (/^image\//.test(type)) return '';
    const doc = await this.parseMarkup(path).catch(() => null);
    const body = doc && (doc.body ?? byName(doc, 'body')[0]);
    body?.querySelectorAll('script, style').forEach((e) => e.remove());
    return plain(body?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  close() {
    for (const url of this.urls.values()) url.then((u) => u && URL.revokeObjectURL(u));
    this.urls.clear();
    this.css.clear();
  }
}
