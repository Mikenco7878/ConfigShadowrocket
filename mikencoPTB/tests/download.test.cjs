const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_image_download.js'), 'utf8');
const png = fs.readFileSync(path.join(__dirname, '../assets/mkc_ptb_noel_4.thumbnail.png'));
const ticket = 'a'.repeat(43), url = 'https://api.locketcamera.com/ai-filters/' + ticket + '.png';
function run({ request = { url, method: 'GET', headers: { Authorization: 'PRIVATE', Cookie: 'PRIVATE' } },
  route = { ticket, received: 1, expires_at: Date.now() + 60000 }, data = png, status = 200, late = false } = {}) {
  const values = new Map([['MKC_PTB_IMAGE_ROUTES_V1', JSON.stringify(route ? [route] : [])],
    ['MKC_PTB_BACKEND_CONFIG_V1', JSON.stringify({ enabled: true, backend_origin: 'https://mkc-photobooth.onrender.com' })]]);
  const outputs = [], calls = [], logs = []; let timer, callback;
  vm.runInNewContext(source, { $request: request,
    $persistentStore: { read: k => values.get(k), write: (v,k) => { values.set(k,v); return true; } },
    $httpClient: { get(options, cb) { calls.push(options); callback = cb; if (!late) cb(null, { status }, data); } },
    setTimeout: fn => { timer = fn; return 1; }, clearTimeout() {},
    $done: v => outputs.push(v), console: { log: v => logs.push(v) }
  });
  if (late) { timer(); callback(null, { status: 200 }, png); }
  assert.equal(outputs.length, 1); assert(!logs.join('').includes('PRIVATE'));
  for (const call of calls) {
    assert.equal(call.url, 'https://mkc-photobooth.onrender.com/v1/photobooth/images/' + ticket + '.png');
    assert.equal(call['binary-mode'], true);
    assert.deepEqual(Object.keys(call.headers), ['Accept']);
  }
  return { output: outputs[0], values, calls };
}
test('native image relay preserves binary buffers, ArrayBuffers and binary strings', () => {
  for (const data of [png, Uint8Array.from(png).buffer, png.toString('latin1')]) {
    const r = run({ data });
    assert.equal(r.output.response.status, 200);
    assert.equal(r.output.response.body, data);
    assert.equal(JSON.parse(r.values.get('MKC_PTB_LAST_IMAGE_V1')).state, 'served');
  }
  assert.equal(run({ request: { url, method: 'HEAD' } }).output.response.body, '');
});
test('unknown tickets and unrelated URLs pass through without a backend call', () => {
  for (const request of [{ url: url.replace('api.locketcamera.com', 'api.locketcamera.com.evil'), method: 'GET' },
    { url: url + '/extra', method: 'GET' }, { url, method: 'POST' }]) {
    const r = run({ request }); assert.equal(r.calls.length, 0); assert.deepEqual(Object.keys(r.output), []);
  }
  assert.equal(run({ route: null }).calls.length, 0);
});
test('expired routes, HTTP errors, invalid images and late callbacks cannot fabricate an image', () => {
  const expired = run({ route: { ticket, received: 1, expires_at: 1 } });
  assert.equal(expired.calls.length, 0); assert.equal(expired.output.response.status, 503);
  for (const options of [{ status: 401 }, { data: '{PRIVATE_JSON' }, { data: new Uint8Array(8388609) }, { late: true }]) {
    const r = run(options); assert.equal(r.output.response.status, 503);
    assert(!r.output.response.body.includes('PRIVATE'));
  }
});
