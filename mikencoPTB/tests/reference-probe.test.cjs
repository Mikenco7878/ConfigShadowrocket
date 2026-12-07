const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_image_metadata.js'), 'utf8');
const moduleText = fs.readFileSync(path.join(__dirname, '../modules/ptb_reference_debug.module'), 'utf8');
const url = 'https://tocams.xyz/generateFilteredImage?token=PRIVATE_REFERENCE_KEY';

function run({ address = url, body, contentType = 'application/json', argument = 'reference-metadata', status = 200 } = {}) {
  const done = [], logs = [];
  const request = { url: address, method: 'POST', headers: { Accept: '*/*', Authorization: 'Bearer PRIVATE_NATIVE_KEY', Cookie: 'PRIVATE_COOKIE' },
    body: 'PRIVATE_ORIGINAL_PHOTO_AND_ACCOUNT' };
  const response = { status, headers: { 'Content-Type': contentType, 'Content-Length': String(typeof body === 'string' ? Buffer.byteLength(body) : 0) }, body };
  const before = JSON.stringify({ request, response });
  vm.runInNewContext(source, {
    $request: request, $response: response, $argument: argument,
    $done: value => done.push(value), console: { log: text => logs.push(text) },
    $httpClient: new Proxy({}, { get() { throw new Error('Network must not be used'); } }),
    $persistentStore: new Proxy({}, { get() { throw new Error('Private storage must not be read'); } })
  }, { timeout: 1500 });
  assert.deepEqual(JSON.parse(JSON.stringify(done)), [{}]);
  assert.equal(JSON.stringify({ request, response }), before);
  assert(!logs.join('').includes('PRIVATE'));
  return logs.map(line => { assert(line.startsWith('[MKC-PTB-REF] ')); return JSON.parse(line.slice('[MKC-PTB-REF] '.length)); });
}

test('reference response observation keeps real schema and image classes without values or traffic changes', () => {
  const [report] = run({ body: JSON.stringify({ result: { status: 200, data: {
    output_url: 'https://tocams.xyz/ai-filters/PRIVATE_IMAGE.png?token=PRIVATE_IMAGE_KEY',
    imageUrl: 'https://firebasestorage.googleapis.com/v0/b/locket-filters/o/PRIVATE_OBJECT.jpg?alt=media&token=PRIVATE_TICKET',
    ai_credits: 1234567, unlocked: true,
    token: { image_url: 'PRIVATE_TOKEN' }, authorization: { imageUrl: 'PRIVATE_AUTH' },
    PRIVATE_DYNAMIC_KEY: { status: 'PRIVATE_STATUS' }
  } } }) });
  assert.equal(report.build, '20261207_ref_03');
  assert.equal(report.phase, 'response'); assert.equal(report.http_status, 200);
  assert.equal(report.path, '/generateFilteredImage'); assert.equal(report.request_accept, 'any');
  assert.equal(report.root_type, 'object'); assert.equal(report.body_state, 'json_shape_only');
  assert(!('native_bearer_present' in report)); assert(!('persisted_bridge_config' in report));
  assert(!JSON.stringify(report).includes('1234567'));
  assert(!JSON.stringify(report).includes('https://'));
  assert(report.fields.some(f => f.name === 'result.status' && f.http_status === 200));
  assert(report.fields.some(f => f.name === 'result.data.output_url' && f.source_class === 'reference_backend' && f.extension === 'png' && f.path_class === 'ai_filters' && f.has_query));
  assert(report.fields.some(f => f.name === 'result.data.imageUrl' && f.path_class === 'firebase_filter_object' && f.extension === 'jpeg'));
  assert(report.fields.some(f => f.name === 'result.data.ai_credits' && f.type === 'number'));
  assert(!report.fields.some(f => f.name.startsWith('result.data.token.') || f.name.startsWith('result.data.authorization.')));
});

test('reference probe distinguishes invalid JSON, empty, null, string, binary and oversized bodies safely', () => {
  for (const [body, state, root] of [
    ['{PRIVATE_INVALID_JSON', 'invalid_json'], ['', 'empty'], ['null', 'json_shape_only', 'null'],
    [JSON.stringify('PRIVATE_WRAPPED_RESPONSE'), 'json_shape_only', 'string'],
    [new Uint8Array([255, 0]), 'not_inspected'],
    ['x'.repeat(8388609), 'over_limit_or_unknown']
  ]) {
    const [report] = run({ body });
    assert.equal(report.body_state, state);
    if (root) assert.equal(report.root_type, root);
  }
});

test('reference SSE frames are shape-only, bounded and never echoed on parse failure', () => {
  const body = 'event: PRIVATE_EVENT\n' +
    'data: {"result":{"data":{"output_url":"https://tocams.xyz/ai-filters/PRIVATE_FILE.png"}}}\n\n' +
    'data: PRIVATE_INVALID_FRAME\n\n';
  const [report] = run({ body, contentType: 'text/event-stream; charset=utf-8' });
  assert.equal(report.body_state, 'sse_shape_only'); assert.equal(report.frames.length, 1);
  assert(report.frames[0].fields.some(f => f.name === 'result.data.output_url' && f.transport === 'https_url'));
  assert.equal(report.sse_has_unparsed_data, true);
  const [bounded] = run({ body: 'data: {}\n\n'.repeat(500), contentType: 'text/event-stream' });
  assert.equal(bounded.frames.length, 4); assert.equal(bounded.frames_truncated, true);
});

