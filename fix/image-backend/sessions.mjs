import { createHash, randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { decodeBase64, inspectImage, ImageError, MAX_OUTPUT_BYTES } from './pipeline.mjs';
import { renderPhotoboothTemplate } from './photobooth-templates.mjs';

export const MKC_TEMPLATE_ID = 'mkc_ptb_noel_4';
const MAX_DELIVERY_COUNT = 999;

function record(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

export function validatePublicOrigin(value) {
  const url = new URL(value);
  const privateHost = /^(?:localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && privateHost))) {
    throw new Error('IMAGE_PUBLIC_ORIGIN must be an HTTPS origin or a private HTTP development origin.');
  }
  return url.origin;
}

async function acknowledgement(received) {
  // Fixed text only. No user input is interpolated into SVG.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1254" height="1254">' +
    '<rect width="1254" height="1254" rx="80" fill="#eef7ff"/>' +
    '<circle cx="627" cy="365" r="130" fill="#2b9348"/>' +
    '<path d="M560 365l48 48 90-105" fill="none" stroke="white" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<g font-family="Arial,DejaVu Sans,sans-serif" text-anchor="middle" fill="#1456a0">' +
    '<text x="627" y="620" font-size="78" font-weight="bold">ĐÃ NHẬN ẢNH ' + received + '/4</text>' +
    '<text x="627" y="760" font-size="48">Bấm X để chụp ảnh tiếp theo</text>' +
    '<text x="627" y="875" font-size="38">Giữ nguyên filter Noel 4 ảnh</text>' +
    '</g></svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

// One authenticated private backend. Session IDs and image tickets are random;
// closing the native preview never deletes an active session.
export function createPhotoboothSessions({ publicOrigin, ttlMs = 15 * 60_000, maxSessions = 16,
  maxBytes = 64 * 1024 * 1024, now = Date.now, render = renderPhotoboothTemplate,
  renderAcknowledgement = acknowledgement, loadImageUrl } = {}) {
  const origin = validatePublicOrigin(publicOrigin);
  for (const value of [ttlMs, maxSessions, maxBytes]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid session resource limit.');
  }
  const sessions = new Map(), images = new Map();
  let storedBytes = 0, closed = false;

  function remove(id) {
    const session = sessions.get(id);
    if (!session) return;
    storedBytes -= session.photoBytes;
    for (const ticket of session.tickets) {
      const preview = images.get(ticket);
      if (preview) storedBytes -= preview.buffer.length;
      images.delete(ticket);
    }
    sessions.delete(id);
  }

  function prune() {
    for (const [id, session] of sessions) if (session.expiresAt <= now() && !session.busy) remove(id);
  }
  const cleanup = setInterval(prune, Math.min(ttlMs, 30_000));
  cleanup.unref();

  function find(id) {
    if (closed) throw new ImageError(503, 'SESSION_SERVICE_CLOSED', 'The session service is closed.');
    prune();
    const session = sessions.get(id);
    if (!session || session.expiresAt <= now()) throw new ImageError(404, 'SESSION_NOT_FOUND', 'The photo session has expired or does not exist.');
    return session;
  }

  function snapshot(session) {
    return {
      session_id: session.id, template_id: MKC_TEMPLATE_ID,
      status: session.received === 4 ? 'complete' : 'collecting',
      received: session.received, total: 4,
      next_slot: session.received < 4 ? session.received + 1 : null,
      preview_url: session.previewUrl,
      image_delivery: session.deliveries.map(delivery => ({ ...delivery })),
      expires_at: new Date(session.expiresAt).toISOString()
    };
  }

  return {
    create(payload) {
      if (closed) throw new ImageError(503, 'SESSION_SERVICE_CLOSED', 'The session service is closed.');
      if (!record(payload, ['template_id']) || payload.template_id !== MKC_TEMPLATE_ID) {
        throw new ImageError(400, 'UNKNOWN_TEMPLATE', 'Use the Noel 4 ảnh template.');
      }
      prune();
      if (sessions.size >= maxSessions) throw new ImageError(503, 'SESSION_CAPACITY', 'The session limit has been reached.');
      const session = { id: randomUUID(), expiresAt: now() + ttlMs, received: 0,
        photos: [], photoBytes: 0, captures: new Map(), tickets: [], deliveries: [], previewUrl: null, busy: false };
      sessions.set(session.id, session);
      return snapshot(session);
    },

    get(id) { return snapshot(find(id)); },

    nativeResult(payload) {
      if (!record(payload, ['session_id', 'received', 'ticket', 'profile']) ||
          typeof payload.session_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(payload.session_id) ||
          !Number.isInteger(payload.received) || payload.received < 1 || payload.received > 4 ||
          typeof payload.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.ticket) ||
          (payload.profile !== undefined && !['legacy', 'minimal'].includes(payload.profile))) {
        throw new ImageError(400, 'INVALID_INPUT', 'Provide an accepted session, slot and result ticket.');
      }
      const session = find(payload.session_id);
      if (session.tickets[payload.received - 1] !== payload.ticket || !images.has(payload.ticket)) {
        throw new ImageError(404, 'RESULT_NOT_FOUND', 'The accepted result was not found in this session.');
      }
      // Read only: a result replay cannot advance progress or generate an image.
      const profile = payload.profile || 'legacy';
      const url = origin + '/v1/photobooth/images/' + payload.ticket + '.png';
      const urls = { outputUrl: url, output_url: url, imageUrl: url, image_url: url, url };
      const envelope = profile === 'minimal' ? { result: { data: { output_url: url } } }
        : { result: { ...urls, status: 200, data: { ...urls } } };
      return { received: payload.received, profile, envelope };
    },

    redirectedResult(ticket, profile = 'legacy') {
      if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket) || !['legacy', 'minimal'].includes(profile)) {
        throw new ImageError(400, 'INVALID_INPUT', 'Provide an accepted result ticket and profile.');
      }
      prune();
      const preview = images.get(ticket);
      if (!preview || preview.expiresAt <= now()) throw new ImageError(404, 'RESULT_NOT_FOUND', 'The result has expired or does not exist.');
      const session = find(preview.sessionId);
      const received = session.tickets.indexOf(ticket) + 1;
      if (received < 1) throw new ImageError(404, 'RESULT_NOT_FOUND', 'The accepted result was not found.');
      const url = origin + '/v1/photobooth/images/' + ticket + '.png';
      const urls = { outputUrl: url, output_url: url, imageUrl: url, image_url: url, url };
      // Common verified reference fields for ACK and fourth-capture responses. Unknown metadata
      // is not fabricated. This does not change the older authenticated locator API.
      const envelope = profile === 'minimal' ? { result: { data: { output_url: url } } }
        : { result: { ...urls, status: 200, data: { ...urls, status: 200 } } };
      return { received, profile, envelope };
    },

    async capture(id, payload, { signal } = {}) {
      const session = find(id);
      if (!record(payload, ['image', 'image_url', 'capture_id']) ||
          (typeof payload.image === 'string') === (typeof payload.image_url === 'string') ||
          (payload.image !== undefined && typeof payload.image !== 'string') ||
          (payload.image_url !== undefined && typeof payload.image_url !== 'string') ||
          (payload.capture_id !== undefined && (typeof payload.capture_id !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(payload.capture_id)))) {
        throw new ImageError(400, 'INVALID_INPUT', 'Provide exactly one image or image_url and an optional capture_id.');
      }
      if (session.busy) throw new ImageError(409, 'SESSION_BUSY', 'Another capture is being processed.');
      session.busy = true;
      try {
        signal?.throwIfAborted();
        const sourceHash = typeof payload.image_url === 'string'
          ? createHash('sha256').update(payload.image_url).digest('hex') : null;
        if (sourceHash) {
          const cachedKey = payload.capture_id === undefined ? 'url:' + sourceHash : 'capture:' + payload.capture_id;
          const cached = session.captures.get(cachedKey);
          if (cached && cached.sourceHash === sourceHash) return { ...cached.result, duplicate: true };
          if (session.received === 4) throw new ImageError(409, 'SESSION_COMPLETE', 'Create a new session for another frame.');
          if (typeof loadImageUrl !== 'function') throw new ImageError(400, 'IMAGE_URL_NOT_ALLOWED', 'Image URL sources are not configured.');
        }
        const image = sourceHash ? await loadImageUrl(payload.image_url, { signal }) : decodeBase64(payload.image);
        signal?.throwIfAborted();
        const hash = createHash('sha256').update(image).digest('hex');
        const key = payload.capture_id === undefined ? 'image:' + hash : 'capture:' + payload.capture_id;
        const previous = session.captures.get(key);
        if (previous) {
          if (previous.hash !== hash) throw new ImageError(409, 'IDEMPOTENCY_CONFLICT', 'The capture_id was already used for a different image.');
          return { ...previous.result, duplicate: true };
        }
        if (session.received === 4) throw new ImageError(409, 'SESSION_COMPLETE', 'Create a new session for another frame.');
        if (storedBytes + image.length > maxBytes) throw new ImageError(503, 'SESSION_MEMORY_LIMIT', 'The session storage limit has been reached.');
        const received = session.received + 1;
        let output;
        if (received < 4) {
          await inspectImage(image);
          // Metadata alone can accept a file whose compressed pixels are corrupt.
          try {
            await sharp(image, { limitInputPixels: 24_000_000, failOn: 'error' })
              .resize(1, 1).timeout({ seconds: 15 }).raw().toBuffer();
          } catch {
            throw new ImageError(400, 'INVALID_INPUT', 'Image pixel data is malformed.');
          }
          signal?.throwIfAborted();
          output = await renderAcknowledgement(received);
        } else {
          output = await render({ mode: 'photobooth', template: 'christmas-4',
            images: [...session.photos, image].map(photo => photo.toString('base64')) }, { signal });
        }
        signal?.throwIfAborted();
        if (closed || session.expiresAt <= now()) throw new ImageError(410, 'SESSION_EXPIRED', 'The photo session expired during processing.');
        if (!Buffer.isBuffer(output) || output.length > MAX_OUTPUT_BYTES || output.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
          throw new Error('Invalid session renderer output.');
        }
        const addedBytes = output.length + (received < 4 ? image.length : -session.photoBytes);
        if (storedBytes + addedBytes > maxBytes) throw new ImageError(503, 'SESSION_MEMORY_LIMIT', 'The session storage limit has been reached.');
        // Commit progress only after validation/rendering succeeds. A retry returns
        // the same ticket and slot, including when the HTTP response was lost.
        const ticket = randomBytes(32).toString('base64url');
        const delivery = { received, get_started: 0, get_completed: 0, head_started: 0, head_completed: 0,
          last_client: 'unknown', last_requested_at: null };
        images.set(ticket, { buffer: output, sessionId: id, expiresAt: session.expiresAt, delivery });
        session.tickets.push(ticket);
        session.deliveries.push(delivery);
        session.previewUrl = origin + '/v1/photobooth/images/' + ticket + '.png';
        session.received = received;
        storedBytes += addedBytes;
        if (received < 4) { session.photos.push(image); session.photoBytes += image.length; }
        else { session.photos = []; session.photoBytes = 0; }
        const result = { ...snapshot(session), duplicate: false };
        const capture = { hash, result, sourceHash };
        session.captures.set(key, capture);
        if (sourceHash && payload.capture_id === undefined) session.captures.set('url:' + sourceHash, capture);
        return result;
      } finally { session.busy = false; prune(); }
    },

    delete(id) {
      const session = find(id);
      if (session.busy) throw new ImageError(409, 'SESSION_BUSY', 'Another capture is being processed.');
      remove(id);
      return { deleted: true };
    },

    image(ticket) {
      prune();
      const preview = images.get(ticket);
      if (!preview || preview.expiresAt <= now()) throw new ImageError(404, 'IMAGE_NOT_FOUND', 'The image has expired or does not exist.');
      return preview.buffer;
    },

    // Only the HTTP image route invokes this after selecting an HTTP 200.
    // A direct buffer read, result POST or session read never counts as delivery.
    beginImageDelivery(ticket, method, clientHint) {
      if (closed || !['GET', 'HEAD'].includes(method)) return () => {};
      const preview = images.get(ticket);
      if (!preview || preview.expiresAt <= now()) return () => {};
      const delivery = preview.delivery;
      const started = method === 'GET' ? 'get_started' : 'head_started';
      const completedKey = method === 'GET' ? 'get_completed' : 'head_completed';
      delivery[started] = Math.min(MAX_DELIVERY_COUNT, delivery[started] + 1);
      delivery.last_client = ['locket', 'browser', 'other', 'unknown'].includes(clientHint) ? clientHint : 'unknown';
      delivery.last_requested_at = new Date(now()).toISOString();
      let completed = false;
      return () => {
        if (completed) return;
        completed = true;
        if (closed || images.get(ticket) !== preview || preview.expiresAt <= now()) return;
        delivery[completedKey] = Math.min(MAX_DELIVERY_COUNT, delivery[completedKey] + 1);
      };
    },

    stats() { prune(); return { sessions: sessions.size, images: images.size, stored_bytes: storedBytes }; },
    close() { closed = true; clearInterval(cleanup); sessions.clear(); images.clear(); storedBytes = 0; }
  };
}
