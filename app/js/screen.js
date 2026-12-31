// The iPhone Duo's screen. iOS keeps a strip on the right for the clock, 84 points wide. Only its top is
// in use, also with a timer or music there, so the app puts buttons and progress in the rest.
//
// iOS 27.1 reports the strip as a safe area. Later versions leave it out of an installed app's page
// instead. A page that asks for the full width gets it back, but iOS then sends touches in the strip to
// the root element, without a click, so those are passed on to the buttons here.
import { installed, onIPhone } from './device.js';

const root = document.documentElement;
const meta = document.querySelector('meta[name=viewport]');
const ordinary = meta.content;
const visual = window.visualViewport;
const frames = () => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });

const probe = document.createElement('div');
probe.style.cssText = 'position:fixed;visibility:hidden;padding-right:env(safe-area-inset-right,0px);padding-top:env(safe-area-inset-top,0px)';
const tall = document.createElement('div'); // as high as the page can be
tall.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;top:0;width:0;height:100lvh';

let taken = 0; // width of the strip the page asked for
let seen = '';
let refused = '';

export const strip = () => parseFloat(getComputedStyle(root).getPropertyValue('--strip')) || 0;
export const hasRail = () => root.classList.contains('rail');
export const describeScreen = () => `Screen ${screen.width} × ${screen.height}, page ${root.clientWidth} × ${root.clientHeight}, side strip ${strip()}${taken ? ' (added)' : ''}, up to ${tall.offsetHeight} high, top ${reportedTop()}, asked ${asked}`;

/** Where the fold crosses a page that is wider than high, or null. Next to the strip it is not the middle of the page. */
export function foldAt() {
  const { clientWidth: width, clientHeight: height } = root;
  if (width <= height) return null;
  const full = installed() && !reported() && width >= 860 && width <= 875 ? width + 84 : width;
  return full >= 940 && full <= 960 ? full / 2 : null;
}

const reported = () => parseFloat(getComputedStyle(probe).paddingRight) || 0;
const reportedTop = () => parseFloat(getComputedStyle(probe).paddingTop) || 0;

function leftOut() {
  if (!onIPhone || !installed() || reported()) return 0;
  const { clientWidth: width, clientHeight: height } = root;
  const gap = screen.width - width;
  return screen.width <= 600 && height > width && gap >= 60 && gap <= 120 ? gap : 0;
}

/** What tells the displays apart. The keyboard and the page's own width do not change it. */
const display = () => [screen.width, Math.round((visual?.width ?? innerWidth) * (visual?.scale ?? 1)), matchMedia('(orientation: portrait)').matches].join();

/** Asks for the strip, if iOS leaves one out right now. */
function claim(changed) {
  if (taken || !(taken = leftOut())) return;
  const height = root.clientHeight; // a width alone would keep the screen's shape and leave room to scroll
  meta.content = ordinary.replace('width=device-width', `width=${screen.width}, height=${height}`);
  const mine = seen;
  frames().then(() => {
    if (mine !== seen || !taken || root.clientWidth === screen.width) return;
    taken = 0; // this iOS version does not give the strip
    refused = seen;
    meta.content = ordinary;
    apply(changed);
  });
}

function fit(changed) {
  if (display() !== seen) {
    seen = display();
    taken = 0;
    if (meta.content !== ordinary) meta.content = ordinary;
    claim(changed);
    // While the phone folds, the new size can arrive a little after the event.
    const mine = seen;
    for (const wait of [100, 400, 1000]) setTimeout(() => { if (mine === seen && refused !== seen && display() === seen) { claim(changed); apply(changed); } }, wait);
  }
  apply(changed);
}

function apply(changed) {
  const width = taken || reported();
  const rail = width >= 60 && root.clientHeight >= 500;
  const before = `${strip()} ${hasRail()} ${root.classList.contains('taken')}`;
  root.style.setProperty('--strip', `${width}px`);
  root.classList.toggle('rail', rail);
  root.classList.toggle('taken', taken > 0);
  if (before !== `${width} ${rail} ${taken > 0}`) changed();
}

const editing = () => document.activeElement?.matches('textarea, input:not([type=range])');
const displaced = () => Boolean(Math.round(scrollX) || Math.round(scrollY) || Math.round(visual?.offsetLeft ?? 0) || Math.round(visual?.offsetTop ?? 0));

// While a finger is down or something still glides, the page moves on purpose. Correcting it then makes it jump.
let fingers = 0;
let movedAt = -Infinity;
const QUIET = 220;
export const busy = () => fingers > 0 || performance.now() - movedAt < QUIET;

/** Runs `work` once nothing moves any more. Calls in between count as one. */
function whenCalm(work) {
  let timer = null;
  const check = () => { timer = null; if (busy()) timer = setTimeout(check, 80); else work(); };
  return () => { if (!busy()) work(); else timer ??= setTimeout(check, 80); };
}

