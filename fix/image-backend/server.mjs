import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { ImageError, MAX_REQUEST_BYTES, MAX_OUTPUT_BYTES } from './pipeline.mjs';
import { renderPhotoboothTemplate } from './photobooth-templates.mjs';
import { createPhotoboothSessions } from './sessions.mjs';
import { createImageUrlLoader } from './image-url.mjs';

const digest = value => createHash('sha256').update(value).digest();
const TOKEN_PATTERN = /^[A-Za-z0-9_+/=-]{32,128}$/;

function imageClientHint(userAgent) {
  // A caller-controlled UA is only a hint, never proof of native app delivery.
  if (typeof userAgent !== 'string' || !userAgent || userAgent.length > 1024) return 'unknown';
  if (/(?:^|[\s(;])Locket(?:\/|[\s;)]|$)/i.test(userAgent)) return 'locket';
  if (/\b(?:Safari|Chrome|CriOS|Firefox|FxiOS|Edg|EdgiOS|OPR|Opera)\//i.test(userAgent)) return 'browser';
  return 'other';
}

function integer(value, fallback, min, max) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(result) || result < min || result > max) throw new Error('Invalid image backend numeric configuration.');
  return result;
}

async function readBody(request, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw new ImageError(413, 'REQUEST_TOO_LARGE', 'Request exceeds the upload size limit.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
  catch { throw new ImageError(400, 'INVALID_JSON', 'Request body must contain valid JSON.'); }
}

export function createImageServer({ token, timeoutMs = 45000, publicOrigin, sessionOptions,
  imageSourceOrigins = [], imageLoader } = {}) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new Error('IMAGE_API_TOKEN must contain 32-128 base64 or base64url characters.');
  integer(timeoutMs, 45000, 1, 180000);
  const expectedToken = digest(token);
  const loadImageUrl = imageLoader || createImageUrlLoader({ allowedOrigins: imageSourceOrigins });
  const booth = publicOrigin ? createPhotoboothSessions({ ...sessionOptions, publicOrigin, loadImageUrl }) : null;
  let active = 0;
  const server = http.createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      if (response.destroyed) return;
      response.writeHead(status, { 'content-type': type });
      response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    let acquired = false;
    let nativeReturnRoute = false;
    let timer;
    const abort = new AbortController();
    response.once('close', () => { if (!response.writableFinished) abort.abort(new Error('Client disconnected.')); });
    try {
      if (request.method === 'GET' && request.url === '/healthz') {
        send(200, { status: 'ok', active, build: '20261207_m0_m1_23', native_result: true, image_delivery: true });
        return;
      }
      const sessionRoute = /^\/v1\/photobooth\/sessions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/photos)?$/.exec(request.url || '');
      const imageRoute = /^\/v1\/photobooth\/images\/([A-Za-z0-9_-]{43})\.png$/.exec(request.url || '');
      const createSession = request.url === '/v1/photobooth/sessions';
      const nativeResult = /^\/(?:generateFilteredImage|applyFilter)(?:\?[^#]*)?$/.test(request.url || '');
      nativeReturnRoute = nativeResult;
      if (nativeResult) response.setHeader('x-mkc-ptb-result', 'native-v1');
      if (request.url !== '/v1/process-image' && !sessionRoute && !imageRoute && !createSession && !nativeResult) {
        throw new ImageError(404, 'NOT_FOUND', 'Unknown backend endpoint.');
      }
      if (imageRoute) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.setHeader('allow', 'GET, HEAD');
          throw new ImageError(405, 'METHOD_NOT_ALLOWED', 'Use GET for preview images.');
        }
        if (!booth) throw new ImageError(503, 'SESSIONS_NOT_CONFIGURED', 'Set IMAGE_PUBLIC_ORIGIN to enable sessions.');
        // A random 256-bit ticket grants read access until the short session TTL.
        const image = booth.image(imageRoute[1]);
        if (response.destroyed) return;
        response.setHeader('content-length', String(image.length));
        response.writeHead(200, { 'content-type': 'image/png' });
        const completed = booth.beginImageDelivery(imageRoute[1], request.method, imageClientHint(request.headers['user-agent']));
        // 'finish' means bytes were handed to the network, not displayed by iOS.
        response.once('finish', completed);
        response.end(request.method === 'HEAD' ? undefined : image);
        return;
      }
      const authorization = /^Bearer ([A-Za-z0-9_+/=-]{32,128})$/.exec(request.headers.authorization || '');
      if (!authorization || !timingSafeEqual(digest(authorization[1]), expectedToken)) {
        throw new ImageError(401, 'UNAUTHORIZED', 'Valid backend authorization is required.');
      }
      if (sessionRoute || createSession || nativeResult) {
        if (!booth) throw new ImageError(503, 'SESSIONS_NOT_CONFIGURED', 'Set IMAGE_PUBLIC_ORIGIN to enable sessions.');
        if (sessionRoute && !sessionRoute[2] && request.method === 'GET') {
          send(200, booth.get(sessionRoute[1]));
          return;
        }
        if (sessionRoute && !sessionRoute[2] && request.method === 'DELETE') {
          send(200, booth.delete(sessionRoute[1]));
          return;
        }
        if (sessionRoute && !sessionRoute[2]) {
          response.setHeader('allow', 'GET, DELETE');
          throw new ImageError(405, 'METHOD_NOT_ALLOWED', 'Use GET or DELETE for an existing session.');
        }
      }
      if (request.method !== 'POST') {
        response.setHeader('allow', 'POST');
        throw new ImageError(405, 'METHOD_NOT_ALLOWED', 'Use POST for image processing.');
      }
      const contentType = request.headers['content-type'] || '';
      if (!/^application\/json(?:\s*;|$)/i.test(contentType) || request.headers['content-encoding']) {
        throw new ImageError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use uncompressed application/json.');
      }
      if (Number(request.headers['content-length']) > MAX_REQUEST_BYTES) throw new ImageError(413, 'REQUEST_TOO_LARGE', 'Request exceeds the upload size limit.');
      if (nativeResult) {
        // The native return request contains a locator, never a photo or prompt.
        if (Number(request.headers['content-length']) > 4096) throw new ImageError(413, 'REQUEST_TOO_LARGE', 'Result locator exceeds the size limit.');
        const result = booth.nativeResult(await readBody(request, 4096));
        response.setHeader('x-mkc-ptb-received', String(result.received));
        response.setHeader('x-mkc-ptb-profile', result.profile);
        send(200, result.envelope);
        return;
      }
      if (active >= 1) {
        response.setHeader('retry-after', '2');
        throw new ImageError(503, 'SERVER_BUSY', 'Image processing capacity is currently full.');
      }
      active++; acquired = true;
      const payload = await readBody(request, MAX_REQUEST_BYTES);
      timer = setTimeout(() => abort.abort(new DOMException('Processing deadline reached.', 'TimeoutError')), timeoutMs);
      const processingStarted = performance.now();
      if (createSession) {
        send(201, booth.create(payload));
        return;
      }
      if (sessionRoute) {
        const result = await booth.capture(sessionRoute[1], payload, { signal: abort.signal });
        abort.signal.throwIfAborted();
        send(200, result);
        return;
      }
      const output = await renderPhotoboothTemplate(payload, { signal: abort.signal });
      abort.signal.throwIfAborted();
      if (!Buffer.isBuffer(output) || output.length > MAX_OUTPUT_BYTES) throw new Error('Invalid processor output.');
      const processingMs = Math.max(0, Number((performance.now() - processingStarted).toFixed(2)));
      response.setHeader('x-image-processing-ms', String(processingMs));
      send(200, output, 'image/png');
    } catch (error) {
      const failure = abort.signal.aborted && abort.signal.reason?.name === 'TimeoutError'
        ? new ImageError(504, 'PROCESSING_TIMEOUT', 'Image processing timed out.')
        : error instanceof ImageError ? error : new ImageError(500, 'INTERNAL_ERROR', 'Image processing failed.');
      response.setHeader('connection', 'close');
      if (nativeReturnRoute) response.setHeader('x-mkc-ptb-error', failure.code);
      // Do not expose image data, internal exceptions or credentials.
      send(failure.status, { error: { code: failure.code, message: failure.message } });
    } finally {
      clearTimeout(timer);
      if (acquired) active--;
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  server.timeout = timeoutMs + 20000;
  server.keepAliveTimeout = 5000;
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 32;
  server.once('close', () => booth?.close());
  return server;
}
