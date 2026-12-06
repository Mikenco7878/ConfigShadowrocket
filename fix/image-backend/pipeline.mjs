import sharp from 'sharp';

export const MAX_REQUEST_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 12 * 1024 * 1024;
const MAX_INPUT_PIXELS = 24_000_000;
const IMAGE_OPTIONS = { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' };
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

export class ImageError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalid(message) {
  return new ImageError(400, 'INVALID_INPUT', message);
}

export function decodeBase64(value, maxBytes = MAX_IMAGE_BYTES) {
  if (typeof value !== 'string') throw invalid('Image must be a base64 string or PNG/JPEG/WebP data URL.');
  const prefix = /^data:image\/(png|jpeg|webp);base64,/.exec(value);
  const encoded = prefix ? value.slice(prefix[0].length) : value;
  if (!encoded.length || encoded.length > 4 * Math.ceil(maxBytes / 3) ||
      encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw invalid('Image base64 is invalid or exceeds the size limit.');
  }
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length > maxBytes || buffer.toString('base64') !== encoded) {
    throw invalid('Image base64 is invalid or exceeds the size limit.');
  }
  const format = imageFormat(buffer);
  if (!format || (prefix && prefix[1] !== format)) throw invalid('Only PNG, JPEG and WebP image data is accepted.');
  return buffer;
}

function imageFormat(buffer) {
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'jpeg';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export async function inspectImage(buffer) {
  if (!Buffer.isBuffer(buffer) || !imageFormat(buffer)) throw invalid('Invalid raster image.');
  try {
    const metadata = await sharp(buffer, IMAGE_OPTIONS).metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_INPUT_PIXELS ||
        (metadata.pages || 1) !== 1) throw new Error('Unsupported dimensions or animation.');
    return metadata;
  } catch {
    throw invalid('Image is malformed, animated or exceeds 24 megapixels.');
  }
}

export function validateRequest(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(key => !['mode', 'template', 'images'].includes(key))) {
    throw invalid('Only mode, template and images are accepted.');
  }
  if (payload.mode !== 'photobooth') throw invalid('mode must be photobooth.');
  if (!Array.isArray(payload.images) || payload.images.length !== 4) {
    throw invalid('Provide exactly four photos for the Christmas frame.');
  }
  return { images: payload.images.map(image => decodeBase64(image)) };
}
