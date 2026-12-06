const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_image_bridge.js'), 'utf8');
const configKey = 'MKC_PTB_BACKEND_CONFIG_V1', sessionKey = 'MKC_PTB_ACTIVE_SESSION_V1';
const id = 'mkc_ptb_noel_4';
const sessionId = '12345678-abcd-4000-8000-123456789abc';
const origin = 'https://backend.example.test';
const ticket = 'a'.repeat(43);
// Synthetic test profile only. This does not establish Locket's native schema.
const profile = {
  enabled: true, backend_origin: origin, backend_token: 'synthetic_backend_key_'.repeat(2),
  filter_path: ['data', 'filterId'], image_path: ['data', 'image'],
  response_template: { result: { imageUrl: '$MKC_PREVIEW_URL', count: '$MKC_RECEIVED' } }
};
const request = (image = 'c3ludGhldGlj', filterId = id) => ({
  url: 'https://api.locketcamera.com/generateFilteredImage', method: 'POST',
  headers: { 'User-Agent': 'Locket/TEST', 'Content-Type': 'application/json', Authorization: 'PRIVATE_LOCKET_TOKEN', Cookie: 'PRIVATE_COOKIE' },
  body: JSON.stringify({ data: { filterId, image, unknown: 'PRIVATE_EXTRA' } })
});
function receipt(received = 1, sid = sessionId) {
  return { session_id: sid, template_id: id, received, total: 4,
    status: received === 4 ? 'complete' : 'collecting', preview_url: origin + '/v1/photobooth/images/' + ticket + '.png' };
}

function execute({ input = request(), config = profile, values = new Map(), post, extra = {}, argument } = {}) {
  if (config !== undefined) values.set(configKey, typeof config === 'string' ? config : JSON.stringify(config));
  const calls = [], results = [], logs = [];
  let resolve;
  const done = new Promise(value => { resolve = value; });
  const context = {
    $request: input, $argument: argument,
    $persistentStore: { read: key => values.get(key), write: (value, key) => { values.set(key, value); return true; } },
    $httpClient: { post: (options, callback) => { calls.push(options); if (post) post(options, callback, calls.length); } },
    $done: value => { results.push(JSON.parse(JSON.stringify(value))); resolve(); },
    console: { log: value => logs.push(value) }, ...extra
  };
  vm.runInNewContext(source, context, { timeout: 1000 });
  return { calls, results, logs, done, values };
}

test('unconfigured bridge and other filters pass through without network or persistence', async () => {
  for (const options of [{ config: null }, { config: '{PRIVATE_BAD_CONFIG' }, { input: request(undefined, 'okay_wig') },
    { input: { ...request(), body: '{PRIVATE_BAD_JSON' } },
    { input: { ...request(), body: new Uint8Array([255, 0]) } },
    { input: { ...request(), url: 'https://api.locketcamera.com/getUser' } },
    { input: { ...request(), headers: { 'Content-Type': 'application/json', 'User-Agent': 'Other/TEST' } } }]) {
    const result = execute(options);
    await result.done;
    assert.deepEqual(result.results, [{}]);
    assert.equal(result.calls.length, 0);
    assert(!result.values.has(sessionKey));
    assert(!result.logs.join('').includes('PRIVATE'));
  }
});

test('bridge only sends photo data and its own credential, then maps the configured envelope', async () => {
  const result = execute({ post: (options, callback, index) => {
    callback(null, { status: index === 1 ? 201 : 200 }, JSON.stringify(index === 1 ? {
      session_id: sessionId, template_id: id, expires_at: new Date(Date.now() + 600000).toISOString()
    } : receipt()));
  } });
  await result.done;
  assert.equal(result.results.length, 1);
  assert.equal(result.calls.length, 2);
  assert.deepEqual(JSON.parse(result.calls[0].body), { template_id: id });
  assert.deepEqual(JSON.parse(result.calls[1].body), { image: 'c3ludGhldGlj' });
  for (const call of result.calls) {
    assert.deepEqual(Object.keys(call.headers).sort(), ['Authorization', 'Content-Type']);
    assert.equal(call.headers.Authorization, 'Bearer ' + profile.backend_token);
    assert(!JSON.stringify(call).includes('PRIVATE_'));
  }
  assert.equal(JSON.parse(result.results[0].response.body).result.imageUrl, receipt().preview_url);
  assert.equal(JSON.parse(result.values.get(sessionKey)).session_id, sessionId);
  for (const secret of ['PRIVATE_', profile.backend_token, sessionId, receipt().preview_url, 'c3ludGhldGlj']) assert(!result.logs.join('').includes(secret));
});

