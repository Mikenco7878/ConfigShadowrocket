const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('published overlay preserves every decoration pixel and opens exactly the four renderer photo regions', async () => {
  const { loadChristmasTemplate } = await import('../../fix/image-backend/photobooth-templates.mjs');
  const { buildNoelOverlay } = await import('../tools/build-noel-overlay.mjs');
  const sharp = require('../../fix/image-backend/node_modules/sharp');
  const generated = await buildNoelOverlay();
  const asset = fs.readFileSync(path.join(__dirname, '../assets/mkc_ptb_noel_4.overlay.png'));
  assert.deepEqual(asset, generated);
  const template = await loadChristmasTemplate();
  const { data, info } = await sharp(asset).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, template.spec.canvas.width); assert.equal(info.height, template.spec.canvas.height);
  const holes = new Set();
  for (let pixel = 0; pixel < template.mask.length; pixel++) {
    if (template.mask[pixel]) {
      holes.add(template.mask[pixel]); assert.equal(data[pixel * 4 + 3], 0);
    } else assert.equal(data.readUInt32LE(pixel * 4), template.data.readUInt32LE(pixel * 4));
  }
  assert.equal(holes.size, 4);
});
