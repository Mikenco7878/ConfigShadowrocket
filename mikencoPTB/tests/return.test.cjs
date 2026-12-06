const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_native_return.js'), 'utf8');
const origin = 'https://mkc-photobooth.onrender.com';
const sid = '12345678-abcd-4000-8000-123456789abc', nonce = 'syntheticnonce123456';
const image = origin + '/v1/photobooth/images/' + 'a'.repeat(43) + '.png';
const key = 'MKC_PTB_PENDING_RETURN_V1';
function fixture() {
  return { pending: { origin, session_id: sid, nonce, expires_at: Date.now() + 60000, received: 1,
    body: JSON.stringify({ result: { data: { output_url: image } } }) },
  request: { url: origin + '/v1/photobooth/sessions/' + sid, method: 'GET', headers: { Host: 'mkc-photobooth.onrender.com', 'Content-Length': '0', 'X-MKC-PTB-Return': nonce } },
  response: { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': '999', 'Content-Encoding': 'gzip' },
    body: JSON.stringify({ session_id: sid, template_id: 'mkc_ptb_noel_4', received: 1, total: 4,
      status: 'collecting', preview_url: image }) } };
}
function run({ pending, request, response, values = new Map(), brokenWrite = false, extra = {} } = fixture()) {
  if (pending !== undefined) values.set(key, typeof pending === 'string' ? pending : JSON.stringify(pending));
  const done = [], logs = [], writes = [];
  vm.runInNewContext(source, { $request: request, $response: response,
    $persistentStore: { read: k => values.get(k), write: (v,k) => { writes.push(k); if (brokenWrite) throw new Error('PRIVATE_FAILURE'); values.set(k,v); return true; } },
    $done: value => done.push(JSON.parse(JSON.stringify(value))), console: { log: value => logs.push(value) }, ...extra
  }, { timeout: 1000 });
  assert.equal(done.length, 1);
  for (const secret of [sid, nonce, image, 'PRIVATE_FAILURE']) assert(!logs.join('').includes(secret));
  return { output: done[0], values, writes, logs };
}
test('only the marked real owner receipt becomes the configured envelope with fresh headers', () => {
  const f = fixture(), r = run(f);
  assert.equal(r.output.status, 200);
  assert.equal(r.output.body, f.pending.body);
  assert.equal(r.output.headers['Content-Type'], 'application/json; charset=utf-8');
  assert(!r.output.headers['Content-Length']); assert(!r.output.headers['Content-Encoding']);
  assert.equal(r.values.get(key), 'null');
  const status = JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1'));
  assert.equal(status.state, 'applied'); assert.equal(status.received, 1);
  assert.equal(status.request_origin_class, 'owner'); assert.equal(status.request_method, 'GET');
  assert.equal(status.request_host_class, 'owner'); assert.equal(status.upstream_content_type, 'json');
});
test('ordinary owner reads, Safari preview and other hosts pass unchanged without writes', () => {
  for (const variant of ['no_marker', 'foreign', 'photos', 'query']) {
    const f = fixture();
    if (variant === 'no_marker') f.request.headers = {};
    if (variant === 'foreign') f.request.url = f.request.url.replace('onrender.com', 'onrender.com.evil');
    if (variant === 'photos') f.request.url += '/photos';
    if (variant === 'query') f.request.url += '?private=1';
    const r = run(f); assert.deepEqual(r.output, {}); assert.equal(r.writes.length, 0);
  }
});
test('missing, expired, mismatched pending state and failed HTTP cannot become successful images', () => {
  for (const variant of ['missing','expired','nonce','session','method','http','json','foreign_image','gateway']) {
    const f = fixture();
    if (variant === 'missing') f.pending = undefined;
    if (variant === 'expired') f.pending.expires_at = 1;
    if (variant === 'nonce') f.pending.nonce = 'other';
    if (variant === 'session') f.pending.session_id = 'other';
    if (variant === 'method') { f.request.method = 'POST'; f.response.status = 405; }
    if (variant === 'http') { f.response.status = 401; f.response.body = JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'PRIVATE_MESSAGE' } }); }
    if (variant === 'gateway') { f.response.status = 502; f.response.headers['Content-Type'] = 'text/html; charset=utf-8'; f.response.body = '<html>PRIVATE_MESSAGE</html>'; }
    if (variant === 'json') f.response.body = '{PRIVATE_INVALID';
    if (variant === 'foreign_image') f.response.body = f.response.body.replace(origin, 'https://foreign.invalid');
    const r = run(f); assert.equal(r.output.status, 503, variant);
    assert(!r.output.body.includes(image)); assert(!r.output.body.includes('PRIVATE'));
    assert(!r.logs.join('').includes('PRIVATE_MESSAGE'));
    if (variant === 'method') assert.equal(JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1')).state, 'method_not_rewritten');
    if (variant === 'http') assert.equal(JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1')).upstream_error_code, 'UNAUTHORIZED');
    if (variant === 'gateway') {
      const state = JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1'));
      assert.equal(state.state, 'upstream_error'); assert.equal(state.http_status, 502);
      assert.equal(state.upstream_content_type, 'html'); assert.equal(state.upstream_error_code, null);
    }
  }
});

