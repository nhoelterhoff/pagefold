// Minimal ZIP reader for EPUBs, using the browser's own inflate.
export class Zip {
  constructor(buffer) {
    this.buffer = buffer;
    const view = new DataView(buffer);
    let end = buffer.byteLength - 22;
    const stop = Math.max(0, end - 65535);
    while (end >= stop && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < stop) throw new Error('This file is damaged or not an EPUB');
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    this.entries = new Map();
    const utf8 = new TextDecoder();
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw new Error('Damaged ZIP directory');
      const nameLength = view.getUint16(at + 28, true);
      this.entries.set(utf8.decode(new Uint8Array(buffer, at + 46, nameLength)), {
        flags: view.getUint16(at + 8, true),
        method: view.getUint16(at + 10, true),
        size: view.getUint32(at + 20, true),
        offset: view.getUint32(at + 42, true),
      });
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
  }

  has(name) { return this.entries.has(name); }

  async bytes(name) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`Missing in EPUB: ${name}`);
    if (entry.flags & 1) throw new Error('This EPUB is encrypted');
    const view = new DataView(this.buffer);
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const raw = new Uint8Array(this.buffer, start, entry.size);
    if (entry.method === 0) return raw;
    if (entry.method !== 8) throw new Error('Unsupported ZIP compression');
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async text(name) { return new TextDecoder().decode(await this.bytes(name)); }
}
