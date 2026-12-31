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

/** MD5, which browsers leave out because it is no use for security. KOReader names books by it. */
export function md5(bytes) {
  const length = bytes.length;
  const data = new DataView(new ArrayBuffer(((length + 8 >> 6) + 1) * 64));
  bytes.forEach((byte, i) => data.setUint8(i, byte));
  data.setUint8(length, 128);
  data.setUint32(data.byteLength - 8, length * 8, true);
  const turns = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let at = 0; at < data.byteLength; at += 64) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      const mixed = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
      const word = data.getUint32(at + [i, 5 * i + 1, 3 * i + 5, 7 * i][round] % 16 * 4, true);
      const sum = (a + mixed + word + Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32)) | 0;
      const turn = turns[round][i % 4];
      [a, d, c, b] = [d, c, b, (b + (sum << turn | sum >>> 32 - turn)) | 0];
    }
    [a, b, c, d].forEach((n, i) => { state[i] = (state[i] + n) | 0; });
  }
  const out = new DataView(new ArrayBuffer(16));
  state.forEach((n, i) => out.setInt32(i * 4, n, true));
  return hex(new Uint8Array(out.buffer));
}