test('a marked original URL is supported when the runtime retains the original request context', () => {
  const f = fixture();
  f.request.url = 'https://api.locketcamera.com/generateFilteredImage';
  f.request.method = 'POST';
  assert.equal(run(f).output.status, 200);
  delete f.request.headers['X-MKC-PTB-Return'];
  const r = run(f); assert.deepEqual(r.output, {}); assert.equal(r.writes.length, 0);
});
test('replaying an earlier accepted photo keeps its own envelope after progress advances', () => {
  const f = fixture(); const body = JSON.parse(f.response.body); body.received = 3;
  f.response.body = JSON.stringify(body);
  const r = run(f); assert.equal(r.output.status, 200); assert.equal(r.output.body, f.pending.body);
  assert.equal(JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1')).received, 1);
});
test('diagnostic persistence failure does not alter a valid real response', () => {
  const f = fixture(); f.brokenWrite = true;
  assert.equal(run(f).output.status, 200);
});

test('502 recovery requires a verified owner read and never promotes auth or invalid receipt failures', () => {
  const token = 'synthetic-backend-token'.repeat(2);
  for (const variant of ['success', 'network', 'auth', 'receipt']) {
    const f = fixture(); f.response.status = 502; f.response.body = '<html>PRIVATE_GATEWAY</html>';
    f.values = new Map([['MKC_PTB_BACKEND_CONFIG_V1', JSON.stringify({ enabled: true, backend_origin: origin, backend_token: token })]]);
    let calls = 0;
    f.extra = { $httpClient: { get(options, callback) {
      calls++; assert.equal(options.url, origin + '/v1/photobooth/sessions/' + sid);
      assert.equal(options.headers.Authorization, 'Bearer ' + token);
      assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Authorization']);
      if (variant === 'network') return callback(new Error('PRIVATE_FAILURE ' + token));
      if (variant === 'auth') return callback(null, { status: 401 }, 'PRIVATE_FAILURE');
      const receipt = JSON.parse(fixture().response.body);
      if (variant === 'receipt') receipt.session_id = 'wrong';
      callback(null, { status: 200 }, JSON.stringify(receipt));
    } } };
    const r = run(f); assert.equal(calls, 1);
    assert.equal(r.output.status, variant === 'success' ? 200 : 503);
    const state = JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1'));
    assert.equal(state.http_status, 502);
    if (variant === 'success') { assert.equal(state.state, 'applied'); assert.equal(state.readback_http_status, 200); }
    if (variant === 'auth') { assert.equal(state.state, 'readback_error'); assert.equal(state.readback_http_status, 401); }
    assert(!r.logs.join('').includes(token)); assert(!r.logs.join('').includes('PRIVATE_'));
  }
});

test('502 readback watchdog and late callbacks finish only once', () => {
  const f = fixture(); f.response.status = 502;
  f.values = new Map([['MKC_PTB_BACKEND_CONFIG_V1', JSON.stringify({ enabled: true, backend_origin: origin,
    backend_token: 'synthetic-backend-token'.repeat(2) })]]);
  let timeout;
  f.extra = { setTimeout(fn) { timeout = fn; return 1; }, clearTimeout() {}, $httpClient: { get(options, callback) {
    timeout(); callback(null, { status: 200 }, fixture().response.body); timeout();
  } } };
  const r = run(f); assert.equal(r.output.status, 503);
  assert.equal(JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1')).state, 'readback_error');
});

test('502 recovery reads a real accepted session and returns its real PNG result without another capture', async t => {
  const { createImageServer } = await import('../../fix/image-backend/server.mjs');
  const sharp = require('../../fix/image-backend/node_modules/sharp');
  const token = 'synthetic-backend-token'.repeat(2);
  const server = createImageServer({ token, publicOrigin: origin });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  const local = 'http://127.0.0.1:' + server.address().port;
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const session = await (await fetch(local + '/v1/photobooth/sessions', { method: 'POST', headers,
    body: JSON.stringify({ template_id: 'mkc_ptb_noel_4' }) })).json();
  const image = await sharp({ create: { width: 24, height: 24, channels: 3, background: 'blue' } }).png().toBuffer();
  const receipt = await (await fetch(local + '/v1/photobooth/sessions/' + session.session_id + '/photos', {
    method: 'POST', headers, body: JSON.stringify({ image: image.toString('base64') }) })).json();
  const f = fixture(); f.pending.session_id = session.session_id;
  f.pending.body = JSON.stringify({ result: { data: { output_url: receipt.preview_url } } });
  f.request.url = origin + '/v1/photobooth/sessions/' + session.session_id;
  f.response.status = 502; f.response.body = '<html>gateway unavailable</html>';
  const values = new Map([[key, JSON.stringify(f.pending)], ['MKC_PTB_BACKEND_CONFIG_V1', JSON.stringify({
    enabled: true, backend_origin: origin, backend_token: token })]]);
  let reads = 0;
  const output = await new Promise(resolve => vm.runInNewContext(source, { $request: f.request, $response: f.response,
    $persistentStore: { read: k => values.get(k), write: (v,k) => { values.set(k,v); return true; } },
    $httpClient: { get(options, callback) {
      reads++; fetch(local + new URL(options.url).pathname, { headers: options.headers })
        .then(async r => callback(null, { status: r.status }, await r.text())).catch(e => callback(e));
    } }, console: { log() {} }, $done: resolve }, { timeout: 1000 }));
  assert.equal(reads, 1); assert.equal(output.status, 200);
  assert.equal(JSON.parse(output.body).result.data.output_url, receipt.preview_url);
  const progress = await (await fetch(local + '/v1/photobooth/sessions/' + session.session_id, { headers })).json();
  assert.equal(progress.received, 1);
  const png = await fetch(local + new URL(receipt.preview_url).pathname);
  assert.equal((await sharp(Buffer.from(await png.arrayBuffer())).metadata()).width, 1254);
});
