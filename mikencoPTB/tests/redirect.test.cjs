const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const own = 'https://mkc-photobooth.onrender.com';
const configKey = 'MKC_PTB_BACKEND_CONFIG_V1', routeKey = 'MKC_PTB_IMAGE_ROUTES_V1';
const returnKey = 'MKC_PTB_LAST_RETURN_V1';
const template = 'mkc_ptb_noel_4';
const key = 'synthetic_redirect_test_key_'.repeat(2);
const config = { enabled: true, backend_origin: own, backend_token: key,
  filter_path: ['data', 'filter_id'], image_path: ['data', 'image_url'], allow_image_url: true,
  response_profile: 'legacy', response_template: { result: { data: { output_url: '$MKC_PREVIEW_URL' } } } };
const read = file => fs.readFileSync(path.join(__dirname, '../scripts', file), 'utf8');
const source = read('ptb_image_bridge.js'), guard = read('ptb_result_request.js'), observer = read('ptb_native_return.js');

function run(script, request, values, extra = {}) {
  const results = [], logs = [];
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  vm.runInNewContext(script, { $request: request,
    $persistentStore: { read: name => values.get(name), write: (value, name) => { values.set(name, value); return true; } },
    $done: value => { results.push(JSON.parse(JSON.stringify(value))); finish(); },
    console: { log: line => logs.push(line) }, ...extra }, { timeout: 1000 });
  return { results, logs, done };
}

