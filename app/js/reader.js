// Lays out one section at a time in CSS columns, KOReader style: whole pages, no scrolling.
import { foldAt } from './screen.js';
import { plain, resolveHref } from './epub.js';
import { parseXPointer, resolvePath, textRuns, toXPointer } from './xpointer.js';

const FONTS = {
  serif: '"Noto Serif", Georgia, serif',
  sans: '"Noto Sans", "Helvetica Neue", sans-serif',
  system: 'ui-serif, "New York", Georgia, serif',
  book: null,
};

export const DEFAULTS = {
  font: 'serif', size: 19, line: 1.45, margin: 24, align: 'auto', hyphens: true, columns: 'auto',
  night: 'auto', warm: 'off', warmth: 2, bright: 100, gray: true, animate: false, footer: true, metric: 'chapter', rate: 1,
};

const CHARACTER = 0.47; // average width of a character, as a share of the text size

const loadedFonts = () => [...document.fonts].filter((f) => f.status === 'loaded').length;
/** For comparing: small letters and plain apostrophes, without changing the length. */
const lower = (s) => s.replace(/\u0130/g, 'i').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c-\u201f]/g, '"');
const wanted = (s) => lower(plain(s).replace(/\s+/g, ' ').trim());
const isBlank = (s) => /^\s*$/.test(s);
const span = (node, from, to) => { const r = document.createRange(); r.setStart(node, from); r.setEnd(node, to); return r; };

/** First visible box of a character, skipping collapsed whitespace. */
function charRect(node, offset) {
  for (let i = offset; i < node.length; i++) {
    const rect = [...span(node, i, i + 1).getClientRects()].find((r) => r.width > 0 && r.height > 0);
    if (rect) return rect;
  }
  const all = span(node, 0, node.length).getClientRects();
  return all[all.length - 1] ?? null;
}

/** Has the picture a white ground, which can take the page's colour? And is it black print on it, which can be inverted at night? */
function groundOf(img) {
  try {
    const size = 48;
    const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, size, size);
    context.drawImage(img, 0, 0, size, size);
    const { data } = context.getImageData(0, 0, size, size);
    const total = size * size;
    let [white, colored, edge] = [0, 0, 0];
    for (let i = 0; i < total; i++) {
      const [r, g, b] = data.subarray(i * 4, i * 4 + 3);
      const [low, high] = [Math.min(r, g, b), Math.max(r, g, b)];
      const [x, y] = [i % size, Math.floor(i / size)];
      if (low > 235) { white++; if (x === 0 || y === 0 || x === size - 1 || y === size - 1) edge++; }
      if (high - low > 30) colored++;
    }
    const paper = edge > (size - 1) * 4 * 0.7;
    return { paper, ink: paper && white > total * 0.5 && colored < total * 0.02 };
  } catch { return {}; }
}

