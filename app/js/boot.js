// Runs before the first paint, so the start screen has the colour the app was left in. Not a module: those wait.
try {
  const { night, was, paper } = JSON.parse(localStorage.getItem('look')) ?? { night: 'auto' };
  const dark = night === 'auto' ? matchMedia('(prefers-color-scheme: dark)').matches : Boolean(night);
  document.documentElement.classList.toggle('night', dark);
  if (paper && was === dark) document.documentElement.style.background = paper;
} catch { /* the usual paper then */ }
{
  // The launch picture is centred on the whole screen. On the iPhone Duo the page may still lack the strip for the clock.
  const gap = screen.width - innerWidth;
  if (innerHeight > innerWidth && gap >= 60 && gap <= 120) document.documentElement.style.setProperty('--middle', `${screen.width / 2}px`);
}
