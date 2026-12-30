// What someone set up in iOS for reading and for VoiceOver, applied to the app.

const probe = document.createElement('div');
probe.style.cssText = 'position:absolute;visibility:hidden;font:-apple-system-body';
probe.setAttribute('aria-hidden', 'true');

/** Menus and library follow the text size of iOS, where body text is 17 points unless changed. The book has its own size. */
export function followTextSize() {
  if (!('standalone' in navigator)) return; // only on iPhone and iPad: a Mac uses another size as its normal one
  document.body.append(probe);
  const size = parseFloat(getComputedStyle(probe).fontSize) || 17;
  probe.remove();
  document.documentElement.style.setProperty('--ui', Math.min(1.6, Math.max(0.85, size / 17)).toFixed(3));
}

/** While a menu or dialog is open, VoiceOver and the keyboard stay in it, and afterwards they return to where they were. */
export function guardLayer(layer, behind) {
  let before = null;
  new MutationObserver(() => {
    const open = layer.childElementCount > 0;
    if (open && !behind[0].inert) before = document.activeElement;
    for (const element of behind) element.inert = open;
    if (open) {
      if (layer.contains(document.activeElement)) return;
      const first = layer.querySelector('.panel .heading, .sheet .heading, .box h2, .box, .guide, .viewer');
      first?.setAttribute('tabindex', '-1');
      first?.focus({ preventScroll: true });
    } else {
      if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true });
      before = null;
    }
  }).observe(layer, { childList: true });
}
