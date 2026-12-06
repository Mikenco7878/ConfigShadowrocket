import { lookup as dnsLookup } from 'node:dns/promises';
import { get as httpsGet } from 'node:https';
import { isIP } from 'node:net';
import { ImageError, MAX_IMAGE_BYTES } from './pipeline.mjs';

export function isPublicIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

async function withAbort(promise, signal) {
  signal.throwIfAborted();
  let abort;
  try {
    return await Promise.race([promise, new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', abort); }
}

// No original Locket Authorization/Cookie is accepted or forwarded here.
export function createImageUrlLoader({ allowedOrigins = [], timeoutMs = 15000,
  lookup = dnsLookup, get = httpsGet } = {}) {
  if (!Array.isArray(allowedOrigins) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 45000) {
    throw new Error('Invalid image source configuration.');
  }
  const origins = new Set(allowedOrigins.map(value => {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        url.pathname !== '/' || url.port || isIP(url.hostname) || !/^[a-z0-9.-]+$/i.test(url.hostname)) {
      throw new Error('Image source origins must be HTTPS DNS origins on port 443.');
    }
    return url.origin;
  }));

  return async function loadImageUrl(value, { signal } = {}) {
    if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u0020\u007f\\#]/.test(value)) {
      throw new ImageError(400, 'IMAGE_URL_NOT_ALLOWED', 'Image URL is not an approved HTTPS source.');
    }
    let url;
    try { url = new URL(value); } catch {
      throw new ImageError(400, 'IMAGE_URL_NOT_ALLOWED', 'Image URL is not an approved HTTPS source.');
    }
    if (url.protocol !== 'https:' || url.username || url.password || !origins.has(url.origin) || isIP(url.hostname)) {
      throw new ImageError(400, 'IMAGE_URL_NOT_ALLOWED', 'Image URL is not an approved HTTPS source.');
    }
    const deadline = AbortSignal.timeout(timeoutMs);
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const addresses = await withAbort(lookup(url.hostname, { family: 4, all: true }), abort);
      if (!addresses.length || addresses.some(item => item.family !== 4 || !isPublicIPv4(item.address))) {
        throw new ImageError(400, 'IMAGE_URL_NOT_ALLOWED', 'Image source must resolve to public IPv4 addresses.');
      }
      const pinned = addresses[0];
      abort.throwIfAborted();
      return await new Promise((resolve, reject) => {
        let client, incoming, settled = false, size = 0;
        const chunks = [];
        function finish(error, bytes) {
          if (settled) return;
          settled = true;
          if (error) { incoming?.destroy(); client?.destroy(); reject(error); }
          else resolve(bytes);
        }
        client = get(url, { signal: abort, family: 4,
          // Pin the checked address, preventing a second DNS resolution at connect time.
          lookup(hostname, options, callback) {
            if (hostname !== url.hostname) return callback(new Error('Unexpected source hostname.'));
            if (options.all) callback(null, [pinned]);
            else callback(null, pinned.address, pinned.family);
          },
          headers: { accept: 'image/png,image/jpeg,image/webp' }
        }, response => {
          incoming = response;
          response.once('error', error => finish(error));
          response.once('aborted', () => finish(new Error('Image response aborted.')));
          // https.get never follows redirects; reject every 3xx response.
          if (response.statusCode !== 200) return finish(new ImageError(502, 'IMAGE_DOWNLOAD_FAILED', 'Image source did not return HTTP 200.'));
          const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
          if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) {
            return finish(new ImageError(415, 'UNSUPPORTED_IMAGE_SOURCE', 'Image source must return PNG, JPEG or WebP.'));
          }
          if (Number(response.headers['content-length']) > MAX_IMAGE_BYTES) {
            return finish(new ImageError(413, 'IMAGE_TOO_LARGE', 'Image source exceeds the size limit.'));
          }
          response.on('data', chunk => {
            if (settled) return;
            size += chunk.length;
            if (size > MAX_IMAGE_BYTES) return finish(new ImageError(413, 'IMAGE_TOO_LARGE', 'Image source exceeds the size limit.'));
            chunks.push(chunk);
          });
          response.once('end', () => finish(null, Buffer.concat(chunks, size)));
        });
        client.once('error', error => finish(error));
      });
    } catch (error) {
      if (error instanceof ImageError) throw error;
      if (abort.aborted) throw new ImageError(504, 'IMAGE_DOWNLOAD_TIMEOUT', 'Image source download was cancelled or timed out.');
      throw new ImageError(502, 'IMAGE_DOWNLOAD_FAILED', 'Image source could not be downloaded.');
    }
  };
}
