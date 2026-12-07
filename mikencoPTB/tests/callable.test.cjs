const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_image_bridge.js'), 'utf8');
const own = 'https://mkc-photobooth.onrender.com';
const template = 'mkc_ptb_noel_4';
const session = '12345678-abcd-4000-8000-123456789abc';
const ticket = 'b'.repeat(43);
const preview = own + '/v1/photobooth/images/' + ticket + '.png';
const configKey = 'MKC_PTB_BACKEND_CONFIG_V1';
const captureKey = 'MKC_PTB_LAST_BRIDGE_V1';
const resultKey = 'MKC_PTB_LAST_RETURN_V1';

// Independent JS port of the narrow line/dictionary classification contract:
// https://github.com/firebase/firebase-ios-sdk/blob/636bdac1e8eca79c64e91fbef94f35bb38e85521/FirebaseFunctions/Sources/Functions.swift#L481
// Regression fixture: testStream_nonSSEBody_throwsDataLoss at
// https://github.com/firebase/firebase-ios-sdk/blob/636bdac1e8eca79c64e91fbef94f35bb38e85521/FirebaseFunctions/Tests/Unit/FunctionsStreamTests.swift#L214
// This is not an execution of Swift/Firebase, a JSON serializer port, or an iOS test.
function parseCallableStream(body) {
  const events = [];
  function dataLoss() {
    const error = new Error('Unexpected format for streamed response.');
    error.code = 'dataLoss';
    return error;
  }
  for (const line of body.split(/\r?\n/)) {
    if (line === '' || line.startsWith(':')) continue;
    if (!line.startsWith('data:')) throw dataLoss();
    let envelope;
    try { envelope = JSON.parse(line.slice(5)); } catch { throw dataLoss(); }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw dataLoss();
    if (Object.prototype.hasOwnProperty.call(envelope, 'result')) events.push({ kind: 'result', envelope });
    else if (Object.prototype.hasOwnProperty.call(envelope, 'message')) events.push({ kind: 'message', envelope });
    else throw dataLoss();
  }
  return events;
}

function envelopeFor(profile) {
  if (profile === 'minimal') return { result: { data: { output_url: preview } } };
  const aliases = Object.fromEntries(['outputUrl', 'output_url', 'imageUrl', 'image_url', 'url'].map(key => [key, preview]));
  return { result: { ...aliases, status: 200, data: { ...aliases } } };
}

