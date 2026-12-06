const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_native_return.js'), 'utf8');
const key = 'MKC_PTB_LAST_RETURN_V1';
const url = 'https://mkc-photobooth.onrender.com/generateFilteredImage';
function run({ request = { url, method: 'POST' }, response = { status: 200, headers: {
  'X-MKC-PTB-Result': 'native-v1', 'X-MKC-PTB-Received': '4', 'X-MKC-PTB-Profile': 'legacy' } },
  values = new Map(), brokenWrite = false } = {}) {
  const outputs = [], logs = [], writes = []; let calls = 0;
  vm.runInNewContext(source, { $request: request, $response: response,
    $persistentStore: { read: k => values.get(k), write: (v,k) => { writes.push(k); if (brokenWrite) throw Error('PRIVATE_ERROR'); values.set(k,v); return true; } },
    $httpClient: { get() { calls++; }, post() { calls++; } },
    $done: v => outputs.push(JSON.parse(JSON.stringify(v))), console: { log: v => logs.push(v) }
  }, { timeout: 1000 });
  assert.deepEqual(outputs, [{}]); assert.equal(calls, 0);
  assert(!logs.join('').includes('PRIVATE_'));
  return { values, logs, writes };
}
test('server headers are observed without reading or changing the real response body', () => {
  let read = false;
  const response = { status: 200, headers: { 'x-mkc-ptb-result': 'native-v1', 'x-mkc-ptb-received': '4', 'x-mkc-ptb-profile': 'minimal' },
    get body() { read = true; throw Error('PRIVATE_BODY'); } };
  const headers = JSON.stringify(response.headers);
  const r = run({ response }); const value = JSON.parse(r.values.get(key));
  assert.equal(value.state, 'backend_response'); assert.equal(value.received, 4);
  assert.equal(value.backend_marker, true); assert.equal(value.profile, 'minimal');
  assert.equal(value.observer_seen, true); assert.equal(read, false);
  assert.equal(JSON.stringify(response.headers), headers);
});
test('other filters and unrelated URLs remain silent and untouched', () => {
  for (const requestUrl of [url, url + '/extra', url.replace('onrender.com', 'onrender.com.evil'),
    'https://mkc-photobooth.onrender.com/v1/photobooth/sessions/PRIVATE_ID']) {
    const r = run({ request: { url: requestUrl, method: 'POST' }, response: { status: 401, headers: {} } });
    assert.equal(r.writes.length, 0); assert.equal(r.logs.length, 0);
  }
});
test('a recent awaiting result records a missing backend marker without pretending correlation is certain', () => {
  const values = new Map([[key, JSON.stringify({ state: 'awaiting_native_response', recorded_at: new Date().toISOString() })]]);
  const r = run({ values, request: { url: 'https://api.locketcamera.com:443/generateFilteredImage', method: 'POST' },
    response: { status: 502, headers: {} } });
  const value = JSON.parse(r.values.get(key));
  assert.equal(value.state, 'unrecognized_response'); assert.equal(value.backend_marker, false);
  assert.equal(value.http_status, 502);
});
test('native errors and malformed headers keep only fixed metadata', () => {
  const r = run({ response: { status: 401, headers: { 'x-mkc-ptb-result': 'native-v1',
    'x-mkc-ptb-received': 'PRIVATE_VALUE', 'x-mkc-ptb-profile': 'PRIVATE_VALUE', 'x-mkc-ptb-error': 'UNAUTHORIZED' } } });
  const value = JSON.parse(r.values.get(key));
  assert.equal(value.state, 'native_error'); assert.equal(value.error_code, 'UNAUTHORIZED');
  assert.equal(value.received, null); assert.equal(value.profile, null);
  assert(!JSON.stringify(value).includes('PRIVATE_VALUE'));
});
test('observer storage failures do not affect native HTTP delivery', () => { run({ brokenWrite: true }); });
