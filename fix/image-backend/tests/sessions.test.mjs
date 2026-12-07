import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createPhotoboothSessions, MKC_TEMPLATE_ID, validatePublicOrigin } from '../sessions.mjs';
import { createImageServer } from '../server.mjs';
import { loadPhotoboothOptions } from '../photobooth.mjs';
import { loadChristmasTemplate } from '../photobooth-templates.mjs';

const colors = ['#e63746', '#35b769', '#347ddd', '#efb52d'];
const photos = await Promise.all(colors.map(background => sharp({ create: {
  width: 80, height: 96, channels: 3, background
} }).png().toBuffer()));
const encoded = photos.map(photo => photo.toString('base64'));
const origin = 'https://preview.example.test';
const token = 'synthetic_test_key_'.repeat(3);

function store(t, options = {}) {
  const sessions = createPhotoboothSessions({ publicOrigin: origin, ...options });
  t.after(() => sessions.close());
  return sessions;
}
const create = sessions => sessions.create({ template_id: MKC_TEMPLATE_ID });
const ticket = url => /\/([A-Za-z0-9_-]{43})\.png$/.exec(url)[1];

test('four separate captures survive preview closes and fill the correct frame slots', async t => {
  const sessions = store(t);
  const initial = create(sessions);
  assert.equal(initial.received, 0);
  assert.equal(initial.preview_url, null);
  let result;
  for (let index = 0; index < 4; index++) {
    result = await sessions.capture(initial.session_id, { image: encoded[index] });
    assert.equal(result.received, index + 1);
    assert.equal(result.next_slot, index < 3 ? index + 2 : null);
    assert.equal(result.status, index < 3 ? 'collecting' : 'complete');
    assert.equal(result.duplicate, false);
    // Closing X performs no backend call. A status read still has the same progress.
    assert.equal(sessions.get(initial.session_id).received, index + 1);
    assert.equal((await sharp(sessions.image(ticket(result.preview_url))).metadata()).width, 1254);
  }
  const output = sessions.image(ticket(result.preview_url));
  const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.height, 1254);
  for (const [index, [x, y]] of [[360, 420], [880, 420], [360, 900], [880, 900]].entries()) {
    assert.deepEqual([...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 3)],
      colors[index].slice(1).match(/../g).map(part => parseInt(part, 16)));
  }
  const template = await loadChristmasTemplate();
  for (let pixel = 0; pixel < template.mask.length; pixel++) {
    if (!template.mask[pixel]) {
      assert.equal(data.readUInt32LE(pixel * 4), template.data.readUInt32LE(pixel * 4), 'frame decoration must remain unchanged');
    }
  }
  const replacement = create(sessions);
  assert.notEqual(replacement.session_id, initial.session_id);
  assert.equal(replacement.received, 0);
});

test('lost responses and duplicate uploads do not advance slots twice', async t => {
  const sessions = store(t, { renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions);
  const first = await sessions.capture(initial.session_id, { image: encoded[0] });
  const replay = await sessions.capture(initial.session_id, { image: encoded[0] });
  assert.equal(replay.received, 1);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.preview_url, first.preview_url);
  const intentionalRepeat = await sessions.capture(initial.session_id, { image: encoded[0], capture_id: 'new-shutter-0002' });
  assert.equal(intentionalRepeat.received, 2);
  await assert.rejects(sessions.capture(initial.session_id, { image: encoded[1], capture_id: 'new-shutter-0002' }),
    error => error.status === 409 && error.code === 'IDEMPOTENCY_CONFLICT');
  assert.equal(sessions.get(initial.session_id).received, 2);
});

test('invalid data, image URLs and unknown fields cannot consume a slot', async t => {
  const sessions = store(t);
  const initial = create(sessions);
  for (const payload of [null, [], {}, { image: 'https://private.invalid/photo.jpg' },
    { image: 'not-base64' }, { image: encoded[0], token: 'PRIVATE' },
    { image: 'data:image/jpeg;base64,' + encoded[0] }, { image: encoded[0], capture_id: '../bad-id' }]) {
    await assert.rejects(sessions.capture(initial.session_id, payload), error => error.status === 400);
    assert.equal(sessions.get(initial.session_id).received, 0);
  }
  assert.throws(() => sessions.create({ template_id: 'unknown' }), error => error.status === 400);
});