function run({ accept, profile = 'legacy', filterType = 'normal', includeFilterType = true, headers = {}, received = 1 } = {}) {
  const config = { enabled: true, backend_origin: own, backend_token: 'synthetic_protocol_test_key_'.repeat(2),
    response_transport: 'http_client', // Explicit fallback; native redirect has separate integration coverage.
    filter_path: ['data', 'filter_id'], image_path: ['data', 'image_url'], allow_image_url: true,
    native_image_proxy: false, response_profile: profile, response_template: { result: { data: { output_url: '$MKC_PREVIEW_URL' } } } };
  const values = new Map([[configKey, JSON.stringify(config)]]);
  const calls = [], outputs = [], logs = [];
  const envelope = envelopeFor(profile);
  const backendText = JSON.stringify(envelope, null, 2);
  const requestHeaders = { 'User-Agent': 'Locket/TEST', 'Content-Type': 'application/json',
    Authorization: 'PRIVATE_NATIVE_AUTH', Cookie: 'PRIVATE_NATIVE_COOKIE', ...headers };
  if (accept !== undefined) requestHeaders.Accept = accept;
  const data = { filter_id: template, image_url: 'https://images.example.test/synthetic.png',
    unused: 'PRIVATE_NATIVE_BODY', ...(includeFilterType ? { filter_type: filterType } : {}) };
  vm.runInNewContext(source, {
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', method: 'POST', headers: requestHeaders,
      body: JSON.stringify({ data }) },
    $persistentStore: { read: key => values.get(key), write: (value, key) => { values.set(key, value); return true; } },
    $httpClient: { post(options, callback) {
      calls.push(options);
      assert.equal(options.headers.Authorization, 'Bearer ' + config.backend_token);
      assert(!JSON.stringify(options).includes('PRIVATE_NATIVE_'));
      if (calls.length === 1) {
        assert.equal(options.url, own + '/v1/photobooth/sessions');
        callback(null, { status: 201 }, JSON.stringify({ session_id: session, template_id: template,
          expires_at: new Date(Date.now() + 60000).toISOString() }));
      } else if (calls.length === 2) {
        assert.equal(options.url, own + '/v1/photobooth/sessions/' + session + '/photos');
        callback(null, { status: 200 }, JSON.stringify({ session_id: session, template_id: template,
          received, total: 4, status: received === 4 ? 'complete' : 'collecting', preview_url: preview }));
      } else {
        assert.equal(calls.length, 3);
        assert.equal(options.url, own + '/generateFilteredImage');
        assert.deepEqual(JSON.parse(options.body), { session_id: session, received, ticket, profile });
        // Backend is an ordinary JSON endpoint. The bridge owns SSE framing.
        callback(null, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8',
          'X-MKC-PTB-Result': 'native-v1', 'x-mkc-ptb-received': String(received), 'x-mkc-ptb-profile': profile } }, backendText);
      }
    } },
    $done: value => outputs.push(JSON.parse(JSON.stringify(value))),
    console: { log: value => logs.push(value) }
  }, { timeout: 1000 });
  assert.equal(outputs.length, 1);
  assert.equal(calls.length, 3);
  assert.equal(outputs[0].response.status, 200);
  assert.equal(outputs[0].response.headers['Access-Control-Allow-Origin'], '*');
  return { response: outputs[0].response, envelope, backendText, logs,
    capture: JSON.parse(values.get(captureKey)), returned: JSON.parse(values.get(resultKey)) };
}

test('a callable stream rejects ordinary JSON 200, matching the Firebase non-SSE regression', () => {
  assert.throws(() => parseCallableStream('{"result":17}\n'), error => error.code === 'dataLoss');
  assert.throws(() => parseCallableStream('data: [DONE]\n\n'), error => error.code === 'dataLoss');
  assert.throws(() => parseCallableStream('event: result\ndata: {"result":17}\n\n'), error => error.code === 'dataLoss');
});

test('the independent callable parser ignores heartbeat and blank lines and recognizes message and result', () => {
  assert.deepEqual(parseCallableStream(': ping\n\ndata: {"message":"hello"}\n\n: ping\ndata: {"result":17}\n\n'), [
    { kind: 'message', envelope: { message: 'hello' } }, { kind: 'result', envelope: { result: 17 } }
  ]);
  assert.throws(() => parseCallableStream('data: {"unknown":17}\n\n'), error => error.code === 'dataLoss');
});

test('both backend profiles become one compact final SSE result without changing the callable envelope', () => {
  for (const profile of ['legacy', 'minimal']) for (const received of [1, 4]) {
    const result = run({ accept: 'text/event-stream', profile, received });
    assert.equal(result.response.headers['Content-Type'], 'text/event-stream; charset=utf-8');
    assert.equal(result.response.body, 'data: ' + JSON.stringify(result.envelope) + '\n\n');
    assert.notEqual(result.response.body.slice(6, -2), result.backendText);
    assert.equal((result.response.body.match(/^data:/gm) || []).length, 1);
    assert(!result.response.body.includes('event:'));
    assert(!result.response.body.includes('[DONE]'));
    const events = parseCallableStream(result.response.body);
    assert.deepEqual(events, [{ kind: 'result', envelope: result.envelope }]);
    assert(!Object.prototype.hasOwnProperty.call(events[0].envelope, 'message'));
    assert(!Object.prototype.hasOwnProperty.call(events[0].envelope.result, 'result'));
    assert.equal(events[0].envelope.result.data.output_url, preview);
    assert.equal(result.returned.response_protocol, 'sse');
    assert.equal(result.capture.native_accept, 'event_stream');
  }
});

