import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const svg = readFileSync('apps/desktop/public/icon.svg', 'utf8');
const iconsDir = 'apps/desktop/src-tauri/icons';

function packIco(entries) {
  const header = Buffer.alloc(6 + entries.length * 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  entries.forEach(({ size, data }, index) => {
    const base = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, base);
    header.writeUInt8(size >= 256 ? 0 : size, base + 1);
    header.writeUInt8(0, base + 2); // palette
    header.writeUInt8(0, base + 3); // reserved
    header.writeUInt16LE(1, base + 4); // planes
    header.writeUInt16LE(32, base + 6); // bpp
    header.writeUInt32LE(data.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...entries.map((entry) => entry.data)]);
}

const browser = await chromium.launch();
try {
  const renderSize = async (size) => {
    const page = await browser.newPage({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    });
    try {
      await page.setContent(
        `<style>html,body{margin:0;padding:0;background:transparent;width:${size}px;height:${size}px;overflow:hidden}svg{width:${size}px;height:${size}px;display:block}</style>${svg}`,
      );
      return await page.screenshot({ omitBackground: true });
    } finally {
      await page.close();
    }
  };

  const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
  const rendered = new Map();
  for (const size of sizes) rendered.set(size, await renderSize(size));

  writeFileSync(`${iconsDir}/32x32.png`, rendered.get(32));
  writeFileSync(`${iconsDir}/128x128.png`, rendered.get(128));
  writeFileSync(`${iconsDir}/128x128@2x.png`, rendered.get(256));
  writeFileSync(`${iconsDir}/icon.png`, rendered.get(512));

  const ico = packIco(
    [16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: rendered.get(size) })),
  );
  writeFileSync(`${iconsDir}/icon.ico`, ico);
  writeFileSync('resources/app.ico', ico);
  console.log('Generated vector-crisp PNG and multi-size ICO icons.');
} finally {
  await browser.close();
}
