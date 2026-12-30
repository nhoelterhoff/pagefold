// Which phone this is, and what only Android offers: a back gesture for the whole system and a button to install.

export const onIPhone = 'standalone' in navigator; // only iOS browsers have this property
export const onAndroid = !onIPhone && /Android/.test(navigator.userAgent);
export const PHONE = onAndroid ? 'phone' : 'iPhone';
export const installed = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// ---- back ----------------------------------------------------------------------------------

/**
 * Lets Android's back gesture close what is open here, before it leaves the app. `way` returns what one step
 * back does right now, or nothing. Call the returned function whenever that may have changed.
 */
export function watchBack(way) {
  if (!onAndroid || !('CloseWatcher' in window)) return () => {};
  let watcher = null; // never more than one: the browser may close several at once
  const update = () => {
    if (!way()) { watcher?.destroy(); watcher = null; return; }
    if (watcher) return;
    watcher = new CloseWatcher();
    watcher.onclose = () => { watcher = null; way()?.(); setTimeout(update); };
  };
  update();
  return update;
}

// ---- install -------------------------------------------------------------------------------

let offer = null; // the browser's own install dialog, good for one use
let heard = () => {};

if (onAndroid) {
  addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); offer = event; heard(); });
  addEventListener('appinstalled', () => { offer = null; navigator.storage?.persist?.().catch(() => {}); heard(true); });
}

export const canInstall = () => Boolean(offer);

/** `run` hears when installing becomes possible, and with true when it is done. */
export function onInstall(run) { heard = run; }

export async function askInstall() {
  const event = offer;
  offer = null;
  if (!event) return;
  await event.prompt();
  heard((await event.userChoice).outcome === 'accepted');
}