test('closing native preview preserves the active session across script runs', async () => {
  const values = new Map([[sessionKey, JSON.stringify({ origin, template_id: id, session_id: sessionId,
    expires_at: new Date(Date.now() + 600000).toISOString() })]]);
  const result = execute({ values, post: (options, callback) => callback(null, { status: 200 }, JSON.stringify(receipt(2))) });
  await result.done;
  assert.equal(result.calls.length, 1);
  assert(result.calls[0].url.endsWith('/' + sessionId + '/photos'));
  assert.equal(JSON.parse(result.results[0].response.body).result.count, 2);
});

test('unsupported transport and selected backend failures never fall through to native generation', async () => {
  const unsupported = execute({ input: request('https://private.invalid/photo.jpg?token=PRIVATE') });
  await unsupported.done;
  assert.equal(unsupported.results[0].response.status, 503);
  assert.equal(unsupported.calls.length, 0);
  const failed = execute({ post: (options, callback) => callback(new Error('PRIVATE_HTTP_FAILURE')) });
  await failed.done;
  assert.equal(failed.results[0].response.status, 503);
  assert(!failed.logs.join('').includes('PRIVATE'));
});

test('watchdog and late callbacks still call done exactly once', async () => {
  let timeout, callback;
  const result = execute({ post: (options, cb) => { callback = cb; }, extra: {
    setTimeout: fn => { timeout = fn; return 1; }, clearTimeout: () => {}
  } });
  timeout();
  await result.done;
  callback(null, { status: 201 }, JSON.stringify({ session_id: sessionId, template_id: id, expires_at: new Date(Date.now() + 60000).toISOString() }));
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].response.status, 503);
  assert.equal(result.calls.length, 1);
});

test('a private encoded argument is accepted but invalid response URLs and unsafe profiles are rejected', async () => {
  const result = execute({ config: null, argument: encodeURIComponent(JSON.stringify(profile)),
    post: (options, callback, index) => callback(null, { status: index === 1 ? 201 : 200 }, JSON.stringify(index === 1 ? {
      session_id: sessionId, template_id: id, expires_at: new Date(Date.now() + 600000).toISOString()
    } : { ...receipt(), preview_url: 'https://third-party.invalid/PRIVATE.png' })) });
  await result.done;
  assert.equal(result.results[0].response.status, 503);
  for (const config of [{ ...profile, filter_path: ['__proto__', 'x'] }, { ...profile, backend_origin: 'http://public.invalid' },
    { ...profile, response_template: {} }, { ...profile, backend_origin: origin + '/path' }]) {
    const invalid = execute({ config }); await invalid.done;
    assert.deepEqual(invalid.results, [{}]); assert.equal(invalid.calls.length, 0);
  }
});

