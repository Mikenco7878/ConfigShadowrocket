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
  request: { url: origin + '/v1/photobooth/sessions/' + sid, method: 'GET', headers: { 'X-MKC-PTB-Return': nonce } },
  response: { status: 200, headers: { 'Content-Length': '999', 'Content-Encoding': 'gzip' },
    body: JSON.stringify({ session_id: sid, template_id: 'mkc_ptb_noel_4', received: 1, total: 4,
      status: 'collecting', preview_url: image }) } };
}
function run({ pending, request, response, values = new Map(), brokenWrite = false } = fixture()) {
  if (pending !== undefined) values.set(key, typeof pending === 'string' ? pending : JSON.stringify(pending));
  const done = [], logs = [], writes = [];
  vm.runInNewContext(source, { $request: request, $response: response,
    $persistentStore: { read: k => values.get(k), write: (v,k) => { writes.push(k); if (brokenWrite) throw new Error('PRIVATE_FAILURE'); values.set(k,v); return true; } },
    $done: value => done.push(JSON.parse(JSON.stringify(value))), console: { log: value => logs.push(value) }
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
  for (const variant of ['missing','expired','nonce','session','method','http','json','foreign_image']) {
    const f = fixture();
    if (variant === 'missing') f.pending = undefined;
    if (variant === 'expired') f.pending.expires_at = 1;
    if (variant === 'nonce') f.pending.nonce = 'other';
    if (variant === 'session') f.pending.session_id = 'other';
    if (variant === 'method') { f.request.method = 'POST'; f.response.status = 405; }
    if (variant === 'http') f.response.status = 401;
    if (variant === 'json') f.response.body = '{PRIVATE_INVALID';
    if (variant === 'foreign_image') f.response.body = f.response.body.replace(origin, 'https://foreign.invalid');
    const r = run(f); assert.equal(r.output.status, 503, variant);
    assert(!r.output.body.includes(image)); assert(!r.output.body.includes('PRIVATE'));
    if (variant === 'method') assert.equal(JSON.parse(r.values.get('MKC_PTB_LAST_RETURN_V1')).state, 'method_not_rewritten');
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