export class Reader extends EventTarget {
  constructor(root, settings) {
    super();
    this.root = root;
    this.settings = settings;
    this.clip = root.querySelector('.clip');
    this.marks = document.createElement('div');
    this.marks.className = 'marks';
    this.marks.setAttribute('aria-hidden', 'true');
    for (const name of ['highlight', 'noted', 'spoken', 'found', 'selection']) this.marks.append(Object.assign(document.createElement('div'), { className: name }));
    this.clip.prepend(this.marks);
    // VoiceOver scrolls to what it reads next. That is a page turn here, or the page would stand between two.
    this.clip.addEventListener('scroll', () => {
      const { scrollLeft } = this.clip;
      this.clip.scrollTo(0, 0);
      if (!this.geometry || this.plate || scrollLeft < 1) return;
      const { page, gap, cols } = this.geometry;
      this.turnTo(this.page + Math.max(1, Math.round(scrollLeft / (cols * (page + gap)))));
    });
    this.marked = {};
    this.flow = root.querySelector('.flow');
    this.sheet = document.head.appendChild(document.createElement('style'));
    this.annotations = [];
    this.history = [];
    this.token = 0;
    this.resizer = new ResizeObserver(() => {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => this.relayout(), 60);
    });
  }

  emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }

  async open(book) {
    this.book = book;
    this.section = -1;
    this.history = [];
    this.texts = await Promise.all(book.sections.map((_, i) => book.plainText(i)));
    // A picture page still takes up room, so it counts for a little.
    this.weights = this.texts.map((t) => Math.max(t.length, 300));
    this.total = this.weights.reduce((a, b) => a + b, 0);
    this.layouts = new Map();
    this.estimates = [];
    this.counts = [];
    this.cache = new Map();
    this.resizer.observe(this.root);
  }

  close() {
    this.token++;
    this.resizer.disconnect();
    clearTimeout(this.fontTimer);
    clearTimeout(this.resizeTimer);
    this.flow.replaceChildren();
    this.sheet.textContent = '';
    this.paintHighlights([]);
    this.book?.close();
    this.book = null;
  }

  weightBefore(section) { return this.weights.slice(0, section).reduce((a, b) => a + b, 0); }

  // ---- layout ------------------------------------------------------------------------------

  /** Page geometry. The gap between two pages is centred on the fold. */
  measure() {
    const width = this.root.clientWidth;
    const height = this.root.clientHeight;
    const css = getComputedStyle(this.root);
    const inset = (side) => parseFloat(css.getPropertyValue(`padding-${side}`)) || 0;
    const { margin, columns } = this.settings;
    const segments = window.viewport?.segments ?? [];
    const upright = segments.length === 2 && Math.abs(segments[0].top - segments[1].top) < 1;
    const two = columns === '2' || (columns === 'auto' && (upright || (width >= 640 && width > height * 1.1)));
    let left = Math.max(margin, inset('left') + 8);
    const strip = inset('right') >= 60; // empty enough to be the margin
    let right = strip ? inset('right') + 6 : Math.max(margin, inset('right') + 8);
    let gap = margin * 2;
    let page;
    const fold = two && (upright ? (segments[0].right + segments[1].left) / 2 : foldAt());
    if (fold) {
      // The gutter lies on the fold, so no line of text starts or ends in the crease.
      gap = Math.max(40, Math.min(gap, 48), upright ? segments[1].left - segments[0].right + 32 : 0);
      page = Math.floor(Math.min(fold - left, width - right - fold) - gap / 2);
      left = Math.round(fold - gap / 2 - page);
    } else if (two) {
      // Equal margins put the gap in the middle.
      if (!strip) left = right = Math.max(left, right);
      gap = Math.max(gap, 48);
    }
    page ??= Math.floor((width - left - right - (two ? gap : 0)) / (two ? 2 : 1));
    // Beyond about 75 characters the eye loses the start of the next line.
    const widest = Math.round(this.settings.size * CHARACTER * 75);
    if (!two && page > widest) { left += Math.floor((page - widest) / 2); page = widest; }
    return {
      cols: two ? 2 : 1, page, gap, left, top: inset('top'),
      height: Math.floor(height - inset('top') - inset('bottom')),
      width: two ? page * 2 + gap : page,
    };
  }

  applyLayout() {
    const g = this.geometry = this.measure();
    const s = this.settings;
    Object.assign(this.clip.style, { left: `${g.left}px`, top: `${g.top}px`, width: `${g.width}px`, height: `${g.height}px` });
    const font = FONTS[s.font];
    this.flow.lang = this.book.language || 'en';
    this.flow.className = `flow bk${s.gray ? ' gray' : ''}${s.align === 'justify' || (s.align === 'auto' && g.page / (s.size * CHARACTER) >= 45) ? ' justify' : ''}${s.hyphens ? ' hyphens' : ''}${font ? ' font' : ''}`;
    const vars = {
      '--page': `${g.page}px`, '--gap': `${g.gap}px`, '--height': `${g.height}px`, '--size': `${s.size}px`, '--line': s.line, '--font': font ?? 'serif',
    };
    for (const [k, v] of Object.entries(vars)) this.flow.style.setProperty(k, v);
    this.flow.style.width = `${g.width}px`;
    this.root.classList.toggle('two', g.cols === 2);
    if (this.plate) this.layoutPlate();
  }

  /** A cover or another page that is only a picture: as large as the screen allows, and centred.
      The geometry stays that of the text, so page counts do not change. */
  layoutPlate() {
    const css = getComputedStyle(this.root);
    const inset = (side) => parseFloat(css.getPropertyValue(`padding-${side}`)) || 0;
    const [left, right] = [inset('left') + 6, inset('right') + (inset('right') >= 60 ? 0 : 6)];
    const width = `${this.root.clientWidth - left - right}px`;
    Object.assign(this.clip.style, { left: `${left}px`, width });
    this.flow.style.width = width;
    this.flow.classList.add('plate');
  }

  /** The picture, if a section has nothing else. */
  findPlate() {
    const pictures = [...this.body.querySelectorAll('img, svg')].filter((e) => !e.parentElement.closest('svg'));
    return pictures.length === 1 && !this.texts[this.section].trim() ? pictures[0] : null;
  }

  /** Lets white grounds blend in, where nothing but the picture is in its block: the backing would hide highlights. */
  blend(images) {
    for (const img of images) {
      if (!img.naturalWidth) continue;
      const { paper, ink } = groundOf(img);
      if (!paper) continue;
      let block = img.parentElement;
      while (block !== this.body && getComputedStyle(block).display === 'inline') block = block.parentElement;
      if (!this.plate) {
        if (block === this.body || !isBlank(block.textContent)) continue;
        block.classList.add('backing');
      }
      img.classList.add('on-paper');
      img.classList.toggle('ink', ink);
    }
  }

  /** Page counts per layout, so folding back shows the same numbers at once. */
  useCounts() {
    const { font, size, line, align, hyphens } = this.settings;
    const key = JSON.stringify([this.geometry, font, size, line, align, hyphens]);
    if (!this.layouts.has(key)) this.layouts.set(key, []);
    this.counts = this.layouts.get(key);
  }

  prepare(index) {
    if (!this.cache.has(index)) {
      // Reading goes on after a part that is missing or damaged.
      this.cache.set(index, this.book.section(index).catch((error) => {
        console.warn(error);
        const html = document.createElement('html');
        const body = html.appendChild(document.createElement('body'));
        body.appendChild(document.createElement('p')).textContent = `This part of the book cannot be shown. ${error.message}`;
        return { html, rules: '', globals: '' };
      }));
      for (const key of this.cache.keys()) if (Math.abs(key - index) > 2) this.cache.delete(key);
    }
    return this.cache.get(index);
  }

  async show(index) {
    if (index === this.section) return this.loading ?? true;
    const loading = this.loading = this.load(index).finally(() => { if (this.loading === loading) this.loading = null; });
    return loading;
  }

  async load(index) {
    const token = ++this.token;
    const { html, rules, globals } = await this.prepare(index);
    if (token !== this.token) return false;
    this.flow.style.visibility = 'hidden';
    this.sheet.textContent = `${globals}\n@scope (.flow.bk) {\n${rules}\n}`;
    const copy = document.importNode(html, true);
    this.flow.replaceChildren(copy);
    this.body = [...copy.children].find((e) => e.localName === 'body') ?? copy;
    this.section = index;
    this.plate = this.findPlate();
    this.applyLayout();
    this.useCounts();
    const images = [...this.flow.querySelectorAll('img')];
    await Promise.race([
      Promise.all([this.fontsIn(), ...images.map((i) => (i.src ? i.decode().catch(() => {}) : null))]),
      new Promise((resolve) => { setTimeout(resolve, 4000); }),
    ]);
    if (token !== this.token) return false;
    this.applyLayout(); // the phone may have been folded meanwhile
    this.useCounts();
    this.stale = false;
    this.blend(images);
    this.layout();
    this.flow.style.visibility = '';
    this.watchFonts([150, 300, 600, 1500, 3000]);
    if (this.recount) { this.recount = false; this.countPages(); }
    if (index + 1 < this.book.sections.length) this.prepare(index + 1).catch(() => {});
    return true;
  }

  /** Fonts are only asked for once text is laid out, and one that arrives can show that another is needed. */
  async fontsIn() {
    for (let i = 0; i < 6; i++) {
      void this.flow.offsetWidth;
      await new Promise((resolve) => { setTimeout(resolve); });
      const coming = [...document.fonts].filter((f) => f.status === 'loading');
      if (!coming.length) return;
      await Promise.allSettled(coming.map((f) => f.loaded));
    }
  }

  /** A font that comes later than the page moves its text, so the page is measured again. Safari sends no event for it. */
  watchFonts([wait, ...rest]) {
    clearTimeout(this.fontTimer);
    this.fontTimer = setTimeout(() => {
      if (!this.book) return;
      if (loadedFonts() !== this.fonts && !this.flow.style.visibility) this.restyle();
      if (rest.length) this.watchFonts(rest);
    }, wait);
  }

  /** Lists what is on the pages, in reading order. */
  layout() {
    this.fonts = loadedFonts();
    this.page = this.page ?? 0;
    this.origin = this.flow.getBoundingClientRect().left;
    this.leaves = [];
    const walker = document.createTreeWalker(this.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let chars = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === 1) {
        if (!/^(img|svg)$/.test(node.localName)) continue;
        const rect = node.getClientRects()[0];
        if (rect?.width) this.leaves.push({ node, chars, first: this.columnOf(rect), last: this.columnOf(rect) });
        continue;
      }
      if (isBlank(node.data) || node.parentElement.closest('svg')) continue;
      const rects = [...span(node, 0, node.length).getClientRects()].filter((r) => r.width > 0);
      if (rects.length) {
        this.leaves.push({ node, chars, first: this.columnOf(rects[0]), last: this.columnOf(rects.at(-1)) });
      }
      chars += node.data.replace(/\s+/g, ' ').length;
    }
    this.chars = Math.max(1, chars);
    const columns = Math.max(1, ...this.leaves.map((l) => l.last + 1));
    this.counts[this.section] = columns;
    this.pages = Math.ceil(columns / this.geometry.cols);
  }

  columnOf(rect) {
    const { page, gap } = this.geometry;
    if (this.plate) return 0;
    return Math.max(0, Math.floor((rect.left - this.flow.getBoundingClientRect().left + gap / 2) / (page + gap)));
  }

  async relayout() {
    if (!this.book || this.section < 0 || !this.root.clientWidth) return;
    if (this.loading) { this.recount = true; return; } // it measures at the end
    const g = this.measure();
    if (JSON.stringify(g) === JSON.stringify(this.geometry) && !this.stale) return;
    this.stale = false;
    const before = this.counts;
    const mine = before[this.section];
    this.applyLayout();
    this.useCounts();
    this.layout();
    if (before !== this.counts) {
      // Until the new layout is counted, scale the old page counts instead of guessing.
      const ratio = this.counts[this.section] / mine;
      this.estimates = before.map((n) => Math.max(1, Math.round(n * ratio)));
    }
    // The anchor is only set by turning a page, so folding back and forth never drifts.
    this.relaying = true;
    try { this.turnTo(this.anchor ? this.pageOf(this.anchor) : 0, true); } finally { this.relaying = false; }
    for (const [name, ranges] of Object.entries(this.marked)) this.mark(name, ranges);
    this.countPages();
  }

  restyle() { this.stale = true; return this.relayout(); }

  turnTo(page, keepAnchor = false) {
    const { page: width, gap, cols } = this.geometry;
    this.page = Math.min(Math.max(0, page), this.pages - 1);
    this.flow.style.transition = this.settings.animate && !keepAnchor ? 'transform .18s ease-out' : 'none';
    this.flow.style.transform = `translate3d(${-this.page * cols * (width + gap)}px,0,0)`;
    Object.assign(this.marks.style, { transition: this.flow.style.transition, transform: this.flow.style.transform });
    if (!keepAnchor) this.anchor = this.firstOn(this.page);
    this.paint();
    this.emit('page', this.location());
  }

  pageOf({ node, offset }) {
    const rect = node.nodeType === 3 ? charRect(node, Math.min(offset, node.length - 1))
      : node.getClientRects()[0] ?? node.getBoundingClientRect();
    return rect ? Math.floor(this.columnOf(rect) / this.geometry.cols) : 0;
  }

  /** First thing on a page: { node, offset }. */
  firstOn(page) {
    const column = page * this.geometry.cols;
    const leaf = this.leaves.find((l) => l.last >= column) ?? this.leaves.at(-1);
    if (!leaf) return { node: this.body, offset: 0 };
    if (leaf.node.nodeType === 1 || leaf.first >= column) {
      const lead = leaf.node.nodeType === 3 ? /^\s*/.exec(leaf.node.data)[0].length : 0;
      return { node: leaf.node, offset: lead };
    }
    let low = 0;
    let high = leaf.node.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      const rect = charRect(leaf.node, middle);
      if (rect && this.columnOf(rect) >= column) high = middle; else low = middle + 1;
    }
    return { node: leaf.node, offset: low };
  }

  charsAt({ node, offset }) {
    const leaf = this.leaves.find((l) => l.node === node);
    if (!leaf) return 0;
    return leaf.chars + (node.nodeType === 3 ? node.data.slice(0, offset).replace(/\s+/g, ' ').length : 0);
  }

  fractionOf(point) {
    const inside = Math.min(1, this.charsAt(point) / this.chars);
    return (this.weightBefore(this.section) + inside * this.weights[this.section]) / this.total;
  }

  // ---- where are we ------------------------------------------------------------------------

  location() {
    const lastPage = this.page >= this.pages - 1;
    const atEnd = lastPage && this.section === this.book.sections.length - 1;
    const end = lastPage ? 1 : this.charsAt(this.firstOn(this.page + 1)) / this.chars;
    // Like KOReader: the share of the book read once this page is done.
    const progress = atEnd ? 1 : (this.weightBefore(this.section) + end * this.weights[this.section]) / this.total;
    const estimate = (i) => this.counts[i] ?? this.estimates[i] ?? Math.max(1, Math.round(this.weights[i] * this.density()));
    const sum = (n) => { let t = 0; for (let i = 0; i < n; i++) t += estimate(i); return t; };
    const number = sum(this.section) + this.page * this.geometry.cols + 1;
    return {
      section: this.section, page: number, pages: sum(this.weights.length), exact: this.weights.every((_, i) => this.counts[i]),
      cols: this.geometry.cols, progress: Math.min(1, progress), atEnd, atStart: this.section === 0 && this.page === 0,
      left: this.counts[this.section] - this.page * this.geometry.cols - this.geometry.cols, chapter: this.chapter(),
      unread: this.chars - this.charsAt(this.firstOn(this.page)), after: this.texts.slice(this.section + 1).reduce((sum, t) => sum + t.length, 0), shown: end * this.chars - this.charsAt(this.firstOn(this.page)),
    };
  }

  density() {
    let pages = 0;
    let weight = 0;
    this.counts.forEach((n, i) => { pages += n; weight += this.weights[i]; });
    return weight ? pages / weight : 1 / 900;
  }

  /** Position record fields for the plugin: XPointer, fraction and a passage to search for. */
  position() {
    const at = this.anchor;
    const xpointer = at && toXPointer(this.body, this.section, this.book.sections.length, at.node, at.offset);
    const out = { progress: this.location().progress };
    if (xpointer && xpointer.length <= 2048) out.xpointer = xpointer;
    if (at?.node.nodeType === 3) {
      const words = plain(at.node.data.slice(at.offset)).replace(/\s+/g, ' ').trim();
      let passage = words.slice(0, 120);
      if (words.length > 120) passage = passage.replace(/\s\S*$/, '');
      const bytes = new TextEncoder().encode(passage).length;
      if (bytes >= 24 && bytes <= 288) out.passage = passage;
    }
    return out;
  }

  chapter(section = this.section, page = this.page) {
    let label = '';
    for (const entry of this.book.toc) {
      if (entry.section > section) break;
      if (entry.section === section && section === this.section && entry.fragment) {
        const target = this.byId(entry.fragment);
        if (target && this.pageOf({ node: target, offset: 0 }) > page) break;
      }
      label = entry.label;
    }
    return label;
  }

  /** Where the chapters of the top level start, as shares of the book. Ones too close together to tell apart are left out. */
  chapterStarts(apart = 0.02) {
    const levels = Map.groupBy ? Map.groupBy(this.book.toc, (entry) => entry.depth)
      : this.book.toc.reduce((map, entry) => map.set(entry.depth, [...(map.get(entry.depth) ?? []), entry]), new Map());
    // A table of contents may have the title of the book as its only top entry.
    const top = [...levels.keys()].sort((a, b) => a - b).find((depth) => levels.get(depth).length > 1);
    const starts = [];
    for (const { section } of levels.get(top) ?? []) {
      const at = this.weightBefore(section) / this.total;
      if (at - (starts.at(-1) ?? 0) >= apart && 1 - at >= apart) starts.push(at);
    }
    return starts;
  }

  byId(id) { return id ? this.body.querySelector(`[id="${CSS.escape(id)}"], a[name="${CSS.escape(id)}"]`) : null; }

  /** Lays out the other sections out of sight to get real page numbers. */
  async countPages() {
    const run = this.counting = {};
    if (this.total > 2_500_000) return;
    await new Promise((resolve) => { setTimeout(resolve, 600); });
    for (let i = 0; i < this.weights.length; i++) {
      if (this.counts[i]) continue;
      if (run !== this.counting || !this.book) return;
      const { html, rules, globals } = await this.book.section(i).catch(() => ({}));
      if (run !== this.counting || !this.book) return;
      if (!html) { this.counts[i] = 1; continue; }
      const box = this.flow.cloneNode(false);
      box.classList.add('measuring');
      box.style.transform = '';
      const style = document.createElement('style');
      style.textContent = `${globals}\n@scope (.flow.measuring) {\n${rules}\n}`;
      box.append(document.importNode(html, true));
      this.clip.append(style, box);
      await Promise.all([...box.querySelectorAll('img')].map((img) => (img.src ? img.decode().catch(() => {}) : null)));
      await this.fontsIn();
      if (run === this.counting && this.book && !this.counts[i]) {
        const { page, gap } = this.geometry;
        this.counts[i] = Math.max(1, Math.round((box.scrollWidth + gap) / (page + gap)));
      }
      style.remove();
      box.remove();
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    if (run === this.counting && this.book) this.emit('counted', this.location());
  }

  // ---- moving ------------------------------------------------------------------------------

  /** Turns wait for a chapter that is still loading, so a quick second tap is not lost. */
  queue(turn) {
    if (this.waiting >= 5) return this.turning;
    this.waiting = (this.waiting ?? 0) + 1;
    const book = this.book;
    const run = () => (this.book === book && !this.busy ? turn() : null);
    this.turning = (this.turning ?? Promise.resolve()).then(run, run).finally(() => { this.waiting--; });
    return this.turning;
  }

  next() { return this.queue(() => this.forward()); }

  previous() { return this.queue(() => this.backward()); }

  async forward() {
    if (this.page < this.pages - 1) this.turnTo(this.page + 1);
    else if (this.section < this.book.sections.length - 1) await this.jump(this.section + 1, () => 0);
    else this.emit('end');
  }

  async backward() {
    if (this.page > 0) this.turnTo(this.page - 1);
    else if (this.section > 0) await this.jump(this.section - 1, () => this.pages - 1);
  }

  /** Shows a section, then the page `find` picks. `at` keeps an exact anchor. */
  async jump(section, find, at) {
    this.busy = true;
    try {
      if (!await this.show(section)) return false;
      const point = at?.();
      this.turnTo(point ? this.pageOf(point) : find());
      if (point) this.anchor = point;
      return true;
    } finally { this.busy = false; }
  }

  remember() {
    const position = this.section >= 0 && this.position();
    if (position) this.history = [...this.history.slice(-30), position];
    this.emit('history');
  }

  async back() {
    const position = this.history.pop();
    if (position) await this.goTo(position);
    this.emit('history');
  }

  /**
   * Goes to a saved position: XPointer, then the passage, then the percentage.
   * Returns which one worked, so the app can say when it is only approximate.
   */
  async goTo({ xpointer, passage, progress }) {
    const parsed = parseXPointer(xpointer);
    if (parsed && parsed.section < this.book.sections.length) {
      let found;
      const done = await this.jump(parsed.section, () => 0, () => (found = resolvePath(this.body, parsed.path)));
      if (found) return 'exact';
      if (!done) return null;
    }
    const hit = passage && this.find(passage, 2);
    if (hit?.length === 1) {
      await this.goToMatch(hit[0]);
      return 'exact';
    }
    await this.goToFraction(progress ?? 0);
    return 'approximate';
  }

  async goToFraction(fraction) {
    const target = Math.min(Math.max(fraction, 0), 1) * this.total;
    let section = 0;
    let before = 0;
    while (section < this.weights.length - 1 && before + this.weights[section] < target - 0.5) before += this.weights[section++];
    // Half a character of room for rounding, or a saved percentage opens the page after.
    const inside = (target - before) / this.weights[section];
    await this.jump(section, () => {
      const chars = inside * this.chars;
      for (let page = 0; page < this.pages - 1; page++) {
        if (this.charsAt(this.firstOn(page + 1)) >= chars - 0.5) return page;
      }
      return this.pages - 1;
    });
  }

  async goToEntry({ section, fragment }) {
    await this.jump(section, () => 0, () => {
      const target = this.byId(fragment);
      return target && { node: target, offset: 0 };
    });
  }

  async follow(link) {
    const href = link.dataset.href;
    const target = href && resolveHref(this.book.sections[this.section].path, href);
    if (!target) { if (/^(https?|mailto):/i.test(href ?? '')) this.emit('external', href); return; }
    const section = this.book.sectionOf.get(target.path);
    if (section === undefined) return;
    this.remember();
    await this.goToEntry({ section, fragment: target.fragment });
  }

  // ---- search ------------------------------------------------------------------------------

  find(query, limit = 200) {
    const needle = wanted(query);
    const hits = [];
    if (!needle) return hits;
    this.texts.forEach((text, section) => {
      const all = lower(text);
      let at = all.indexOf(needle);
      for (let nth = 0; at >= 0 && hits.length < limit; nth++) {
        hits.push({ section, nth, needle, before: text.slice(Math.max(0, at - 40), at), match: text.slice(at, at + needle.length), after: text.slice(at + needle.length, at + needle.length + 60) });
        at = all.indexOf(needle, at + needle.length);
      }
    });
    return hits;
  }

  /** The displayed section's text with a map back to its nodes. */
  textMap() {
    let text = '';
    const map = [];
    const walker = document.createTreeWalker(this.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (/^(script|style)$/.test(node.parentElement.localName)) continue;
      for (let i = 0; i < node.length; i++) {
        const c = node.data[i];
        if (c === '\u00ad') continue;
        if (/\s/.test(c)) { if (!text || text.endsWith(' ')) continue; text += ' '; } else text += c;
        map.push([node, i]);
      }
    }
    return { text, map };
  }

  locate(needle, nth = 0) {
    const { text, map } = this.textMap();
    const all = lower(text);
    const passage = wanted(needle);
    let at = all.indexOf(passage);
    for (let i = 0; i < nth && at >= 0; i++) at = all.indexOf(passage, at + passage.length);
    if (at < 0 || !passage) return null;
    const [startNode, start] = map[at];
    const [endNode, end] = map[Math.min(at + passage.length, map.length) - 1];
    const range = document.createRange();
    range.setStart(startNode, start);
    range.setEnd(endNode, end + 1);
    return range;
  }

  async goToMatch(hit) {
    let range;
    await this.jump(hit.section, () => 0, () => {
      range = this.locate(hit.needle, hit.nth);
      return range && { node: range.startContainer, offset: range.startOffset };
    });
    this.mark('found', range ? [range] : []);
  }

  // ---- highlights --------------------------------------------------------------------------

  setAnnotations(annotations) { this.annotations = annotations; if (this.section >= 0) this.paint(); }

  rangeOf(annotation) {
    const from = parseXPointer(annotation.pos0);
    const to = parseXPointer(annotation.pos1);
    if (!from || !to || from.section !== this.section) return null;
    const start = resolvePath(this.body, from.path);
    const end = to.section === this.section ? resolvePath(this.body, to.path) : null;
    if (start && end) {
      const range = document.createRange();
      try {
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const bare = (t) => plain(t).replace(/\s+/g, '');
        // The EPUB may have been replaced since, so trust the position only if the words match.
        if (!range.collapsed && (!annotation.text || bare(this.textOf(range)) === bare(annotation.text))) return range;
      } catch { /* fall through to the text */ }
    }
    return annotation.text ? this.locate(annotation.text) : null;
  }

  paint() {
    if (this.painted?.section !== this.body || this.painted.list !== this.annotations) {
      const list = this.annotations.filter((a) => a.pos0 && !a.deleted && parseXPointer(a.pos0)?.section === this.section);
      this.ranges = list.map((annotation) => ({ annotation, range: this.rangeOf(annotation) })).filter((r) => r.range);
      this.painted = { section: this.body, list: this.annotations };
      this.paintHighlights(this.ranges);
      this.mark('found', []);
    }
  }

  paintHighlights(ranges) {
    this.mark('highlight', ranges.map((r) => r.range));
    this.mark('noted', ranges.filter((r) => r.annotation.note).map((r) => r.range));
  }

  /** Highlights are boxes behind the text, one per line, so they look the same in every browser. */
  mark(name, ranges) {
    this.marked[name] = ranges;
    const origin = this.flow.getBoundingClientRect();
    const boxes = ranges.flatMap((range) => this.linesOf(range)).map((r) => {
      const box = document.createElement('i');
      Object.assign(box.style, { left: `${r.left - origin.left}px`, top: `${r.top - origin.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
      return box;
    });
    this.marks.querySelector(`.${name}`).replaceChildren(...boxes);
  }

  /** The lines a range covers, from its text only: an element's own box is as wide as the page. */
  linesOf(range) {
    const lines = [];
    for (const { node } of this.leaves) {
      if (node.nodeType !== 3 || !range.intersectsNode(node)) continue;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.length;
      if (from >= to) continue;
      for (const r of span(node, from, to).getClientRects()) {
        if (r.width < 0.5) continue;
        const last = lines.at(-1);
        // Pieces of one line, such as a word in italics, become one box.
        if (last && Math.abs((r.top + r.bottom) / 2 - (last.top + last.bottom) / 2) < r.height / 2 && r.left - last.right < 12 && r.left >= last.left - 1) {
          last.right = Math.max(last.right, r.right);
          last.top = Math.min(last.top, r.top);
          last.bottom = Math.max(last.bottom, r.bottom);
        } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      }
    }
    return lines;
  }

  annotationAt(x, y) {
    // The last one, because the person's own come after those from the e-reader.
    return this.ranges?.findLast(({ range }) => this.linesOf(range)
      .some((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 4 && y <= r.bottom + 4))?.annotation;
  }

  /** The sentences that begin after a point, to the end of the chapter, as ranges. */
  sentences({ node, offset }) {
    const { text, map } = this.textMap();
    const block = (n) => {
      let e = n.parentElement;
      while (e !== this.body && /^(inline|none|contents|ruby)/.test(getComputedStyle(e).display)) e = e.parentElement;
      return e;
    };
    const cut = new Intl.Segmenter(this.book.language || 'en', { granularity: 'sentence' });
    const out = [];
    let from = 0;
    const flush = (to) => {
      for (const { segment, index } of cut.segment(text.slice(from, to))) {
        const words = segment.trim();
        if (!/[\p{L}\p{N}]/u.test(words)) continue;
        const first = from + index + segment.length - segment.trimStart().length;
        const [endNode, end] = map[first + words.length - 1];
        const range = document.createRange();
        range.setStart(...map[first]);
        range.setEnd(endNode, end + 1);
        out.push(range);
      }
      from = to;
    };
    let last = null;
    let within = null;
    map.forEach(([n], i) => {
      if (n === last) return;
      last = n;
      const now = block(n);
      if (within && now !== within) flush(i); // a heading without a full stop is a sentence too
      within = now;
    });
    flush(map.length);
    const start = document.createRange();
    start.setStart(node, offset);
    return out.filter((r) => r.compareBoundaryPoints(Range.START_TO_START, start) >= 0);
  }

  async nextSection() {
    if (this.section >= this.book.sections.length - 1) return false;
    return this.jump(this.section + 1, () => 0);
  }

  /** Shows an existing highlight as the selection, so it can be changed. */
  select(annotation) {
    const range = this.rangeOf(annotation);
    if (!range) return false;
    this.selection = range;
    this.mark('selection', [range]);
    return true;
  }

  /** Moves the start or the end of the selection by one word, like the arrows in KOReader. */
  adjust(edge, direction) {
    const { text, map } = this.textMap();
    const range = this.selection;
    const inside = map.map(([node, i]) => range.isPointInRange(node, i) && !(node === range.endContainer && i >= range.endOffset));
    const first = inside.indexOf(true);
    const last = inside.lastIndexOf(true);
    const words = [...text.matchAll(/[\p{L}\p{N}\p{M}'’-]+/gu)].map((m) => [m.index, m.index + m[0].length - 1]);
    const changed = range.cloneRange();
    if (edge === 'start') {
      const to = direction < 0 ? words.findLast(([from]) => from < first) : words.find(([from]) => from > first && from <= last);
      if (to) changed.setStart(...map[to[0]]);
    } else {
      const to = direction > 0 ? words.find(([, end]) => end > last) : words.findLast(([, end]) => end < last && end >= first);
      if (to) changed.setEnd(map[to[1]][0], map[to[1]][1] + 1);
    }
    this.selection = changed;
    this.mark('selection', [changed]);
  }

  /** Character under a point on the page: { node, offset }. */
  hit(x, y, reach = 40) {
    const first = this.page * this.geometry.cols;
    const last = first + this.geometry.cols - 1;
    let best = null;
    for (const leaf of this.leaves) {
      if (leaf.node.nodeType !== 3 || leaf.last < first || leaf.first > last) continue;
      for (const r of span(leaf.node, 0, leaf.node.length).getClientRects()) {
        const dx = Math.max(r.left - x, 0, x - r.right);
        const dy = Math.max(r.top - y, 0, y - r.bottom);
        const distance = dx + dy * 3;
        if (distance <= (best?.distance ?? reach)) best = { distance, node: leaf.node, rect: r };
      }
    }
    if (!best) return null;
    let choice = null;
    for (let i = 0; i < best.node.length; i++) {
      for (const r of span(best.node, i, i + 1).getClientRects()) {
        if (!r.width || Math.abs(r.top + r.height / 2 - best.rect.top - best.rect.height / 2) > best.rect.height / 2) continue;
        if (Math.abs(r.left - best.rect.left) > best.rect.width + 1) continue;
        const d = Math.max(r.left - x, 0, x - r.right);
        if (!choice || d < choice.d) choice = { d, offset: i };
      }
    }
    return choice && { node: best.node, offset: choice.offset };
  }

  word({ node, offset }) {
    const isWord = (c) => /[\p{L}\p{N}\p{M}'’\u00ad-]/u.test(c ?? '');
    let from = offset;
    let to = offset + 1;
    if (isWord(node.data[offset])) {
      while (from > 0 && isWord(node.data[from - 1])) from--;
      while (to < node.length && isWord(node.data[to])) to++;
    }
    return span(node, from, to);
  }

  startSelection(x, y) {
    const point = this.hit(x, y);
    if (!point) return false;
    this.pivot = this.word(point);
    this.selection = this.pivot.cloneRange();
    this.mark('selection', [this.selection]);
    return true;
  }

  extendSelection(x, y) {
    const point = this.hit(x, y, 400);
    if (!point) return;
    const word = this.word(point);
    const range = this.pivot.cloneRange();
    if (word.compareBoundaryPoints(Range.START_TO_START, range) < 0) range.setStart(word.startContainer, word.startOffset);
    if (word.compareBoundaryPoints(Range.END_TO_END, range) > 0) range.setEnd(word.endContainer, word.endOffset);
    this.selection = range;
    this.mark('selection', [range]);
  }

  clearSelection() { this.selection = null; this.pivot = null; this.mark('selection', []); }

  textOf(range) {
    const { map, text } = this.textMap();
    const inside = map.map(([node, i], at) => (range.isPointInRange(node, i)
      && !(node === range.endContainer && i >= range.endOffset) ? text[at] : '')).join('');
    return inside.trim();
  }

  /** The selection as a KOReader annotation. */
  annotate(range = this.selection) {
    const sections = this.book.sections.length;
    const point = (node, offset) => toXPointer(this.body, this.section, sections, node, offset);
    const pos0 = point(range.startContainer, range.startOffset);
    const runs = textRuns(range.endContainer.parentElement);
    const pos1 = runs.some((r) => r.node === range.endContainer) ? point(range.endContainer, range.endOffset) : null;
    const start = { node: range.startContainer, offset: range.startOffset };
    if (!pos0 || !pos1) return null;
    return {
      page: pos0, pos0, pos1, text: this.textOf(range), chapter: this.chapter(this.section, this.pageOf(start)),
      pageno: this.pageNumber(start), fraction: this.fractionOf(start), drawer: 'lighten', color: 'gray',
    };
  }

  pageNumber(point) {
    const { page, pages: _, cols } = this.location();
    return page + (this.pageOf(point) - this.page) * cols + (this.columnOf(charRect(point.node, point.offset)) % cols);
  }

  bookmark() {
    const at = this.anchor;
    const xpointer = toXPointer(this.body, this.section, this.book.sections.length, at.node, at.offset);
    const chapter = this.chapter();
    return xpointer && {
      page: xpointer, text: chapter ? `in ${chapter}` : '', chapter, pageno: this.location().page, fraction: this.fractionOf(at),
    };
  }

  /** Bookmarks whose position is on the current page. */
  bookmarksHere() {
    return this.annotations.filter((a) => {
      if (a.pos0 || a.deleted) return false;
      const parsed = parseXPointer(a.page);
      const point = parsed?.section === this.section && resolvePath(this.body, parsed.path);
      return point && this.pageOf(point) === this.page;
    });
  }
}