/** The app never scrolls as a whole. Whatever moved it (a double tap, the keyboard), move it back. */
let settling = false;
async function settle() {
  if (settling || !displaced() || (visual?.scale ?? 1) > 1.01) return;
  if (editing()) { if (scrollX) scrollTo(0, scrollY); return; }
  settling = true;
  scrollTo(0, 0);
  await new Promise((resolve) => { setTimeout(resolve, 120); });
  if (displaced() && !editing() && !busy()) {
    // iOS can hold on to the offset. A new viewport size makes it let go.
    const content = meta.content;
    meta.content = taken ? ordinary : `${ordinary}, height=${root.clientHeight}`;
    await frames();
    meta.content = content;
    scrollTo(0, 0);
  }
  settling = false;
}

/**
 * After a turn or a visit to another app, iOS 27 can keep the room of the upright status bar on a phone on its side: the
 * page is that much too short and sits too low (WebKit bugs 313800 and 336512). Asking for the edges anew can make it
 * measure again. If it does not, only turning or folding the phone does.
 */
const missing = () => {
  const { clientWidth: width, clientHeight: height } = root;
  const gap = tall.offsetHeight - height;
  return installed() && width > height && reportedTop() < 1 && ((gap >= 40 && gap <= 100) || (width === 867 && height === 587));
};
let asking = false;
let asked = 0; // for the measurements in Settings
async function regain(again) {
  if (asking || taken || document.hidden || editing() || busy() || !missing()) return;
  asking = true;
  asked++;
  const content = meta.content;
  // The second way gives the page a size of its own for a moment, which is a bigger change.
  meta.content = again ? `width=${root.clientWidth}, height=${tall.offsetHeight}, initial-scale=1` : content.replace(', viewport-fit=cover', '');
  await frames();
  meta.content = content;
  await frames();
  asking = false;
  settle();
}
const regainSoon = () => { [300, 900, 1800, 3000].forEach((wait, i) => setTimeout(regain, wait, i % 2 === 1)); };

/** `changed` runs when the strip comes or goes, `swipe` for a sideways swipe that starts in it, `tap` for a tap there beside its buttons. */
export function watchScreen({ changed, swipe, tap }) {
  document.body.append(probe);
  if (onIPhone) {
    document.body.append(tall);
    matchMedia('(orientation: portrait)').addEventListener('change', regainSoon);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) regainSoon(); });
    regainSoon();
  }
  const touches = (event) => { fingers = event.touches.length; if (event.type !== 'touchstart') movedAt = performance.now(); };
  for (const type of ['touchstart', 'touchend', 'touchcancel']) addEventListener(type, touches, { capture: true, passive: true });
  addEventListener('scroll', (event) => { if (event.target !== document) movedAt = performance.now(); }, { capture: true, passive: true });
  const update = whenCalm(() => fit(changed));
  const settleSoon = whenCalm(settle);
  addEventListener('resize', update);
  visual?.addEventListener('resize', () => { update(); settleSoon(); });
  visual?.addEventListener('scroll', settleSoon);
  addEventListener('scroll', settleSoon);
  document.addEventListener('focusout', () => setTimeout(settle, 50));
  fit(changed);

  let start = null;
  // Something of the app covers the whole page, so only a touch in the strip ends up here. That can also happen
  // while the page has not asked for the strip, as on the unfolded iPhone Duo.
  const lost = (event) => [root, document.body, document].includes(event.target);
  // Without the buttons there, the page below handles its own swipes. Turned sideways, other iPhones have a wide edge too.
  const inside = (event) => lost(event) || ((hasRail() || taken > 0) && event.clientX >= root.clientWidth - strip());
  addEventListener('pointerdown', (event) => {
    start = event.isPrimary && !event.button && inside(event) ? { x: event.clientX, y: event.clientY, lost: lost(event), beside: event.target.id === 'rail' } : null;
  }, true);
  addEventListener('pointercancel', () => { start = null; }, true);
  addEventListener('pointerup', (event) => {
    if (!start || !event.isPrimary) return;
    const from = start;
    start = null;
    const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      const swallow = (click) => { click.stopPropagation(); click.preventDefault(); };
      addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', swallow, true), 60);
      swipe(dx < 0 ? 1 : -1);
    } else if (Math.hypot(dx, dy) <= 14 && (from.lost ? !press(from) : from.beside)) tap();
  }, true);
  // Without this, iOS would also pan the page or wait for a second tap.
  for (const type of ['touchmove', 'touchend']) addEventListener(type, (event) => { if (lost(event) && event.cancelable) event.preventDefault(); }, { capture: true, passive: false });
}

/** Presses the topmost button at this point, found by its place because iOS does not look for it. False if there is none. */
function press({ x, y }) {
  const layer = document.querySelector('#layer');
  const top = layer.childElementCount ? layer : document.querySelector('#rail');
  const found = [...top.querySelectorAll('button, .scrim, .panel, .sheet, .guide')].reverse().find((element) => {
    const box = element.getBoundingClientRect();
    return box.width && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  });
  found?.click();
  return Boolean(found);
}
