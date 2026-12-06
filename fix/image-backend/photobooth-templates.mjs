import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { validateRequest, inspectImage, ImageError } from './pipeline.mjs';

export const CHRISTMAS_TEMPLATE_ID = 'christmas-4';
let christmasTemplate;

// A seeded binary opening keeps thin black decoration outlines out of the photo
// regions. Only the four enclosed holes may change; the source asset stays intact.
function createSlotMask(data, width, height, config) {
  const count = width * height;
  const stride = width + 1;
  const radius = config.opening_radius;
  const dark = new Uint8Array(count);
  const integral = new Uint32Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      dark[pixel] = Math.max(data[pixel * 4], data[pixel * 4 + 1], data[pixel * 4 + 2]) <= config.max_channel ? 1 : 0;
      row += dark[pixel];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row;
    }
  }
  const eroded = pixel => {
    const x = pixel % width, y = Math.floor(pixel / width);
    if (x < radius || y < radius || x >= width - radius || y >= height - radius) return false;
    const left = x - radius, right = x + radius + 1;
    const top = y - radius, bottom = y + radius + 1;
    return integral[bottom * stride + right] - integral[top * stride + right]
      - integral[bottom * stride + left] + integral[top * stride + left] === (2 * radius + 1) ** 2;
  };
  const owners = new Uint8Array(count);
  const queue = new Int32Array(count);
  for (const [index, [x, y]] of config.seeds.entries()) {
    const start = y * width + x;
    if (!eroded(start) || owners[start]) throw new Error('Invalid template photo seed.');
    let head = 0, tail = 0;
    queue[tail++] = start;
    owners[start] = index + 1;
    while (head < tail) {
      const pixel = queue[head++], px = pixel % width, py = Math.floor(pixel / width);
      for (const next of [px > 0 ? pixel - 1 : -1, px < width - 1 ? pixel + 1 : -1,
        py > 0 ? pixel - width : -1, py < height - 1 ? pixel + width : -1]) {
        if (next >= 0 && !owners[next] && eroded(next)) {
          owners[next] = index + 1;
          queue[tail++] = next;
        }
      }
    }
  }
  const mask = owners.slice();
  for (let pixel = 0; pixel < count; pixel++) {
    if (!owners[pixel]) continue;
    const x = pixel % width, y = Math.floor(pixel / width);
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const next = ny * width + nx;
      if (dark[next]) {
        if (mask[next] && mask[next] !== owners[pixel]) throw new Error('Overlapping template holes.');
        mask[next] = owners[pixel];
      }
    }
  }
  const slots = config.seeds.map(() => ({ left: width, top: height, right: 0, bottom: 0, pixels: 0 }));
  for (let pixel = 0; pixel < count; pixel++) {
    if (!mask[pixel]) continue;
    const x = pixel % width, y = Math.floor(pixel / width), slot = slots[mask[pixel] - 1];
    slot.left = Math.min(slot.left, x); slot.right = Math.max(slot.right, x);
    slot.top = Math.min(slot.top, y); slot.bottom = Math.max(slot.bottom, y); slot.pixels++;
  }
  for (const slot of slots) {
    if (slot.pixels < 50000 || slot.left <= 0 || slot.top <= 0 || slot.right >= width - 1 || slot.bottom >= height - 1) {
      throw new Error('Template hole is missing or reaches the canvas edge.');
    }
    slot.width = slot.right - slot.left + 1;
    slot.height = slot.bottom - slot.top + 1;
  }
  return { mask, slots };
}

export async function loadChristmasTemplate() {
  if (!christmasTemplate) christmasTemplate = (async () => {
    const spec = JSON.parse(await readFile(new URL('./assets/frames/christmas-4.template.json', import.meta.url), 'utf8'));
    const image = await readFile(new URL('./assets/frames/christmas-4.png', import.meta.url));
    const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width !== spec.canvas.width || info.height !== spec.canvas.height || spec.photo_count !== 4) {
      throw new Error('Template canvas does not match its manifest.');
    }
    return { spec, data, ...createSlotMask(data, info.width, info.height, spec.mask) };
  })().catch(error => { christmasTemplate = undefined; throw error; });
  return christmasTemplate;
}

export async function renderPhotoboothTemplate(payload, { signal } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ImageError(400, 'INVALID_INPUT', 'Provide a photobooth request object.');
  }
  if (payload.template !== CHRISTMAS_TEMPLATE_ID) {
    throw new ImageError(400, 'UNKNOWN_TEMPLATE', 'Unknown photobooth template.');
  }
  const input = validateRequest(payload);
  signal?.throwIfAborted();
  const { spec, data, mask, slots } = await loadChristmasTemplate();
  const output = Buffer.from(data);
  for (const [index, slot] of slots.entries()) {
    signal?.throwIfAborted();
    await inspectImage(input.images[index]);
    const photo = await sharp(input.images[index], { limitInputPixels: 24_000_000, failOn: 'error' }).rotate()
      .resize(slot.width, slot.height, { fit: 'cover', position: 'centre' }).flatten({ background: '#ffffff' })
      .ensureAlpha().timeout({ seconds: 15 }).raw().toBuffer();
    for (let y = slot.top; y <= slot.bottom; y++) for (let x = slot.left; x <= slot.right; x++) {
      const pixel = y * spec.canvas.width + x;
      if (mask[pixel] !== index + 1) continue;
      const source = ((y - slot.top) * slot.width + x - slot.left) * 4;
      photo.copy(output, pixel * 4, source, source + 4);
    }
  }
  signal?.throwIfAborted();
  return sharp(output, { raw: { ...spec.canvas, channels: 4 } }).timeout({ seconds: 15 }).png().toBuffer();
}