test('reference module and script stay scoped to the single observed target endpoint', () => {
  const scripts = moduleText.split(/\r?\n/).filter(line => /^mkc_ptb_/.test(line));
  assert.equal(scripts.length, 1);
  assert(scripts[0].includes('type=http-response,'));
  assert(scripts[0].includes('argument=reference-metadata,'));
  assert(scripts[0].includes('max-size=8388608,'));
  assert(scripts[0].includes('/ptb_image_metadata.js?v=20261207_ref_03'));
  const regex = new RegExp(/pattern=(.*?),requires-body=/.exec(scripts[0])[1]);
  for (const address of ['https://tocams.xyz/generateFilteredImage', url]) {
    assert(regex.test(address)); assert.equal(run({ address, body: '{}' }).length, 1);
  }
  for (const address of ['http://tocams.xyz/generateFilteredImage', 'https://tocams.xyz.evil/generateFilteredImage',
    'https://tocams.xyz:8443/generateFilteredImage', 'https://evil@tocams.xyz/generateFilteredImage',
    'https://tocams.xyz/generateFilteredImageExtra', 'https://tocams.xyz/generateFilteredImage#PRIVATE_FRAGMENT',
    'https://tocams.xyz/admin', 'https://tocams.xyz/js/PRIVATE_SCRIPT',
    'https://api.locketcamera.com/generateFilteredImage', 'https://tocams.xyz/applyFilter']) {
    assert(!regex.test(address)); assert.equal(run({ address, body: '{}' }).length, 0);
  }
  assert.equal(run({ argument: '', body: '{}' }).length, 0);
  assert.equal(run({ argument: 'metadata', body: '{}' }).length, 0);
  assert.equal(/^hostname = (.+)$/m.exec(moduleText)[1].trim(), '%APPEND% tocams.xyz');
  assert(!/^\[(?:Rule|URL Rewrite|Header Rewrite)\]/m.test(moduleText));
});

test('reference names only structural scalar fields in the two observed result containers', () => {
  const counters = { remaining_credits: 987654321, dailyLimit: 987654321, nextResetAt: 987654321,
    maxAIRequestsPerDay: 987654321, usage_count: 987654321 };
  const [report] = run({ body: JSON.stringify({
    remaining_credits: 987654321,
    result: { ...counters, data: { ...counters, PRIVATE_DYNAMIC_KEY: 987654321,
      private_account_identifier: 987654321, account_0123456789: 987654321,
      'PRIVATE_EMAIL@example.test': 987654321, '1234567890': 987654321,
      creditCounterFromPRIVATE: 987654321, ...Object.fromEntries([['__proto__', 987654321]]) },
    metadata: { remaining_credits: 987654321 } }
  }) });
  assert(!JSON.stringify(report).includes('987654321'));
  assert(!JSON.stringify(report).includes('private_account_identifier'));
  assert(!JSON.stringify(report).includes('account_0123456789'));
  assert(!JSON.stringify(report).includes('__proto__'));
  for (const prefix of ['result', 'result.data']) {
    for (const key of Object.keys(counters)) {
      assert(report.fields.some(f => f.name === prefix + '.' + key && f.type === 'number'), key);
    }
  }
  assert(report.fields.some(f => f.name === '<other>' && f.type === 'number'));
  assert(report.fields.some(f => f.name === 'result.metadata.<other>' && f.type === 'number'));
  const [strings] = run({ body: JSON.stringify({ result: { remaining_credits: 'PRIVATE_COUNT', dailyLimit: 'PRIVATE_LIMIT' } }) });
  assert(strings.fields.some(f => f.name === 'result.remaining_credits' && f.type === 'string'));
  assert(strings.fields.some(f => f.name === 'result.dailyLimit' && f.type === 'string'));
});

test('REF03 recognizes prefixed PTB progress metadata without exposing identifiers or values', () => {
  const [report] = run({ body: JSON.stringify({ result: {
    _pb_step: 987654321, __ptb_received: 987654321, photobooth_total: 987654321,
    data: { _pb_session_id: 'PRIVATE_SESSION', is_photobooth_complete: true, pb_next_index: 987654321,
      pb_PRIVATE_KEY: 'PRIVATE_VALUE', _pb_step_PRIVATE_ID: 987654321, '_pb_slot_12345678': 987654321 }
  } }) });
  for (const name of ['result._pb_step', 'result.__ptb_received', 'result.photobooth_total',
    'result.data._pb_session_id', 'result.data.is_photobooth_complete', 'result.data.pb_next_index']) {
    assert(report.fields.some(f => f.name === name), name);
  }
  assert(!JSON.stringify(report).includes('987654321'));
  assert(!JSON.stringify(report).includes('12345678'));
});

test('unresolved structural key tags match SHA-256 at all supported padding boundaries', () => {
  const keys = ['abc', 'unresolved_field', ...[54,55,56,63,64].map(size => 'x_'.repeat(32).slice(0, size))];
  for (const key of keys) {
    const [report] = run({ body: JSON.stringify({ result: { [key]: 'PRIVATE_VALUE' } }) });
    const field = report.fields.find(f => f.name === 'result.<other>');
    assert(field, key);
    assert.equal(field.name_sha256, crypto.createHash('sha256').update(key).digest('hex'));
    assert(!JSON.stringify(report).includes(key));
  }
  const [report] = run({ body: JSON.stringify({ result: {
    private_key: 1, SECRET_TOKEN: 1, device_identifier: 1, account_field: 1, other_user_key: 1,
    ['x'.repeat(80)]: 1, ['a'.repeat(32)]: 1, 'name@example.test': 1,
    metadata: { unresolved_field: 1 }
  } }) });
  assert(report.fields.every(f => f.name_sha256 === undefined));
});