test('bridge and real backend complete four captures, replay the fourth and start another frame', async t => {
  const { createImageServer } = await import('../../fix/image-backend/server.mjs');
  const sharp = require('../../fix/image-backend/node_modules/sharp');
  const server = createImageServer({ token: profile.backend_token, publicOrigin: origin });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const local = 'http://127.0.0.1:' + server.address().port;
  const values = new Map(), allCalls = [];
  const images = await Promise.all(['red', 'green', 'blue', 'yellow', 'purple'].map(background =>
    sharp({ create: { width: 32, height: 32, channels: 3, background } }).png().toBuffer()));
  const post = (options, callback) => {
    allCalls.push(options.url);
    fetch(local + new URL(options.url).pathname, { method: 'POST', headers: options.headers, body: options.body })
      .then(async response => callback(null, { status: response.status }, await response.text()))
      .catch(error => callback(error));
  };
  let fourth;
  for (let index = 0; index < 4; index++) {
    const result = execute({ values, input: request(images[index].toString('base64')), post });
    await result.done;
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].response.status, 200);
    const envelope = JSON.parse(result.results[0].response.body);
    assert.equal(envelope.result.count, index + 1);
    if (index === 3) fourth = envelope.result.imageUrl;
  }
  const replay = execute({ values, input: request(images[3].toString('base64')), post });
  await replay.done;
  assert.equal(JSON.parse(replay.results[0].response.body).result.imageUrl, fourth);
  assert.equal(allCalls.filter(url => url.endsWith('/sessions')).length, 1);
  const next = execute({ values, input: request(images[4].toString('base64')), post });
  await next.done;
  assert.equal(JSON.parse(next.results[0].response.body).result.count, 1);
  assert.equal(allCalls.filter(url => url.endsWith('/sessions')).length, 2);
  const preview = await fetch(local + new URL(fourth).pathname);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).width, 1254);
});

test('observed URL request fields route four photos through the real backend with no native credentials', async t => {
  const { createImageServer } = await import('../../fix/image-backend/server.mjs');
  const sharp = require('../../fix/image-backend/node_modules/sharp');
  const images = await Promise.all(['red', 'green', 'blue', 'yellow'].map(background =>
    sharp({ create: { width: 32, height: 32, channels: 3, background } }).png().toBuffer()));
  const server = createImageServer({ token: profile.backend_token, publicOrigin: origin,
    imageLoader: async url => images[Number(new URL(url).searchParams.get('slot'))] });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const local = 'http://127.0.0.1:' + server.address().port;
  const values = new Map();
  const config = { ...profile, filter_path: ['data', 'filter_id'], image_path: ['data', 'image_url'], allow_image_url: true };
  let final;
  const calls = [];
  const post = (options, callback) => {
    calls.push(options);
    fetch(local + new URL(options.url).pathname, { method: 'POST', headers: options.headers, body: options.body })
      .then(async response => callback(null, { status: response.status }, await response.text())).catch(error => callback(error));
  };
  for (let index = 0; index < 4; index++) {
    const input = request();
    input.body = JSON.stringify({ data: { filter_id: id, image_url: 'https://images.example.test/photo?slot=' + index,
      prompt: id, private_metadata: { token: 'PRIVATE_NATIVE_TOKEN' } } });
    const result = execute({ values, config, input, post });
    await result.done;
    assert.equal(result.results[0].response.status, 200);
    final = JSON.parse(result.results[0].response.body);
    assert.equal(final.result.count, index + 1);
  }
  const png = await fetch(local + new URL(final.result.imageUrl).pathname);
  assert.equal((await sharp(Buffer.from(await png.arrayBuffer())).metadata()).width, 1254);
  for (const call of calls.filter(call => call.url.endsWith('/photos'))) {
    assert.deepEqual(Object.keys(JSON.parse(call.body)), ['image_url']);
    assert(!JSON.stringify(call).includes('PRIVATE_NATIVE_TOKEN'));
    assert.equal(call.headers.Authorization, 'Bearer ' + profile.backend_token);
  }
});

test('a backend 401 is labeled separately and never rewritten as a successful image', async () => {
  const result = execute({ post: (options, callback) => callback(null, { status: 401 }, JSON.stringify({
    error: { code: 'UNAUTHORIZED', message: 'PRIVATE_SERVER_MESSAGE' }
  })) });
  await result.done;
  assert.equal(result.results[0].response.status, 503);
  const label = JSON.parse(result.logs[0].slice('[MKC-PTB-BRIDGE] '.length));
  assert.equal(label.backend_http_status, 401);
  assert.equal(label.backend_error_code, 'UNAUTHORIZED');
  assert(!result.logs.join('').includes('PRIVATE'));
});

