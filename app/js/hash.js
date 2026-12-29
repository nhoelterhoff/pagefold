const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function randomId(bytes = 16) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** The SHA-1 Git gives a file's bytes. */
export async function gitBlobSha(data) {
  const body = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-1', all)));
}
