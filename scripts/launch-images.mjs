// Draws the pictures iOS shows while the app starts, and writes their links into index.html.
// iOS only takes a picture with exactly the size of the screen. Run it after a change to #splash: node scripts/launch-images.mjs
import { readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Width and height in points, pixels per point.
const SCREENS = [
  [466, 678, 3], [669, 951, 3], [951, 669, 3], // iPhone Duo: outer, inner upright, inner sideways
  [375, 667, 2], [414, 896, 2], [375, 812, 3], [390, 844, 3], [393, 852, 3], [402, 874, 3], [414, 896, 3],
  [420, 912, 3], [428, 926, 3], [430, 932, 3], [440, 956, 3],
];
const LOOKS = { light: ['#f6f5f1', '#111'], dark: ['#000', '#ddd'] };

const page = new URL('../app/index.html', import.meta.url);
const folder = new URL('../app/launch/', import.meta.url);
const html = await readFile(page, 'utf8');
const mark = /<svg class="mark"[\s\S]*?<\/svg>/.exec(html)[0];
await rm(folder, { recursive: true, force: true });
await mkdir(folder);

const browser = await chromium.launch();
const links = [];
for (const [width, height, scale] of SCREENS) {
  const view = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  for (const [look, [paper, ink]] of Object.entries(LOOKS)) {
    await view.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:${paper};color:${ink};--paper:${paper}">${mark}`);
    const name = `${width}x${height}@${scale}-${look}.png`;
    await view.screenshot({ path: new URL(name, folder).pathname });
    const side = width > height;
    // Without the height: iOS 27 compares it with a wrong one and then shows black (WebKit bug 326500). Width and scale tell all of these apart.
    links.push(`<link rel="apple-touch-startup-image" href="launch/${name}" media="(device-width: ${width}px) and (-webkit-device-pixel-ratio: ${scale}) and (orientation: ${side ? 'landscape' : 'portrait'}) and (prefers-color-scheme: ${look})">`);
  }
  await view.close();
}
await browser.close();
await writeFile(page, html.replace(/<!-- launch -->[\s\S]*?<!-- \/launch -->/, `<!-- launch -->\n${links.join('\n')}\n<!-- /launch -->`));