test('a final render failure keeps the first three photos and permits a safe retry', async t => {
  let fail = true;
  const sessions = store(t, { renderAcknowledgement: async () => photos[0], render: async () => {
    if (fail) throw new Error('synthetic renderer failure');
    return photos[1];
  } });
  const initial = create(sessions);
  for (let index = 0; index < 3; index++) await sessions.capture(initial.session_id, { image: encoded[index] });
  await assert.rejects(sessions.capture(initial.session_id, { image: encoded[3] }));
  assert.equal(sessions.get(initial.session_id).received, 3);
  fail = false;
  const final = await sessions.capture(initial.session_id, { image: encoded[3] });
  assert.equal(final.received, 4);
  const replay = await sessions.capture(initial.session_id, { image: encoded[3] });
  assert.equal(replay.preview_url, final.preview_url);
  assert.equal(replay.duplicate, true);
  await assert.rejects(sessions.capture(initial.session_id, { image: encoded[0], capture_id: 'fifth-photo' }),
    error => error.code === 'SESSION_COMPLETE');
});

test('a PNG with valid metadata but corrupt compressed pixels is rejected before acknowledgement', async t => {
  const corrupt = Buffer.from(photos[0]);
  const idat = corrupt.indexOf(Buffer.from('IDAT'));
  assert(idat > 0);
  corrupt[idat + 6] ^= 255;
  const sessions = store(t, { renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions);
  await assert.rejects(sessions.capture(initial.session_id, { image: corrupt.toString('base64') }), error => error.status === 400);
  assert.equal(sessions.get(initial.session_id).received, 0);
});

test('concurrent captures do not race for the same slot', async t => {
  let release;
  const sessions = store(t, { renderAcknowledgement: () => new Promise(resolve => { release = resolve; }) });
  const initial = create(sessions);
  const pending = sessions.capture(initial.session_id, { image: encoded[0] });
  await assert.rejects(sessions.capture(initial.session_id, { image: encoded[1] }), error => error.code === 'SESSION_BUSY');
  while (!release) await new Promise(resolve => setImmediate(resolve));
  release(photos[0]);
  assert.equal((await pending).received, 1);
});

test('TTL and explicit deletion remove both original photos and preview tickets', async t => {
  let clock = 1_000;
  const sessions = store(t, { now: () => clock, ttlMs: 1_000, renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions);
  const first = await sessions.capture(initial.session_id, { image: encoded[0] });
  assert(sessions.stats().stored_bytes > 0);
  clock += 1_001;
  assert.throws(() => sessions.get(initial.session_id), error => error.code === 'SESSION_NOT_FOUND');
  assert.throws(() => sessions.image(ticket(first.preview_url)), error => error.code === 'IMAGE_NOT_FOUND');
  assert.deepEqual(sessions.stats(), { sessions: 0, images: 0, stored_bytes: 0 });
  const next = create(sessions);
  const photo = await sessions.capture(next.session_id, { image: encoded[0] });
  sessions.delete(next.session_id);
  assert.throws(() => sessions.image(ticket(photo.preview_url)), error => error.status === 404);
  assert.equal(sessions.stats().stored_bytes, 0);
});

test('aborted, expired or over-budget work does not commit progress', async t => {
  const sessions = store(t, { maxSessions: 1, maxBytes: photos[0].length + 1,
    renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions);
  assert.throws(() => create(sessions), error => error.code === 'SESSION_CAPACITY');
  await assert.rejects(sessions.capture(initial.session_id, { image: encoded[0] }), error => error.code === 'SESSION_MEMORY_LIMIT');
  assert.equal(sessions.get(initial.session_id).received, 0);
  assert.equal(sessions.stats().stored_bytes, 0);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(sessions.capture(initial.session_id, { image: encoded[0] }, { signal: abort.signal }));
  assert.equal(sessions.get(initial.session_id).received, 0);
  let clock = 10;
  const expiring = store(t, { now: () => clock, ttlMs: 100, renderAcknowledgement: async () => {
    clock += 101; return photos[0];
  } });
  const pending = create(expiring);
  await assert.rejects(expiring.capture(pending.session_id, { image: encoded[0] }), error => error.code === 'SESSION_EXPIRED');
  assert.equal(expiring.stats().stored_bytes, 0);
});

test('session origins reject credentials, public HTTP and request-controlled paths', () => {
  for (const value of ['http://public.example.test', 'https://u:p@example.test', 'https://example.test/path',
    'https://example.test/?token=PRIVATE', 'ftp://example.test', 'not-a-url']) assert.throws(() => validatePublicOrigin(value));
  assert.equal(validatePublicOrigin('http://192.168.1.8:8788'), 'http://192.168.1.8:8788');
  assert.equal(validatePublicOrigin(origin), origin);
});

async function httpServer(t, options = {}) {
  const server = createImageServer({ token, publicOrigin: origin, ...options });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (pathname, body, method = body === undefined ? 'GET' : 'POST', authorized = true) => fetch(base + pathname, {
    method, headers: { ...(authorized ? { authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { base, request };
}

test('HTTP session API requires auth, returns PNG previews and keeps the legacy four-photo API', async t => {
  const { request } = await httpServer(t);
  const health = await request('/healthz');
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.build, '20261207_m0_m1_28');
  assert.equal(healthBody.native_redirect, true);
  assert.equal(healthBody.native_result, true);
  assert.equal(healthBody.image_delivery, true);
  const unauthorized = await request('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID }, 'POST', false);
  assert.equal(unauthorized.status, 401);
  const response = await request('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID });
  assert.equal(response.status, 201);
  const initial = await response.json();
  let result;
  for (let index = 0; index < 4; index++) {
    const capture = await request('/v1/photobooth/sessions/' + initial.session_id + '/photos', { image: encoded[index] });
    assert.equal(capture.status, 200);
    result = await capture.json();
    assert.equal(result.received, index + 1);
  }
  const png = await request(new URL(result.preview_url).pathname, undefined, 'GET', false);
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(png.headers.get('cache-control'), 'no-store');
  const sessionOutput = Buffer.from(await png.arrayBuffer());
  const legacy = await request('/v1/process-image', { mode: 'photobooth', template: 'christmas-4', images: encoded });
  assert.equal(legacy.status, 200);
  assert.deepEqual(Buffer.from(await legacy.arrayBuffer()), sessionOutput);
  const status = await request('/v1/photobooth/sessions/' + initial.session_id);
  assert.equal((await status.json()).status, 'complete');
  assert.equal((await request('/v1/photobooth/sessions/' + initial.session_id, undefined, 'DELETE')).status, 200);
  assert.equal((await request(new URL(result.preview_url).pathname, undefined, 'GET', false)).status, 404);
});

test('HTTP input failures preserve state and do not leak images or credentials', async t => {
  const { request, base } = await httpServer(t);
  const initial = await (await request('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID })).json();
  const pathname = '/v1/photobooth/sessions/' + initial.session_id + '/photos';
  const failure = await request(pathname, { image: 'PRIVATE_NOT_IMAGE' });
  assert.equal(failure.status, 400);
  assert(!(await failure.text()).includes('PRIVATE'));
  const broken = await fetch(base + pathname, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{PRIVATE' });
  assert.equal(broken.status, 400);
  assert(!(await broken.text()).includes('PRIVATE'));
  const status = await request('/v1/photobooth/sessions/' + initial.session_id);
  assert.equal((await status.json()).received, 0);
  assert.equal((await request('/v1/photobooth/sessions/../photos', {})).status, 404);
  assert.equal((await request('/v1/process-image', undefined)).status, 405);
  assert.equal((await request('/v1/photobooth/sessions/' + initial.session_id, {})).status, 405);
  const { request: disabled } = await httpServer(t, { publicOrigin: undefined });
  assert.equal((await disabled('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID })).status, 503);
});

test('Render options use PORT, external HTTPS origin and generated base64 secrets', async t => {
  const standardBase64 = Buffer.alloc(32, 251).toString('base64');
  const options = loadPhotoboothOptions({ RENDER: 'true', PORT: '10000', IMAGE_PORT: '8788',
    IMAGE_API_TOKEN: standardBase64, RENDER_EXTERNAL_URL: 'https://mkc-test.onrender.com' });
  assert.equal(options.host, '0.0.0.0');
  assert.equal(options.port, 10000);
  assert.equal(options.publicOrigin, 'https://mkc-test.onrender.com');
  const { base } = await httpServer(t, { token: standardBase64 });
  const response = await fetch(base + '/v1/photobooth/sessions', { method: 'POST',
    headers: { authorization: 'Bearer ' + standardBase64, 'content-type': 'application/json' },
    body: JSON.stringify({ template_id: MKC_TEMPLATE_ID }) });
  assert.equal(response.status, 201);
  assert.throws(() => loadPhotoboothOptions({ PORT: 'bad' }));
  assert.equal(loadPhotoboothOptions({}).host, '127.0.0.1');
  assert.deepEqual(loadPhotoboothOptions({ IMAGE_SOURCE_ORIGINS: '' }).imageSourceOrigins, []);
  assert.deepEqual(loadPhotoboothOptions({}).imageSourceOrigins, ['https://firebasestorage.googleapis.com', 'https://storage.googleapis.com']);
});

test('URL captures preserve four slots and retry receipts without re-downloading accepted photos', async t => {
  let downloads = 0;
  const sessions = store(t, { loadImageUrl: async value => { downloads++; return photos[Number(new URL(value).searchParams.get('slot'))]; },
    renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions);
  let final;
  for (let index = 0; index < 4; index++) {
    final = await sessions.capture(initial.session_id, { image_url: 'https://images.example.test/photo?slot=' + index });
    assert.equal(final.received, index + 1);
  }
  const replay = await sessions.capture(initial.session_id, { image_url: 'https://images.example.test/photo?slot=3' });
  assert.equal(replay.preview_url, final.preview_url);
  assert.equal(replay.duplicate, true);
  assert.equal(downloads, 4);
  await assert.rejects(sessions.capture(initial.session_id, { image_url: 'https://images.example.test/new' }), error => error.code === 'SESSION_COMPLETE');
  assert.equal(downloads, 4);
});

test('source download errors and ambiguous input cannot consume a session slot', async t => {
  const sessions = store(t, { loadImageUrl: async () => { throw new Error('synthetic download failure'); } });
  const initial = create(sessions);
  await assert.rejects(sessions.capture(initial.session_id, { image_url: 'https://images.example.test/photo' }));
  await assert.rejects(sessions.capture(initial.session_id, { image: encoded[0], image_url: 'https://images.example.test/photo' }), error => error.code === 'INVALID_INPUT');
  assert.equal(sessions.get(initial.session_id).received, 0);
  const { request } = await httpServer(t);
  const created = await (await request('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID })).json();
  const rejected = await request('/v1/photobooth/sessions/' + created.session_id + '/photos', { image_url: 'https://not-approved.invalid/photo' });
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).error.code, 'IMAGE_URL_NOT_ALLOWED');
});

test('native results bind each ticket to its accepted slot and replay without changing session data', async t => {
  const sessions = store(t, { renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions);
  const locator = { session_id: initial.session_id, received: 1, ticket: 'a'.repeat(43) };
  assert.throws(() => sessions.nativeResult(locator), error => error.code === 'RESULT_NOT_FOUND');
  let first;
  for (let index = 0; index < 4; index++) {
    const receipt = await sessions.capture(initial.session_id, { image: encoded[index] });
    const input = { session_id: initial.session_id, received: index + 1, ticket: ticket(receipt.preview_url) };
    if (!first) first = input;
    const before = sessions.stats(), status = sessions.get(initial.session_id);
    for (const profile of ['legacy', 'minimal']) {
      const result = sessions.nativeResult({ ...input, profile });
      assert.equal(result.received, index + 1);
      assert.equal(result.profile, profile);
      if (profile === 'minimal') assert.deepEqual(result.envelope, { result: { data: { output_url: receipt.preview_url } } });
      else {
        const urls = Object.fromEntries(['outputUrl', 'output_url', 'imageUrl', 'image_url', 'url'].map(key => [key, receipt.preview_url]));
        assert.deepEqual(result.envelope, { result: { ...urls, status: 200, data: { ...urls } } });
      }
      assert.deepEqual(sessions.stats(), before);
      assert.deepEqual(sessions.get(initial.session_id), status);
    }
  }
  assert.equal(sessions.nativeResult(first).received, 1);
  assert.equal(sessions.get(initial.session_id).received, 4);
  const foreign = create(sessions), before = sessions.stats();
  for (const payload of [null, [], {}, { ...first, received: 0 }, { ...first, received: '1' },
    { ...first, profile: 'PRIVATE' }, { ...first, session_id: '../PRIVATE' },
    { ...first, ticket: 'PRIVATE' }, { ...first, image: encoded[0] }]) {
    assert.throws(() => sessions.nativeResult(payload), error => error.code === 'INVALID_INPUT');
  }
  for (const payload of [{ ...first, session_id: foreign.session_id }, { ...first, received: 2 },
    { ...first, ticket: 'a'.repeat(43) }]) {
    assert.throws(() => sessions.nativeResult(payload), error => error.code === 'RESULT_NOT_FOUND');
  }
  assert.deepEqual(sessions.stats(), before);
  sessions.delete(initial.session_id);
  assert.throws(() => sessions.nativeResult(first), error => error.code === 'SESSION_NOT_FOUND');
});

test('native result capabilities expire with their source session', async t => {
  let clock = 1_000;
  const sessions = store(t, { now: () => clock, ttlMs: 1_000, renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions), receipt = await sessions.capture(initial.session_id, { image: encoded[0] });
  const input = { session_id: initial.session_id, received: 1, ticket: ticket(receipt.preview_url) };
  assert.equal(sessions.nativeResult(input).received, 1);
  clock += 1_001;
  assert.throws(() => sessions.nativeResult(input), error => error.code === 'SESSION_NOT_FOUND');
  assert.deepEqual(sessions.stats(), { sessions: 0, images: 0, stored_bytes: 0 });
});

test('native POST endpoints deliver actual accepted PNG URLs with owner auth and no second capture', async t => {
  const { request } = await httpServer(t, { sessionOptions: { renderAcknowledgement: async () => photos[0] } });
  const initial = await (await request('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID })).json();
  const sessionPath = '/v1/photobooth/sessions/' + initial.session_id;
  const receipt = await (await request(sessionPath + '/photos', { image: encoded[0] })).json();
  const input = { session_id: initial.session_id, received: 1, ticket: ticket(receipt.preview_url) };
  for (const endpoint of ['/generateFilteredImage', '/applyFilter?test=1']) {
    for (const profile of ['legacy', 'minimal']) {
      const response = await request(endpoint, { ...input, profile });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-mkc-ptb-result'), 'native-v1');
      assert.equal(response.headers.get('x-mkc-ptb-received'), '1');
      assert.equal(response.headers.get('x-mkc-ptb-profile'), profile);
      const body = await response.json();
      assert.equal(body.result.data.output_url, receipt.preview_url);
      const png = await request(new URL(body.result.data.output_url).pathname, undefined, 'GET', false);
      assert.equal(png.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await png.arrayBuffer()), photos[0]);
      assert.equal((await (await request(sessionPath)).json()).received, 1);
    }
  }
  const unauthorized = await request('/generateFilteredImage', input, 'POST', false);
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('x-mkc-ptb-result'), 'native-v1');
  assert.equal(unauthorized.headers.get('x-mkc-ptb-error'), 'UNAUTHORIZED');
  assert(!(await unauthorized.text()).includes(token));
});

test('native POST rejects malformed locators and unsupported deployments without consuming slots', async t => {
  const { request, base } = await httpServer(t);
  const initial = await (await request('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID })).json();
  const input = { session_id: initial.session_id, received: 1, ticket: 'a'.repeat(43) };
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const cases = [
    [await request('/generateFilteredImage', input), 404, 'RESULT_NOT_FOUND'],
    [await request('/generateFilteredImage', { ...input, image_url: 'PRIVATE' }), 400, 'INVALID_INPUT'],
    [await request('/generateFilteredImage'), 405, 'METHOD_NOT_ALLOWED'],
    [await fetch(base + '/generateFilteredImage', { method: 'POST', headers, body: '{PRIVATE' }), 400, 'INVALID_JSON'],
    [await fetch(base + '/generateFilteredImage', { method: 'POST', headers, body: ' '.repeat(4097) }), 413, 'REQUEST_TOO_LARGE'],
    [await fetch(base + '/generateFilteredImage', { method: 'POST', headers: { ...headers, 'content-type': 'text/plain' }, body: 'PRIVATE' }), 415, 'UNSUPPORTED_MEDIA_TYPE']
  ];
  for (const [response, status, code] of cases) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('x-mkc-ptb-error'), code);
    const text = await response.text();
    assert.equal(JSON.parse(text).error.code, code);
    assert(!text.includes('PRIVATE'));
    assert(!text.includes(token));
  }
  assert.equal((await (await request('/v1/photobooth/sessions/' + initial.session_id)).json()).received, 0);
  const { request: disabled } = await httpServer(t, { publicOrigin: undefined });
  const response = await disabled('/applyFilter', input);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'SESSIONS_NOT_CONFIGURED');
});

test('image delivery is per-slot, copied in snapshots and independent of buffer or result reads', async t => {
  const sessions = store(t, { renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions);
  assert.deepEqual(initial.image_delivery, []);
  const first = await sessions.capture(initial.session_id, { image: encoded[0] });
  const second = await sessions.capture(initial.session_id, { image: encoded[1] });
  const firstTicket = ticket(first.preview_url), secondTicket = ticket(second.preview_url);
  const before = sessions.stats();
  sessions.image(firstTicket);
  sessions.nativeResult({ session_id: initial.session_id, received: 1, ticket: firstTicket });
  assert.deepEqual(sessions.get(initial.session_id).image_delivery.map(value => value.get_started), [0, 0]);
  const completed = sessions.beginImageDelivery(firstTicket, 'GET', 'locket');
  let observed = sessions.get(initial.session_id).image_delivery;
  assert.equal(observed[0].get_started, 1); assert.equal(observed[0].get_completed, 0);
  assert.equal(observed[0].last_client, 'locket');
  assert.equal(observed[1].get_started, 0);
  assert(Number.isFinite(Date.parse(observed[0].last_requested_at)));
  completed(); completed();
  sessions.beginImageDelivery(secondTicket, 'HEAD', 'browser')();
  observed = sessions.get(initial.session_id).image_delivery;
  assert.equal(observed[0].get_completed, 1);
  assert.equal(observed[1].get_started, 0);
  assert.equal(observed[1].head_started, 1); assert.equal(observed[1].head_completed, 1);
  assert.equal(observed[1].last_client, 'browser');
  observed[0].get_started = 999; observed.push({ received: 3 });
  assert.equal(sessions.get(initial.session_id).image_delivery[0].get_started, 1);
  assert.equal(sessions.get(initial.session_id).image_delivery.length, 2);
  assert.equal(sessions.get(initial.session_id).received, 2);
  assert.deepEqual(sessions.stats(), before);
  assert.deepEqual(Object.keys(observed[1]).sort(), ['received', 'get_started', 'get_completed', 'head_started',
    'head_completed', 'last_client', 'last_requested_at'].sort());
});

test('image delivery bounds counters and ignores unsupported clients, expired tickets and repeated completion', async t => {
  let clock = 1_000;
  const sessions = store(t, { now: () => clock, ttlMs: 1_000, renderAcknowledgement: async () => photos[0] });
  const initial = create(sessions), first = await sessions.capture(initial.session_id, { image: encoded[0] });
  const imageTicket = ticket(first.preview_url);
  for (const method of ['GET', 'HEAD']) for (let index = 0; index < 1005; index++) {
    const completed = sessions.beginImageDelivery(imageTicket, method, 'PRIVATE_UNSAFE_CLIENT');
    completed(); completed();
  }
  const observed = sessions.get(initial.session_id).image_delivery[0];
  assert.equal(observed.get_started, 999); assert.equal(observed.get_completed, 999);
  assert.equal(observed.head_started, 999); assert.equal(observed.head_completed, 999);
  assert.equal(observed.last_client, 'unknown');
  assert.equal(observed.last_requested_at, new Date(clock).toISOString());
  assert(!JSON.stringify(observed).includes('PRIVATE'));
  sessions.beginImageDelivery(imageTicket, 'POST', 'browser')();
  sessions.beginImageDelivery('missing', 'GET', 'browser')();
  assert.deepEqual(sessions.get(initial.session_id).image_delivery[0], observed);
  const pending = sessions.beginImageDelivery(imageTicket, 'HEAD', 'other');
  clock += 1001;
  pending();
  sessions.beginImageDelivery(imageTicket, 'GET', 'locket')();
  assert.throws(() => sessions.get(initial.session_id), error => error.code === 'SESSION_NOT_FOUND');
  assert.deepEqual(sessions.stats(), { sessions: 0, images: 0, stored_bytes: 0 });
});

test('late delivery completion after deleting or closing a session cannot resurrect metadata', async t => {
  for (const action of ['delete', 'close']) {
    const sessions = store(t, { renderAcknowledgement: async () => photos[0] });
    const initial = create(sessions), receipt = await sessions.capture(initial.session_id, { image: encoded[0] });
    const complete = sessions.beginImageDelivery(ticket(receipt.preview_url), 'GET', 'locket');
    if (action === 'delete') sessions.delete(initial.session_id);
    else sessions.close();
    complete(); complete();
    assert.deepEqual(sessions.stats(), { sessions: 0, images: 0, stored_bytes: 0 });
  }
});

test('HTTP delivery metadata separates actual GET and HEAD image responses and remains private', async t => {
  const { request, base } = await httpServer(t, { sessionOptions: { renderAcknowledgement: async () => photos[0] } });
  const initial = await (await request('/v1/photobooth/sessions', { template_id: MKC_TEMPLATE_ID })).json();
  const sessionPath = '/v1/photobooth/sessions/' + initial.session_id;
  const receipt = await (await request(sessionPath + '/photos', { image: encoded[0] })).json();
  const imagePath = new URL(receipt.preview_url).pathname;
  const locator = { session_id: initial.session_id, received: 1, ticket: ticket(receipt.preview_url) };
  await (await request('/generateFilteredImage', locator)).json();
  const read = async () => (await (await request(sessionPath)).json()).image_delivery;
  assert.equal((await read())[0].get_started, 0);
  const denied = await request(sessionPath, undefined, 'GET', false);
  assert.equal(denied.status, 401);
  assert(!(await denied.text()).includes('image_delivery'));
  const png = await fetch(base + imagePath, { headers: { 'user-agent': 'Locket/TEST CFNetwork/1.0' } });
  assert.equal(png.status, 200); assert.deepEqual(Buffer.from(await png.arrayBuffer()), photos[0]);
  let observed = (await read())[0];
  assert.equal(observed.get_started, 1); assert.equal(observed.get_completed, 1);
  assert.equal(observed.last_client, 'locket');
  const head = await fetch(base + imagePath, { method: 'HEAD', headers: { 'user-agent': 'Mozilla/5.0 Version/17.0 Safari/605.1.15' } });
  assert.equal(head.status, 200); assert.equal((await head.arrayBuffer()).byteLength, 0);
  observed = (await read())[0];
  assert.equal(observed.head_started, 1); assert.equal(observed.head_completed, 1);
  assert.equal(observed.get_started, 1); assert.equal(observed.get_completed, 1);
  assert.equal(observed.last_client, 'browser');
  for (const [agent, expected] of [['PRIVATE_RAW_UA', 'other'], ['', 'unknown'],
    ['Locket/' + 'PRIVATE'.repeat(180), 'unknown'], ['notLocket/1.0', 'other']]) {
    const response = await fetch(base + imagePath, { headers: { 'user-agent': agent } });
    assert.equal(response.status, 200); await response.arrayBuffer();
    const metadata = await read();
    assert.equal(metadata[0].last_client, expected);
    assert(!JSON.stringify(metadata).includes('PRIVATE'));
  }
  const before = await read();
  assert.equal((await request(imagePath, {}, 'POST', false)).status, 405);
  assert.equal((await request('/v1/photobooth/images/' + 'a'.repeat(43) + '.png', undefined, 'GET', false)).status, 404);
  await (await request('/generateFilteredImage', locator)).json();
  assert.deepEqual(await read(), before);
  assert.equal((await (await request(sessionPath)).json()).received, 1);
  await request(sessionPath, undefined, 'DELETE');
  assert.equal((await request(imagePath, undefined, 'GET', false)).status, 404);
});