test('ordinary JSON, wildcard, missing Accept and explicitly excluded SSE preserve the JSON response', () => {
  for (const [accept, classification] of [
    [undefined, 'missing'], ['', 'missing'], ['application/json', 'json'], ['*/*', 'any'],
    ['text/event-stream;q=0, application/json', 'json'], ['text/event-stream; q=0.000; ext=ignored, */*', 'any'],
    ['application/json, text/event-stream;q=0.1', 'json'], ['*/*,text/event-stream;q=0.1', 'any'],
    ['application/json,text/event-stream', 'json'], ['text/event-stream;q=PRIVATE', 'other'],
    ['text/event-stream;q=0;q=1', 'other']
  ]) {
    const result = run({ accept, profile: 'minimal' });
    assert.equal(result.response.headers['Content-Type'], 'application/json; charset=utf-8');
    assert.equal(result.response.body, result.backendText);
    assert.deepEqual(JSON.parse(result.response.body), result.envelope);
    assert.equal(result.capture.native_accept, classification);
    assert.equal(result.returned.response_protocol, 'json');
  }
});

test('Accept field names, media types and positive qualities are recognized without retaining header values', () => {
  for (const headers of [{ aCcEpT: 'TEXT/EVENT-STREAM' },
    { ACCEPT: 'application/json;q=0.3, text/event-stream; q=0.5' },
    { Accept: 'text/event-stream;q=1;ext=PRIVATE_ACCEPT' }]) {
    const result = run({ headers });
    assert.equal(result.capture.native_accept, 'event_stream');
    assert.equal(result.response.headers['Content-Type'], 'text/event-stream; charset=utf-8');
    assert.deepEqual(parseCallableStream(result.response.body), [{ kind: 'result', envelope: result.envelope }]);
    assert(!JSON.stringify([result.capture, result.returned, result.logs]).includes('PRIVATE_'));
  }
});

test('native request telemetry is limited to fixed Accept and filter type classifications', () => {
  for (const [accept, expectedAccept] of [['application/PRIVATE_ACCEPT', 'other'],
    ['text/event-stream; x=PRIVATE_ACCEPT', 'event_stream'], ['x'.repeat(1025), 'other'], [17, 'other']]) {
    for (const [filterType, includeFilterType, expectedType] of [
      ['normal', true, 'normal'], ['cutout', true, 'cutout'], ['PRIVATE_FILTER', true, 'other'],
      [{ secret: 'PRIVATE_FILTER' }, true, 'other'], [null, true, 'other'], [undefined, false, 'missing']
    ]) {
      const result = run({ accept, filterType, includeFilterType });
      assert.equal(result.capture.native_accept, expectedAccept);
      assert.equal(result.capture.native_filter_type, expectedType);
      const metadata = JSON.stringify([result.capture, result.returned, result.logs]);
      for (const secret of ['PRIVATE_', preview, session, ticket]) assert(!metadata.includes(secret));
    }
  }
});

test('legacy JSON exposes the MP root image fields without inventing account entitlement fields', () => {
  // Public MP GET /generateFilteredImage has these root URL fields, but its empty
  // URLs are not a successful native-image fixture. Our URL must be a real receipt.
  function rootImage(body) {
    const value = JSON.parse(body);
    assert.equal(typeof value.output_url, 'string');
    assert(value.output_url.length > 0);
    return value.output_url;
  }
  for (const received of [1, 4]) {
    const result = run({ accept: '*/*', profile: 'legacy', received });
    assert.throws(() => rootImage(result.backendText));
    assert.equal(rootImage(result.response.body), preview);
    const wire = JSON.parse(result.response.body);
    for (const key of ['outputUrl','output_url','imageUrl','image_url','url']) assert.equal(wire[key], preview);
    assert.equal(wire.status, 200);
    assert.deepEqual(wire.result, result.envelope.result);
    for (const key of ['is_gold','unlocked','is_locked','ai_credits']) assert.equal(wire[key], undefined);
  }
});
