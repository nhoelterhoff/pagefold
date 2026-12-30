// Runs before the first paint, so the start screen has the colour the app was left in. Not a module: those wait.
try {
  const { night, paper } = JSON.parse(localStorage.getItem('look')) ?? {};
  document.documentElement.classList.toggle('night', Boolean(night));
  if (paper) document.documentElement.style.background = paper;
} catch { /* the usual paper then */ }
{
  // The launch picture is centred on the whole screen. On the iPhone Duo the page may still lack the strip for the clock.
  const gap = screen.width - innerWidth;
  if (innerHeight > innerWidth && gap >= 60 && gap <= 120) document.documentElement.style.setProperty('--middle', `${screen.width / 2}px`);
}
