// Export the renderer's exact four-hole mask as a native overlay asset.
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { loadChristmasTemplate } from '../../fix/image-backend/photobooth-templates.mjs';
const require = createRequire(new URL('../../fix/image-backend/package.json', import.meta.url));
const sharp = require('sharp');

export async function buildNoelOverlay() {
  const template = await loadChristmasTemplate();
  const data = Buffer.from(template.data);
  for (let pixel = 0; pixel < template.mask.length; pixel++) {
    if (template.mask[pixel]) data[pixel * 4 + 3] = 0;
  }
  return sharp(data, { raw: { width: template.spec.canvas.width, height: template.spec.canvas.height, channels: 4 } })
    .png().toBuffer();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const png = await buildNoelOverlay();
  await writeFile(new URL('../assets/mkc_ptb_noel_4.overlay.png', import.meta.url), png);
  console.log('Exported Noel overlay from the production renderer mask.');
}