test('an observed unconfigured MKC capture stops locally instead of reaching the native generator', async () => {
  const input = request();
  input.body = JSON.stringify({ data: { filter_id: id, image_url: 'https://images.example.test/photo' } });
  const result = execute({ input, config: null });
  await result.done;
  assert.equal(result.results[0].response.status, 503);
  assert.equal(result.calls.length, 0);
  assert.equal(JSON.parse(result.logs[0].slice('[MKC-PTB-BRIDGE] '.length)).state, 'configuration_missing');
});

test('transport failures persist only a fixed error class and the current backend phase', async () => {
  for (const [message, expected] of [
    ['The request timed out PRIVATE_NATIVE', 'timeout'], ['NSURLErrorDomain Code=-1001 PRIVATE_NATIVE', 'timeout'],
    ['Could not resolve host PRIVATE_NATIVE', 'dns'], ['Code=-1003 PRIVATE_NATIVE', 'dns'],
    ['TLS certificate failure PRIVATE_NATIVE', 'tls'], ['Code=-1202 PRIVATE_NATIVE', 'tls'],
    ['Device offline PRIVATE_NATIVE', 'offline'], ['Code=-1009 PRIVATE_NATIVE', 'offline'],
    ['Unknown connection failure PRIVATE_NATIVE', 'network_error']
  ]) {
    const result = execute({ post: (options, callback) => callback(new Error(message)) });
    await result.done;
    const snapshot = JSON.parse(result.values.get('MKC_PTB_LAST_BRIDGE_V1'));
    assert.equal(snapshot.state, 'backend_transport_error');
    assert.equal(snapshot.phase, 'create_session');
    assert.equal(snapshot.transport_error, expected);
    assert.equal(snapshot.backend_http_status, null);
    assert.equal(snapshot.response_body_kind, 'missing');
    assert(Number.isFinite(Date.parse(snapshot.recorded_at)));
    assert(!JSON.stringify(snapshot).includes('PRIVATE'));
    assert(!JSON.stringify(snapshot).includes(profile.backend_token));
    assert(!result.logs.join('').includes('PRIVATE'));
  }
});

test('bounded byte JSON and status lines are accepted without losing response status metadata', async () => {
  const result = execute({ post: (options, callback, index) => {
    const text = JSON.stringify(index === 1 ? { session_id: sessionId, template_id: id,
      expires_at: new Date(Date.now() + 60000).toISOString() } : receipt());
    const bytes = Uint8Array.from(Buffer.from(text));
    callback(null, { status: index === 1 ? 'HTTP/1.1 201 Created' : 'HTTP/1.1 200 OK' }, index === 1 ? bytes : bytes.buffer);
  } });
  await result.done;
  assert.equal(result.results[0].response.status, 200);
  const snapshot = JSON.parse(result.values.get('MKC_PTB_LAST_BRIDGE_V1'));
  assert.equal(snapshot.state, 'captured');
  assert.equal(snapshot.phase, 'capture');
  assert.equal(snapshot.backend_http_status, 200);
  assert.equal(snapshot.response_body_kind, 'arraybuffer');
  assert.equal(snapshot.received, 1);
});

test('missing response, unsupported body and invalid JSON have separate safe outcomes', async () => {
  for (const [response, data, state, status] of [
    [null, '', 'backend_response_missing', null],
    [{ status: 502 }, { private: 'PRIVATE_VALUE' }, 'backend_body_unsupported', 502],
    [{ status: 502 }, 'PRIVATE_INVALID_JSON', 'backend_invalid_json', 502],
    [{ status: 502 }, 'x'.repeat(16385), 'backend_body_unsupported', 502]
  ]) {
    const result = execute({ post: (options, callback) => callback(null, response, data) });
    await result.done;
    assert.equal(result.results[0].response.status, 503);
    const snapshot = JSON.parse(result.values.get('MKC_PTB_LAST_BRIDGE_V1'));
    assert.equal(snapshot.state, state);
    assert.equal(snapshot.backend_http_status, status);
    assert(!JSON.stringify(snapshot).includes('PRIVATE'));
  }
});

