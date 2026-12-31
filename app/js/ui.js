// Small helpers for building the interface.

/** Builds an element. Text is always set as text, never as HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && typeof value !== 'string') el[key] = value;
    else if (value != null && value !== false) el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

const PATHS = {
  back: 'M15 4 7 12l8 8', close: 'M5 5l14 14M19 5 5 19', sync: 'M4 12a8 8 0 0 1 14-5l2 2M20 4v5h-5M20 12a8 8 0 0 1-14 5l-2-2M4 20v-5h5',
  more: 'M4 6h16M4 12h16M4 18h16', undo: 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12h-3', next: 'M9 4l8 8-8 8',
  dots: 'M5 12h.01M12 12h.01M19 12h.01', share: 'M12 15V3M8 7l4-4 4 4M7 10H5v11h14V10h-2',
  add: 'M4 4h16v16H4zM12 8v8M8 12h8', check: 'M4 12l5 6L20 6', copy: 'M8 8h12v12H8zM4 16V4h12',
  book: 'M12 6v14M12 6C9 4 6 4 3 5v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1z',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  speak: 'M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12', play: 'M7 4l12 8-12 8z', pause: 'M8 5v14M16 5v14',
  stats: 'M5 20v-6M12 20V5M19 20v-9', place: 'M6 3h12v18l-6-5-6 5z', note: 'M4 20h4L20 8l-4-4L4 16z',
};

export function glyph(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('glyph');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

export const icon = (name, label, onclick, props = {}) => h('button', { class: 'icon', 'aria-label': label, onclick, ...props }, glyph(name));

export const link = (href, ...children) => h('a', { href, target: '_blank', rel: 'noopener' }, ...children);
