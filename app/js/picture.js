// A picture on its own, as large as the screen, to look at closely. Two fingers or a double tap enlarge it.
import { h, icon } from './ui.js';

const MOST = 6;

export function showPicture(layer, source, close) {
  const picture = source.cloneNode(true);
  picture.removeAttribute('style');
  const shape = { width: source.naturalWidth || source.getBoundingClientRect().width, height: source.naturalHeight || source.getBoundingClientRect().height };
  const view = h('div', { class: 'viewer', role: 'dialog', 'aria-label': 'Picture' }, picture, icon('close', 'Close the picture', close));
  layer.replaceChildren(view);

  let scale = 1;
  let [x, y] = [0, 0]; // how far the middle of the picture is from the middle of the screen
  const fingers = new Map();
  let start = null;
  let lastTap = null;

  /** Sized instead of transformed, so it stays sharp. */
  const draw = () => {
    const css = getComputedStyle(view);
    const inset = (side) => parseFloat(css.getPropertyValue(`padding-${side}`)) || 0;
    const [left, top] = [inset('left'), inset('top')];
    const [width, height] = [view.clientWidth - left - inset('right'), view.clientHeight - top - inset('bottom')];
    const fit = Math.min(width / shape.width, height / shape.height) * scale;
    const [w, t] = [shape.width * fit, shape.height * fit];
    const limit = (value, room) => Math.min(room, Math.max(-room, value));
    x = limit(x, Math.max(0, (w - width) / 2));
    y = limit(y, Math.max(0, (t - height) / 2));
    Object.assign(picture.style, { width: `${w}px`, height: `${t}px`, left: `${left + (width - w) / 2 + x}px`, top: `${top + (height - t) / 2 + y}px` });
    view.dataset.scale = scale.toFixed(2);
  };

  /** Keeps the point under the fingers where it is. */
  const zoom = (to, at) => {
    const box = picture.getBoundingClientRect();
    const next = Math.min(MOST, Math.max(1, to));
    const [dx, dy] = [at.x - (box.left + box.width / 2), at.y - (box.top + box.height / 2)];
    x -= dx * (next / scale - 1);
    y -= dy * (next / scale - 1);
    scale = next;
    draw();
  };

  const middle = () => { const all = [...fingers.values()]; return { x: all.reduce((s, f) => s + f.x, 0) / all.length, y: all.reduce((s, f) => s + f.y, 0) / all.length }; };
  const spread = () => { const [a, b] = [...fingers.values()]; return b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };
  const begin = () => { start = fingers.size ? { at: middle(), spread: spread(), scale, still: start?.still ?? true } : null; };

  view.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button')) return;
    view.setPointerCapture(event.pointerId);
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (fingers.size === 1) start = null;
    begin();
    if (fingers.size > 1) start.still = false;
  });
  view.addEventListener('pointermove', (event) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const now = middle();
    if (start.still && Math.hypot(now.x - start.at.x, now.y - start.at.y) < 8) return;
    start.still = false;
    x += now.x - start.at.x;
    y += now.y - start.at.y;
    draw();
    if (start.spread) zoom(start.scale * spread() / start.spread, now);
    start.at = now;
  });
  const end = (event) => {
    if (!fingers.delete(event.pointerId)) return;
    const { still } = start;
    begin();
    if (fingers.size || !still || event.type === 'pointercancel') return;
    const tap = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    if (lastTap && tap.time - lastTap.time < 350 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 40) {
      zoom(scale > 1 ? 1 : 2.5, tap);
      lastTap = null;
    } else lastTap = tap;
  };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);
  // Otherwise iOS makes its own double tap of it.
  for (const type of ['touchmove', 'touchend']) view.addEventListener(type, (event) => { if (event.cancelable && !event.target.closest('button')) event.preventDefault(); }, { passive: false });
  for (const type of ['contextmenu', 'dragstart']) view.addEventListener(type, (event) => event.preventDefault());
  // Folding and turning the phone.
  const watch = new ResizeObserver(() => { if (view.isConnected) draw(); else watch.disconnect(); });
  watch.observe(view);
  draw();
}
