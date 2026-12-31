// Keeps the app itself available offline. Books and reading data live in IndexedDB.
const VERSION = 'dev'; // replaced with the commit when the site is deployed
const CACHE = `pagefold-${VERSION}`;
const SHELL = [
  './', 'app.css', 'manifest.webmanifest',
  ...['boot', 'main', 'device', 'setup', 'signin', 'auth', 'config', 'ui', 'screen', 'speech', 'access', 'picture', 'reader', 'sync', 'github', 'epub', 'zip', 'xpointer', 'notes', 'lua', 'hash', 'store', 'guides', 'stats', 'sqlite', 'version'].map((n) => `js/${n}.js`),
  ...['serif', 'sans'].flatMap((f) => ['400-normal', '400-italic', '700-normal', '700-italic'].map((v) => `fonts/noto-${f}-latin-${v}.woff2`)),
  'fonts/noto-serif-latin-ext-400-normal.woff2',
  'guides/reading.epub', 'guides/library.epub', 'guides/sample.epub',
  ...['README.md', 'AGENTS.md', 'CLAUDE.md', ...['daily-edition', 'handle-notes'].flatMap((n) => [`skills/${n}/SKILL.md`, `skills/${n}/claude.md`])].map((f) => `library/${f}`),
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('pagefold-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  event.respondWith(caches.open(CACHE).then(async (cache) => (
    await cache.match(request.mode === 'navigate' ? './' : request, { ignoreSearch: true })) ?? fetch(request)));
});
