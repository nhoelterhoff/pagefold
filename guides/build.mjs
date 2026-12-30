// Writes app/guides/*.epub from the texts in this folder. `node guides/build.mjs --covers` also draws
// the covers again, which needs Playwright's Chromium. The same input always gives the same bytes.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const here = (path) => new URL(path, import.meta.url);
const text = (path) => readFileSync(here(path), 'utf8');

const BOOKS = {
  reading: { title: 'Reading in Pagefold', about: 'Start here: pages, notes and light' },
  library: { title: 'Your Library on GitHub', about: 'Your own books, on every device' },
};

/** A ZIP without compression, so its bytes do not depend on a zlib version. */
function zip(entries) {
  const files = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.from(content);
    const path = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // version
    common.writeUInt16LE(0x5c21, 8); // 1 January 2026
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, path, data]);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), common, place, path]));
    files.push(local);
    offset += local.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, list, end]);
}

const page = (title, body) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head><title>${title}</title><link rel="stylesheet" type="text/css" href="book.css"/></head>
<body>${body}</body>
</html>
`;

export function build(name) {
  const { title, about } = BOOKS[name];
  const chapters = [...text(`${name}/book.html`).matchAll(/<section title="([^"]+)">\n([\s\S]*?)<\/section>/g)]
    .map(([, heading, body], i) => ({ heading, file: `chapter-${i + 1}.xhtml`, svg: body.includes('<svg'), body: `\n${body.replaceAll('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
      .replace(/>[^<]+</g, (words) => words.replaceAll('e-reader', '<span class="whole">e-reader</span>'))}` }));
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" xml:lang="en">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">https://nhoelterhoff.github.io/pagefold/guides/${name}</dc:identifier>
<dc:title>${title}</dc:title><dc:creator>Pagefold</dc:creator><dc:language>en</dc:language>
<dc:description>${about}</dc:description>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta><meta name="cover" content="cover"/>
</metadata>
<manifest>
<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>
<item id="css" href="book.css" media-type="text/css"/>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="front" href="cover.xhtml" media-type="application/xhtml+xml"/>
${chapters.map((c, i) => `<item id="c${i + 1}" href="${c.file}" media-type="application/xhtml+xml"${c.svg ? ' properties="svg"' : ''}/>`).join('\n')}
</manifest>
<spine><itemref idref="front"/>${chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('')}</spine>
</package>
`;
  return zip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n'],
    ['book.opf', opf],
    ['nav.xhtml', page(title, `<nav epub:type="toc"><ol>${chapters.map((c) => `<li><a href="${c.file}">${c.heading}</a></li>`).join('')}</ol></nav>`)],
    ['cover.xhtml', page(title, `<div><img src="cover.png" alt="${title}"/></div>`)],
    ['cover.png', readFileSync(here(`${name}/cover.png`))],
    ['book.css', text('book.css')],
    ...chapters.map((c) => [c.file, page(c.heading, c.body)]),
  ]);
}

async function drawCovers() {
  const { default: playwright } = await import('playwright');
  const browser = await playwright.chromium.launch();
  const view = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  const face = (family, file) => `@font-face{font-family:"${family}";font-weight:700;src:url(data:font/woff2;base64,${readFileSync(here(`../app/fonts/${file}.woff2`)).toString('base64')})}`;
  for (const name of Object.keys(BOOKS)) {
    await view.setContent(`<style>${face('Noto Serif', 'noto-serif-latin-700-normal')}${face('Noto Sans', 'noto-sans-latin-700-normal')}body{margin:0}svg{display:block;width:900px;height:1200px}</style>${text(`${name}/cover.svg`)}`);
    await view.evaluate(() => document.fonts.ready);
    await view.screenshot({ path: fileURLToPath(here(`${name}/cover.png`)) });
  }
  await browser.close();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--covers')) await drawCovers();
  for (const name of Object.keys(BOOKS)) writeFileSync(here(`../app/guides/${name}.epub`), build(name));
}