test('diagnostic storage failures cannot break a capture and actual session read-back is required', async () => {
  for (const loseSession of [false, true]) {
    const values = new Map();
    const result = execute({ values, extra: { $persistentStore: {
      read: key => values.get(key), write: (value, key) => {
        if (key === 'MKC_PTB_LAST_BRIDGE_V1') throw new Error('PRIVATE_DIAGNOSTIC_FAILURE');
        if (!(loseSession && key === sessionKey)) values.set(key, value);
        return false;
      }
    } }, post: (options, callback, index) => callback(null, { status: index === 1 ? 201 : 200 }, JSON.stringify(index === 1 ? {
      session_id: sessionId, template_id: id, expires_at: new Date(Date.now() + 60000).toISOString()
    } : receipt())) });
    await result.done;
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].response.status, loseSession ? 503 : 200);
    assert.equal(result.calls.length, loseSession ? 1 : 2);
    assert(!result.logs.join('').includes('PRIVATE'));
  }
});

test('production captures return a same-method native POST while synthetic mode remains selectable', async () => {
  const own = 'https://mkc-photobooth.onrender.com';
  for (const synthetic of [false, true]) {
    const config = { ...profile, backend_origin: own, ...(synthetic ? { response_transport: 'synthetic' } : {}) };
    const result = execute({ config, post: (options, callback, index) => callback(null, { status: index === 1 ? 201 : 200 }, JSON.stringify(index === 1 ? {
      session_id: sessionId, template_id: id, expires_at: new Date(Date.now() + 60000).toISOString()
    } : { ...receipt(), preview_url: own + '/v1/photobooth/images/' + ticket + '.png' })) });
    await result.done;
    const output = result.results[0];
    if (synthetic) { assert.equal(output.response.status, 200); continue; }
    assert.equal(output.method, 'POST');
    assert.equal(output.url, own + '/generateFilteredImage');
    assert.equal(output.headers.Authorization, 'Bearer ' + config.backend_token);
    assert.equal(output.headers['Content-Length'], String(Buffer.byteLength(output.body)));
    assert.deepEqual(Object.keys(output.headers).sort(), ['Accept', 'Authorization', 'Content-Length', 'Content-Type', 'Host']);
    assert.deepEqual(JSON.parse(output.body), { session_id: sessionId, received: 1, ticket, profile: 'legacy' });
    assert(!JSON.stringify(output).includes('PRIVATE_'));
    assert(!output.body.includes(config.backend_token));
    assert(!result.values.has('MKC_PTB_PENDING_RETURN_V1'));
    assert.equal(JSON.parse(result.values.get('MKC_PTB_LAST_RETURN_V1')).state, 'awaiting_native_response');
  }
});