test('native redirect integration returns ACKs and composite through real HTTP without recapturing or forwarding native credentials', async t => {
  const { createImageServer } = await import('../../fix/image-backend/server.mjs');
  const sharp = require('../../fix/image-backend/node_modules/sharp');
  const photos = await Promise.all(['red', 'green', 'blue', 'yellow'].map(background =>
    sharp({ create: { width: 24, height: 24, channels: 3, background } }).png().toBuffer()));
  const inputs = new Map(photos.map((photo, index) => ['https://images.example.test/photo-' + index, photo]));
  const server = createImageServer({ token: key, publicOrigin: own, imageLoader: async address => {
    assert(inputs.has(address)); return inputs.get(address);
  } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const local = 'http://127.0.0.1:' + server.address().port;
  const values = new Map([[configKey, JSON.stringify(config)]]), calls = [];
  const post = (options, callback) => {
    calls.push(options);
    assert(!JSON.stringify(options).includes('PRIVATE_'));
    fetch(local + new URL(options.url).pathname, { method: 'POST', headers: options.headers, body: options.body })
      .then(async response => callback(null, { status: response.status, headers: Object.fromEntries(response.headers) }, await response.text()))
      .catch(callback);
  };
  let firstResultUrl, lastImage;
  for (let index = 0; index < 4; index++) {
    const original = { url: 'https://api.locketcamera.com/generateFilteredImage', method: 'POST',
      headers: { 'User-Agent': 'Locket/TEST', 'Content-Type': 'application/json', Accept: '*/*',
        Authorization: 'Bearer PRIVATE_NATIVE_AUTH', Cookie: 'PRIVATE_NATIVE_COOKIE' },
      body: JSON.stringify({ data: { filter_id: template, image_url: 'https://images.example.test/photo-' + index,
        prompt: 'PRIVATE_PROMPT', account: 'PRIVATE_ACCOUNT' } }) };
    const beforeCalls = calls.length;
    const result = run(source, original, values, { $httpClient: { post } });
    await result.done;
    assert.equal(result.results.length, 1);
    const redirect = result.results[0].response;
    assert.equal(redirect.status, 307); assert.equal(redirect.body, '');
    assert.equal(calls.length - beforeCalls, index === 0 ? 2 : 1);
    assert.equal(JSON.parse(values.get(returnKey)).state, 'awaiting_native_redirect');
    assert.equal(JSON.parse(values.get(returnKey)).http_status, 307);
    assert(!JSON.stringify(result.logs).includes('PRIVATE_'));
    assert(!JSON.stringify(result.logs).includes(redirect.headers.Location));
    const target = new URL(redirect.headers.Location);
    assert.equal(target.origin, own); assert.equal(target.search, '?profile=legacy&protocol=json');
    if (!firstResultUrl) firstResultUrl = target;

    // Exercise the 307 destination hook without allowing it to read old headers/body.
    const incoming = { url: target.href, method: 'POST',
      get headers() { throw Error('PRIVATE_HEADERS_MUST_NOT_BE_READ'); },
      get body() { throw Error('PRIVATE_BODY_MUST_NOT_BE_READ'); } };
    const cleaned = run(guard, incoming, values, { $httpClient: { post() { assert.fail('No network in guard'); } } });
    await cleaned.done;
    assert.equal(cleaned.results.length, 1);
    const sanitized = cleaned.results[0];
    assert.equal(sanitized.body, '{}');
    assert.deepEqual(Object.keys(sanitized.headers).sort(), ['Accept', 'Content-Length', 'Content-Type', 'Host']);
    assert(!JSON.stringify(sanitized).includes(key));
    const response = await fetch(local + target.pathname + target.search, {
      method: 'POST', headers: sanitized.headers, body: sanitized.body
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-mkc-ptb-received'), String(index + 1));
    const payload = await response.json();
    assert.deepEqual(Object.keys(payload), ['result']);
    assert.equal(payload.result.status, 200); assert.equal(payload.result.data.status, 200);
    const url = payload.result.data.output_url;
    assert.equal(new URL(url).origin, own);
    for (const name of ['outputUrl', 'output_url', 'url', 'imageUrl', 'image_url']) {
      assert.equal(payload.result[name], url); assert.equal(payload.result.data[name], url);
    }
    const observed = run(observer, { url: target.href, method: 'POST' }, values, { $response: {
      status: response.status, headers: Object.fromEntries(response.headers),
      get body() { assert.fail('Observer must not parse the body'); }
    } });
    await observed.done;
    const telemetry = JSON.parse(values.get(returnKey));
    assert.equal(telemetry.state, 'backend_response'); assert.equal(telemetry.observer_seen, true);
    assert.equal(telemetry.transport, 'http_redirect'); assert.equal(telemetry.response_protocol, 'json');
    assert.equal(telemetry.received, index + 1);

    const session = JSON.parse(values.get('MKC_PTB_ACTIVE_SESSION_V1'));
    const progressUrl = local + '/v1/photobooth/sessions/' + session.session_id;
    const headers = { Authorization: 'Bearer ' + key };
    const progress = await (await fetch(progressUrl, { headers })).json();
    assert.equal(progress.received, index + 1);
    assert.equal(progress.image_delivery[index].get_started, 0);
    // An independent simulated client, not proof of real iPhone display.
    const imageResponse = await fetch(local + new URL(url).pathname, { headers: { 'User-Agent': 'Locket/TEST' } });
    assert.equal(imageResponse.status, 200);
    lastImage = Buffer.from(await imageResponse.arrayBuffer());
    assert.equal(lastImage.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal((await sharp(lastImage).metadata()).width, 1254);
    const after = await (await fetch(progressUrl, { headers })).json();
    assert.equal(after.image_delivery[index].get_completed, 1);
    const replay = await fetch(local + target.pathname + target.search, { method: 'POST', headers: sanitized.headers, body: '{}' });
    assert.equal((await replay.json()).result.data.output_url, url);
    assert.equal((await (await fetch(progressUrl, { headers })).json()).received, index + 1);
  }
  assert.equal(calls.filter(call => call.url.endsWith('/photos')).length, 4);
  assert.equal(calls.filter(call => call.url.endsWith('/sessions')).length, 1);
  assert.equal(calls.filter(call => call.url.endsWith('/generateFilteredImage')).length, 0);
  const first = await fetch(local + firstResultUrl.pathname + firstResultUrl.search);
  assert.equal(first.headers.get('x-mkc-ptb-received'), '1');
  const streaming = await fetch(local + firstResultUrl.pathname + '?profile=minimal&protocol=sse');
  assert.equal(streaming.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert(JSON.parse((await streaming.text()).slice(6)).result.data.output_url);
  for (const [options, status] of [
    [{ method: 'POST', headers: { Authorization: 'Bearer PRIVATE_AUTH' }, body: '{}' }, 400],
    [{ method: 'POST', headers: { Cookie: 'PRIVATE_COOKIE' }, body: '{}' }, 400],
    [{ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"image_url":"PRIVATE"}' }, 400],
    [{ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(1025) }, 413],
    [{ method: 'DELETE' }, 405]
  ]) {
    const rejected = await fetch(local + firstResultUrl.pathname + firstResultUrl.search, options);
    assert.equal(rejected.status, status); assert(!(await rejected.text()).includes('PRIVATE'));
  }
  const missing = await fetch(local + firstResultUrl.pathname.replace(/[^/]+\.json$/, 'z'.repeat(43) + '.json') + firstResultUrl.search);
  assert.equal(missing.status, 404);
  const invalidQuery = await fetch(local + firstResultUrl.pathname + firstResultUrl.search + '&token=PRIVATE');
  assert.equal(invalidQuery.status, 404); assert(!(await invalidQuery.text()).includes('PRIVATE'));
});

test('redirect guard fails closed for invalid configuration or expired tickets and leaves unrelated requests alone', async () => {
  const ticket = 'a'.repeat(43);
  const target = own + '/v1/photobooth/results/' + ticket + '.json?profile=legacy&protocol=json';
  const route = { ticket, received: 1, expires_at: Date.now() + 60000 };
  for (const [rawConfig, routes, method] of [
    [null, [route], 'POST'], ['{PRIVATE', [route], 'POST'], [config, [], 'POST'],
    [config, [{ ...route, expires_at: Date.now() - 1 }], 'POST'],
    [config, [{ ...route, received: 5 }], 'POST'], [config, [route], 'DELETE']
  ]) {
    const values = new Map([[configKey, typeof rawConfig === 'string' ? rawConfig : JSON.stringify(rawConfig)], [routeKey, JSON.stringify(routes)]]);
    const r = run(guard, { url: target, method }, values); await r.done;
    assert.equal(r.results.length, 1); assert.equal(r.results[0].response.status, 503);
    assert.equal(JSON.parse(values.get(returnKey)).state, 'redirect_guard_error');
  }
  for (const url of [target.replace('onrender.com', 'onrender.com.evil'), target + '&extra=PRIVATE',
    target.replace('https:', 'http:'), own + '/v1/photobooth/sessions/PRIVATE']) {
    const r = run(guard, { url, method: 'POST' }, new Map()); await r.done;
    assert.deepEqual(r.results, [{}]);
  }
});

test('new result capability expires with its session and never changes progress', async t => {
  const { createPhotoboothSessions } = await import('../../fix/image-backend/sessions.mjs');
  const sharp = require('../../fix/image-backend/node_modules/sharp');
  const photo = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  let now = Date.now();
  const sessions = createPhotoboothSessions({ publicOrigin: own, now: () => now, ttlMs: 1000,
    renderAcknowledgement: async () => photo });
  t.after(() => sessions.close());
  const initial = sessions.create({ template_id: template });
  const accepted = await sessions.capture(initial.session_id, { image: photo.toString('base64') });
  const ticket = /\/([A-Za-z0-9_-]{43})\.png$/.exec(accepted.preview_url)[1];
  const before = sessions.get(initial.session_id);
  assert.equal(sessions.redirectedResult(ticket).envelope.result.data.status, 200);
  assert.deepEqual(sessions.get(initial.session_id), before);
  now += 1001;
  assert.throws(() => sessions.redirectedResult(ticket), error => error.code === 'RESULT_NOT_FOUND');
});

test('native result module regex and observer cover exactly the redirect destination', async () => {
  const text = fs.readFileSync(path.join(__dirname, '../modules/ptb_backend.module'), 'utf8');
  assert(text.includes('AND,((DOMAIN,mkc-photobooth.onrender.com),(PROTOCOL,UDP)),REJECT'));
  assert(!text.includes('AND,((PROTOCOL,UDP),(DEST-PORT,443)),REJECT'));
  const url = own + '/v1/photobooth/results/' + 'a'.repeat(43) + '.json?profile=legacy&protocol=json';
  const lines = text.split(/\r?\n/).filter(line => /^mkc_ptb_(?:result_request|native_return) =/.test(line));
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const regex = new RegExp(/pattern=(.*?),requires-body=/.exec(line)[1]);
    assert(regex.test(url)); assert(regex.test(url.replace('profile=legacy&protocol=json', 'profile=minimal&protocol=sse')));
    for (const invalid of [url + '&extra=x', url + '#fragment', url.replace('onrender.com', 'onrender.com.evil'),
      url.replace('https:', 'http:'), url.replace('.json?', '.png?'), url.replace('a'.repeat(43), 'a'.repeat(42))]) assert(!regex.test(invalid));
  }
  const values = new Map([[returnKey, JSON.stringify({ state: 'awaiting_native_redirect', transport: 'http_redirect', recorded_at: new Date().toISOString() })]]);
  const before = values.get(returnKey);
  const r = run(observer, { url: 'https://api.locketcamera.com/generateFilteredImage', method: 'POST' }, values,
    { $response: { status: 307, headers: {} } });
  await r.done; assert.equal(values.get(returnKey), before);
});

test('redirect mode negotiates protocol and reports old backend or storage failures before redirecting', async () => {
  const ticket = 'a'.repeat(43), sid = '12345678-abcd-4000-8000-123456789abc';
  for (const mode of ['json', 'sse', 'old_backend', 'storage_error']) {
    const values = new Map([[configKey, JSON.stringify(config)]]);
    let calls = 0;
    const input = { url: 'https://api.locketcamera.com/generateFilteredImage', method: 'POST',
      headers: { 'User-Agent': 'Locket/TEST', 'Content-Type': 'application/json', Accept: mode === 'sse' ? 'text/event-stream' : '*/*' },
      body: JSON.stringify({ data: { filter_id: template, image_url: 'c3ludGhldGlj' } }) };
    const extra = { $httpClient: { post: (options, callback) => {
      calls++;
      callback(null, { status: calls === 1 ? 201 : 200 }, JSON.stringify(calls === 1 ? {
        session_id: sid, template_id: template, expires_at: new Date(Date.now() + 60000).toISOString()
      } : { session_id: sid, template_id: template, received: 1, total: 4, status: 'collecting',
        preview_url: own + '/v1/photobooth/images/' + ticket + '.png',
        ...(mode === 'old_backend' ? {} : { native_result_url: own + '/v1/photobooth/results/' + ticket + '.json' }) }));
    } } };
    if (mode === 'storage_error') extra.$persistentStore = { read: name => values.get(name), write: (value, name) => {
      if (name === routeKey) throw Error('PRIVATE_STORAGE'); values.set(name, value); return true;
    } };
    const r = run(source, input, values, extra); await r.done;
    assert.equal(calls, 2); assert.equal(r.results.length, 1);
    assert(!r.logs.join('').includes('PRIVATE'));
    if (mode === 'old_backend' || mode === 'storage_error') {
      assert.equal(r.results[0].response.status, 503);
      assert.equal(r.results[0].response.headers.Location, undefined);
      assert.equal(JSON.parse(values.get('MKC_PTB_LAST_BRIDGE_V1')).state,
        mode === 'old_backend' ? 'backend_update_required' : 'native_return_storage_failed');
    } else {
      assert.equal(r.results[0].response.status, 307);
      assert(r.results[0].response.headers.Location.endsWith('&protocol=' + mode));
    }
  }
});
