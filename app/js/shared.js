// Books that another Android app shared with Pagefold. The service worker receives them, before any page is open,
// and keeps them in a cache of their own. iOS does not offer this to web apps.
const SHARED = 'shared-books';

/** The files that were shared, once. With `look`, only whether there are any. */
export async function takeShared(look = false) {
  if (location.search === '?shared') history.replaceState(null, '', location.pathname);
  if (!globalThis.caches || !await caches.has(SHARED)) return look ? false : [];
  const cache = await caches.open(SHARED);
  const keys = await cache.keys();
  if (look) return keys.length > 0;
  const files = await Promise.all(keys.map(async (key) => new File([await (await cache.match(key)).blob()], new URL(key.url).searchParams.get('name'))));
  await caches.delete(SHARED);
  return files;
}
