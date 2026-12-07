// Offline only: summarize a saved JSON response without printing payload values.
const fs = require('node:fs');
const { TextDecoder } = require('node:util');
const MAX_BYTES = 256 * 1024;
const ALLOWED = new Set(('data result error errors status code message details success ' +
  'outputUrl output_url url imageUrl image_url image output output_image outputImage ' +
  'output_image_url outputImageUrl images width height format content_type contentType ' +
  'mimeType mime_type filter_id filterId filter_type type id uid user_id userId ' +
  'token authorization cookie headers auth prompt metadata ' +
  'is_gold is_locked requires_gold unlocked out_of_credits ai_credits').split(' '));
const OPAQUE = new Set(('token authorization cookie headers auth prompt id uid user_id userId ' +
  'metadata message details').split(' '));
const IMAGE = /^(?:outputUrl|output_url|url|imageUrl|image_url|image|output|output_image|outputImage|output_image_url|outputImageUrl)$/;

function imageShape(text) {
  if (!text) return { transport: 'empty' };
  if (/^data:image\//i.test(text)) return { transport: 'image_data_url' };
  let url;
  try { url = new URL(text); } catch (_) { return { transport: 'other_string' }; }
  if (!/^https?:$/.test(url.protocol)) return { transport: 'other_string' };
  const hosts = {
    'api.locketcamera.com': 'locket_api',
    'firebasestorage.googleapis.com': 'firebase_storage',
    'storage.googleapis.com': 'google_storage',
    'mkc-photobooth.onrender.com': 'mkc_backend',
    '160.22.107.180': 'mp_reference'
  };
  const path = url.pathname;
  return {
    transport: url.protocol === 'https:' ? 'https_url' : 'http_url',
    host_class: hosts[url.hostname] || 'other',
    path_class: /^\/v0\/b\/locket-filters\/o\//.test(path) ? 'firebase_filter_object' :
      /^\/v0\/b\/[^/]+\/o\//.test(path) ? 'firebase_other_object' :
      /^\/(?:LocketCloud\/)?ai-filters\//.test(path) ? 'ai_filters' :
      /^\/v1\/photobooth\/images\//.test(path) ? 'mkc_photobooth_image' : 'other',
    extension: /\.png$/i.test(path) ? 'png' : /\.jpe?g$/i.test(path) ? 'jpeg' : /\.webp$/i.test(path) ? 'webp' : 'other',
    has_query: !!url.search
  };
}

function inspect(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('INPUT_TOO_LARGE');
  let parsed;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) { throw new Error('INVALID_JSON'); }
  const fields = [];
  let truncated = false;
  function visit(value, prefix, depth) {
    if (!value || typeof value !== 'object') return;
    if (depth >= 6 || fields.length >= 96) { truncated = true; return; }
    if (Array.isArray(value)) {
      if (value.length) visit(value[0], prefix + '[]', depth + 1);
      if (value.length > 1) truncated = true;
      return;
    }
    const keys = Object.keys(value);
    if (keys.length > 48) truncated = true;
    for (const key of keys.slice(0, 48)) {
      if (fields.length >= 96) { truncated = true; break; }
      const allowed = ALLOWED.has(key), child = value[key];
      const name = (prefix ? prefix + '.' : '') + (allowed ? key : '<other>');
      const field = { name, type: child === null ? 'null' : Array.isArray(child) ? 'array' : typeof child };
      if (allowed && IMAGE.test(key) && typeof child === 'string') Object.assign(field, imageShape(child));
      if (allowed && key === 'status' && Number.isInteger(child) && child >= 100 && child <= 599) field.http_status = child;
      fields.push(field);
      if (allowed && !OPAQUE.has(key)) visit(child, name, depth + 1);
    }
  }
  visit(parsed, '', 0);
  return { schema: 'mkc-native-response-shape-v1',
    root_type: parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed,
    fields, truncated, native_display_verified: false };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('USAGE');
    // Bound the read itself, including files that grow after stat().
    const fd = fs.openSync(process.argv[2], 'r');
    let bytes;
    try {
      bytes = Buffer.alloc(MAX_BYTES + 1);
      const size = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (size > MAX_BYTES) throw new Error('INPUT_TOO_LARGE');
      bytes = bytes.subarray(0, size);
    } finally { fs.closeSync(fd); }
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (_) { throw new Error('INVALID_UTF8'); }
    process.stdout.write(JSON.stringify(inspect(text), null, 2) + '\n');
  } catch (error) {
    const known = ['USAGE', 'INPUT_TOO_LARGE', 'INVALID_JSON', 'INVALID_UTF8'];
    const code = known.includes(error.message) ? error.message : 'READ_FAILED';
    process.stderr.write(code + '\n');
    process.exitCode = 1;
  }
}

module.exports = { inspect };