test('native POST carries only the accepted locator with correct authority and byte framing', async t => {
  const http = require('node:http');
  const own = 'https://mkc-photobooth.onrender.com';
  const gateway = http.createServer((input, output) => {
    assert.equal(input.headers.host, 'mkc-photobooth.onrender.com');
    assert.equal(input.method, 'POST'); assert.equal(input.url, '/generateFilteredImage');
    assert.equal(input.headers.authorization, 'Bearer ' + profile.backend_token);
    assert.equal(input.headers.cookie, undefined);
    let body = '';
    input.on('data', chunk => { body += chunk; });
    input.on('end', () => {
      assert.equal(Buffer.byteLength(body), Number(input.headers['content-length']));
      assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ['profile', 'received', 'session_id', 'ticket']);
      output.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    });
  });
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { gateway.close(resolve); gateway.closeIdleConnections(); }));
  const input = request(); input.headers.Host = 'api.locketcamera.com'; input.headers['Content-Length'] = '2069';
  const result = execute({ input, config: { ...profile, backend_origin: own }, post: (options, callback, index) => callback(null,
    { status: index === 1 ? 201 : 200 }, JSON.stringify(index === 1 ? {
      session_id: sessionId, template_id: id, expires_at: new Date(Date.now() + 60000).toISOString()
    } : { ...receipt(), preview_url: own + '/v1/photobooth/images/' + ticket + '.png' })) });
  await result.done;
  const rewritten = result.results[0];
  const status = await new Promise((resolve, reject) => {
    const call = http.request('http://127.0.0.1:' + gateway.address().port + new URL(rewritten.url).pathname,
      { method: rewritten.method, headers: rewritten.headers }, response => { response.resume(); response.once('end', () => resolve(response.statusCode)); });
    call.once('error', reject); call.end(rewritten.body);
  });
  assert.equal(status, 200);
});

test('backend returns native JSON for four accepted photos without requiring a response rewrite', async t => {
  const { createImageServer } = await import('../../fix/image-backend/server.mjs');
  const sharp = require('../../fix/image-backend/node_modules/sharp');
  const own = 'https://mkc-photobooth.onrender.com';
  const config = { ...profile, backend_origin: own };
  const server = createImageServer({ token: config.backend_token, publicOrigin: own });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const local = 'http://127.0.0.1:' + server.address().port;
  const values = new Map(), posts = [];
  const returnSource = fs.readFileSync(path.join(__dirname, '../scripts/ptb_native_return.js'), 'utf8');
  const post = (options, callback) => {
    posts.push(options.url);
    fetch(local + new URL(options.url).pathname, { method: 'POST', headers: options.headers, body: options.body })
      .then(async r => callback(null, { status: r.status }, await r.text())).catch(error => callback(error));
  };
  let last, lastRequest;
  for (const [index, background] of ['red','green','blue','yellow'].entries()) {
    const png = await sharp({ create: { width: 24, height: 24, channels: 3, background } }).png().toBuffer();
    const result = execute({ values, config, input: request(png.toString('base64')), post });
    await result.done;
    lastRequest = result.results[0];
    const raw = await fetch(local + new URL(lastRequest.url).pathname, {
      method: lastRequest.method, headers: lastRequest.headers, body: lastRequest.body });
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get('x-mkc-ptb-received'), String(index + 1));
    const text = await raw.text();
    last = JSON.parse(text);
    const done = [];
    vm.runInNewContext(returnSource, { $request: lastRequest, $response: { status: raw.status, headers: Object.fromEntries(raw.headers) },
      $persistentStore: { read: k => values.get(k), write: (v,k) => { values.set(k,v); return true; } },
      console: { log() {} }, $done: v => done.push(JSON.parse(JSON.stringify(v))) }, { timeout: 1000 });
    assert.deepEqual(done, [{}]);
    assert.equal(last.result.data.output_url, last.result.image_url);
    assert.equal(JSON.parse(values.get('MKC_PTB_LAST_RETURN_V1')).state, 'backend_response');
  }
  assert.equal(posts.filter(url => url.endsWith('/photos')).length, 4);
  assert.equal(posts.filter(url => url.endsWith('/sessions')).length, 1);
  const replay = await fetch(local + '/generateFilteredImage', {
    method: 'POST', headers: lastRequest.headers, body: lastRequest.body });
  assert.equal((await replay.json()).result.image_url, last.result.image_url);
  const session = JSON.parse(values.get(sessionKey));
  const progress = await (await fetch(local + '/v1/photobooth/sessions/' + session.session_id, {
    headers: { Authorization: 'Bearer ' + config.backend_token } })).json();
  assert.equal(progress.received, 4);
  const final = await fetch(local + new URL(last.result.imageUrl).pathname);
  assert.equal((await sharp(Buffer.from(await final.arrayBuffer())).metadata()).width, 1254);
});
