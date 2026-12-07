const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_backend_setup.js'), 'utf8');
const origin = 'http://mkc-ptb-setup.invalid';
const configKey = 'MKC_PTB_BACKEND_CONFIG_V1', nonceKey = 'MKC_PTB_SETUP_NONCE_V1';
const secret = 'AbCd+/'.repeat(7) + '==';

function run(request, values = new Map(), storage = true, options = {}) {
  const done = [], logs = []; let network = 0;
  const context = { $request: request, $done: value => done.push(JSON.parse(JSON.stringify(value))),
    console: { log: value => logs.push(value) },
    $httpClient: { post: () => { network++; }, get: (request, callback) => {
      network++; if (!options.get) throw new Error('Unexpected HTTP GET');
      options.get(request, callback);
    } }, ...options.extra };
  if (storage) context.$persistentStore = {
    read: key => options.read ? options.read(key, values) : values.get(key),
    write: (value, key) => options.write ? options.write(value, key, values) : (values.set(key, value), true)
  };
  vm.runInNewContext(source, context, { timeout: 1000 });
  assert.equal(done.length, 1);
  assert.equal(network, options.networkCalls || 0);
  for (const log of logs) {
    assert(log.startsWith('[MKC-PTB-SETUP] '));
    const label = JSON.parse(log.slice('[MKC-PTB-SETUP] '.length));
    assert.deepEqual(Object.keys(label).sort(), ['build', 'state']);
    assert.equal(label.build, '20261207_m0_m1_28');
    assert(/^[A-Z_]+$|^(?:page_ready|saved)$/.test(label.state));
    assert(!log.includes(secret));
    assert(!log.includes('PRIVATE_EXCEPTION'));
  }
  if (options.trace) options.trace.push(...logs);
  if (done[0].response && done[0].response.status === 303 && !options.returnRedirect) {
    assert.equal(done[0].response.body, '');
    const url = done[0].response.headers.Location;
    assert(/^http:\/\/mkc-ptb-setup\.invalid\/status\?code=[A-Z_]+$/.test(url));
    assert(!url.includes(secret));
    return run({ url, method: 'GET' }, values, storage, { ...options, returnRedirect: true });
  }
  return done[0];
}
function open(values) { return run({ url: origin + '/', method: 'GET' }, values); }

test('status distinguishes waiting for 307 from an observed result and hides route capabilities', () => {
  for (const state of ['awaiting_native_redirect', 'redirect_guard_error', 'backend_response']) {
    const values = new Map([[configKey, JSON.stringify({ enabled: true, backend_origin: 'https://mkc-photobooth.onrender.com', backend_token: secret })],
      ['MKC_PTB_LAST_BRIDGE_V1', JSON.stringify({ build: '20261207_m0_m1_28', state: 'backend_update_required' })],
      ['MKC_PTB_LAST_RETURN_V1', JSON.stringify({ state, transport: 'http_redirect', profile: 'legacy',
        response_protocol: 'json', http_status: state === 'awaiting_native_redirect' ? 307 : 200,
        observer_seen: state === 'backend_response', ticket: 'PRIVATE_TICKET', Location: 'PRIVATE_URL' })]]);
    const response = run({ url: origin + '/status', method: 'GET' }, values).response;
    const report = JSON.parse(response.body);
    assert.equal(report.last_capture.build, '20261207_m0_m1_28');
    assert.equal(report.last_capture.state, 'backend_update_required');
    assert.equal(report.last_return.state, state); assert.equal(report.last_return.transport, 'http_redirect');
    assert.equal(report.last_return.observer_seen, state === 'backend_response');
    assert.equal(report.last_return.http_status, state === 'awaiting_native_redirect' ? 307 : 200);
    assert(!response.body.includes('PRIVATE')); assert(!response.body.includes(secret));
  }
});
function save(values, { token = secret, nonce, browserOrigin = origin, profile, mode } = {}, options = {}) {
  const expected = nonce === undefined ? JSON.parse(values.get(nonceKey)).value : nonce;
  return run({ url: origin + '/save', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: browserOrigin },
    body: 'nonce=' + encodeURIComponent(expected) + '&token=' + encodeURIComponent(token) +
      (profile === undefined ? '' : '&profile=' + encodeURIComponent(profile)) + (mode === undefined ? '' : '&mode=' + encodeURIComponent(mode)) }, values, true, options);
}

test('source check is explicit, reversible and preserves the current token, profile and session', () => {
  const values = new Map(); open(values); save(values);
  previewSession(values); const previous = values.get('MKC_PTB_ACTIVE_SESSION_V1');
  for (const mode of ['source_check', 'photobooth']) {
    open(values);
    const response = save(values, { mode, token: '' }).response;
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).capture_mode, mode);
    const config = JSON.parse(values.get(configKey));
    assert.equal(config.diagnostic_source_check, mode === 'source_check');
    assert.equal(config.backend_token, secret);
    assert.equal(values.get('MKC_PTB_ACTIVE_SESSION_V1'), previous);
  }
  open(values); const previousConfig = values.get(configKey);
  assert.equal(save(values, { mode: 'PRIVATE_INVALID', token: '' }).response.status, 400);
  assert.equal(values.get(configKey), previousConfig);
});

test('local setup saves only owner configuration and never echoes or transmits its token', () => {
  const values = new Map([[configKey, JSON.stringify({ backend_token: secret })]]);
  const page = open(values);
  assert.equal(page.response.status, 200);
  assert.equal(page.response.headers['Cache-Control'], 'no-store');
  assert(!page.response.body.includes(secret));
  assert(page.response.body.includes('type="password"'));
  const response = save(values);
  assert.equal(response.response.status, 200);
  assert(!response.response.body.includes(secret));
  const config = JSON.parse(values.get(configKey));
  assert.equal(config.backend_origin, 'https://mkc-photobooth.onrender.com');
  assert.equal(config.backend_token, secret);
  assert.deepEqual(config.filter_path, ['data', 'filter_id']);
  assert.deepEqual(config.image_path, ['data', 'image_url']);
  assert.equal(config.allow_image_url, true);
  assert.equal(config.response_profile_status, 'compatibility-candidate-not-device-verified');
  assert.equal(config.response_template.result.outputUrl, '$MKC_PREVIEW_URL');
  assert.equal(values.get('MKC_PTB_ACTIVE_SESSION_V1'), 'null');
  assert.equal(save(values, { nonce: 'replayed' }).response.status, 403);
});

test('POST results redirect to a separate safe GET without a token or nonce in the URL or body', () => {
  const values = new Map(); open(values);
  const nonce = JSON.parse(values.get(nonceKey)).value;
  const response = save(values, {}, { returnRedirect: true }).response;
  assert.equal(response.status, 303);
  assert.equal(response.body, '');
  assert.equal(response.headers.Location, origin + '/status?code=SAVED');
  assert(!JSON.stringify(response).includes(secret));
  assert(!JSON.stringify(response).includes(nonce));
  const result = run({ url: response.headers.Location, method: 'GET' }, values).response;
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(result.body).configuration, 'stored');
  assert.equal(JSON.parse(result.body).setup_result, 'SAVED');
});

test('status is read-only and exposes only allowlisted metadata from private storage', () => {
  const values = new Map(); open(values); save(values);
  values.set('MKC_PTB_LAST_BRIDGE_V1', JSON.stringify({ build: secret, state: 'backend_transport_error',
    phase: secret, transport_error: secret, response_body_kind: secret, backend_http_status: 999,
    backend_error_code: secret, received: -1, elapsed_ms: 999999,
    token: secret, image_url: 'https://private.invalid/' + secret }));
  const before = [...values];
  const response = run({ url: origin + '/status', method: 'GET' }, values).response;
  const status = JSON.parse(response.body);
  assert.equal(status.setup_build, '20261207_m0_m1_28');
  assert.equal(status.configuration, 'stored');
  assert.equal(status.last_capture.state, 'backend_transport_error');
  assert.equal(status.last_capture.build, 'unknown');
  assert.equal(status.last_capture.backend_http_status, null);
  assert.equal(status.last_capture.backend_error_code, null);
  assert.equal(status.last_capture.transport_error, null);
  assert(!response.body.includes(secret));
  assert(!response.body.includes('private.invalid'));
  assert.deepEqual([...values], before);
});

test('a saved query parameter cannot claim that a missing or invalid configuration was stored', () => {
  for (const value of [undefined, '{PRIVATE_EXCEPTION', JSON.stringify({ backend_token: secret })]) {
    const values = new Map();
    if (value !== undefined) values.set(configKey, value);
    const response = run({ url: origin + '/status?code=SAVED', method: 'GET' }, values).response;
    assert.equal(response.status, 500);
    assert.equal(JSON.parse(response.body).setup_result, 'CONFIG_VERIFY_FAILED');
    assert(!response.body.includes(secret));
    assert(!response.body.includes('PRIVATE_EXCEPTION'));
  }
});

test('status reads the bridge outcome across scripts without revealing credentials or native fields', () => {
  const values = new Map(); open(values); save(values);
  const result = [];
  const bridge = fs.readFileSync(path.join(__dirname, '../scripts/ptb_image_bridge.js'), 'utf8');
  vm.runInNewContext(bridge, {
    $request: { url: 'https://api.locketcamera.com/generateFilteredImage', method: 'POST',
      headers: { 'User-Agent': 'Locket/TEST', 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { filter_id: 'mkc_ptb_noel_4', image_url: 'https://images.example.test/PRIVATE' } }) },
    $persistentStore: { read: key => values.get(key), write: (value, key) => { values.set(key, value); return true; } },
    $httpClient: { post: (options, callback) => callback(null, { status: 401 }, JSON.stringify({ error: { code: 'UNAUTHORIZED', message: secret } })) },
    console: { log() {} }, $done: value => result.push(value)
  }, { timeout: 1000 });
  assert.equal(result.length, 1);
  assert.equal(result[0].response.status, 503);
  const response = run({ url: origin + '/status', method: 'GET' }, values).response;
  const status = JSON.parse(response.body);
  assert.equal(status.last_capture.phase, 'create_session');
  assert.equal(status.last_capture.backend_http_status, 401);
  assert.equal(status.last_capture.backend_error_code, 'UNAUTHORIZED');
  assert(!response.body.includes(secret));
  assert(!response.body.includes('PRIVATE'));
});

test('wrong nonce, expired setup and cross-origin forms cannot set credentials', () => {
  for (const variant of ['nonce', 'expired', 'origin', 'token']) {
    const values = new Map(); open(values);
    let options = {};
    if (variant === 'nonce') options.nonce = 'wrong';
    if (variant === 'expired') values.set(nonceKey, JSON.stringify({ value: 'expired', expires: 1 }));
    if (variant === 'origin') options.browserOrigin = 'https://attacker.invalid';
    if (variant === 'token') options.token = 'bad';
    const response = save(values, options);
    assert.notEqual(response.response.status, 200);
    assert(!values.has(configKey));
    assert(!response.response.body.includes(secret));
  }
});

test('local setup scope is exact and unsupported storage or methods fail safely', () => {
  for (const url of ['https://mkc-ptb-setup.invalid/', origin + '.evil/', 'http://other.invalid/', origin + '/save?secret=1']) {
    assert.deepEqual(run({ url, method: 'GET' }), {});
  }
  assert.equal(run({ url: origin + '/', method: 'GET' }, new Map(), false).response.status, 500);
  assert.equal(run({ url: origin + '/favicon.ico', method: 'GET' }).response.status, 204);
  assert.equal(run({ url: origin + '/', method: 'PUT' }).response.status, 405);
});

test('setup completes on a store that rejects empty-string writes', () => {
  const values = new Map(); open(values);
  const writes = [];
  const response = save(values, {}, { write(value, key, store) {
    writes.push(value);
    if (value === '') return false;
    store.set(key, value); return true;
  } });
  assert.equal(response.response.status, 200);
  assert(!writes.includes(''));
  assert.equal(JSON.parse(values.get(configKey)).backend_token, secret);
  assert.equal(save(values, { nonce: 'replayed' }).response.status, 403);
});

test('read-back verifies stored credentials when write returns false or undefined', () => {
  for (const result of [false, undefined]) {
    const values = new Map(); open(values);
    const trace = [];
    const response = save(values, { token: '\n ' + secret + '\r\n' }, { trace, write(value, key, store) {
      store.set(key, value); return result;
    } });
    assert.equal(response.response.status, 200);
    assert.equal(JSON.parse(values.get(configKey)).backend_token, secret);
    assert(trace.some(log => JSON.parse(log.slice('[MKC-PTB-SETUP] '.length)).state === 'saved'));
  }
});

test('an acknowledged but missing configuration write cannot produce a success page', () => {
  const oldConfig = JSON.stringify({ backend_token: 'OLD_PRIVATE_VALUE' });
  const values = new Map([[configKey, oldConfig]]); open(values);
  const response = save(values, {}, { write(value, key, store) {
    if (key !== configKey) store.set(key, value);
    return true;
  } });
  assert.equal(response.response.status, 500);
  assert(response.response.body.includes('CONFIG_VERIFY_FAILED'));
  assert(!response.response.body.includes('OLD_PRIVATE_VALUE'));
  assert.equal(values.get(configKey), oldConfig);
});

test('ASCII URL-encoded byte bodies and an opaque Safari origin still require the nonce', () => {
  for (const variant of ['buffer', 'typed', 'arraybuffer', 'bodyBytes', 'emptyBodyWithBytes']) {
    const values = new Map(); open(values);
    const nonce = JSON.parse(values.get(nonceKey)).value;
    const bytes = Buffer.from('nonce=' + nonce + '&token=' + encodeURIComponent(secret));
    const request = { url: origin + '/save', method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Origin: 'null' } };
    if (variant === 'buffer') request.body = bytes;
    if (variant === 'typed') request.body = Uint8Array.from(bytes);
    if (variant === 'arraybuffer') request.body = Uint8Array.from(bytes).buffer;
    if (variant === 'bodyBytes') request.bodyBytes = Uint8Array.from(bytes).buffer;
    if (variant === 'emptyBodyWithBytes') { request.body = ''; request.bodyBytes = Uint8Array.from(bytes).buffer; }
    const response = run(request, values);
    assert.equal(response.response.status, 200, variant);
    assert.equal(JSON.parse(values.get(configKey)).backend_token, secret);
  }
  const values = new Map(); open(values);
  assert.equal(save(values, { browserOrigin: 'null', nonce: 'wrong' }).response.status, 403);
  assert(!values.has(configKey));
});

test('form diagnostics distinguish absent, invalid and oversized bodies without exposing input', () => {
  const variants = [
    { body: undefined, code: 'FORM_BODY_MISSING' },
    { body: { token: secret }, code: 'FORM_BODY_UNSUPPORTED' },
    { body: 'x'.repeat(4097), code: 'FORM_TOO_LARGE' },
    { body: 'token=%ZZ', code: 'FORM_INVALID' },
    { body: 'token=' + secret + '&token=' + secret, code: 'FORM_INVALID' },
    { body: 'other=' + secret, code: 'FORM_INVALID' }
  ];
  for (const variant of variants) {
    const values = new Map(); open(values);
    const response = run({ url: origin + '/save', method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: variant.body }, values);
    assert(response.response.body.includes(variant.code));
    assert(!response.response.body.includes(secret));
    assert(!values.has(configKey));
  }
});

test('storage failures expose only a fixed stage code and preserve exactly one done call', () => {
  for (const [key, code] of [[nonceKey, 'NONCE_INVALIDATE_FAILED'],
    ['MKC_PTB_ACTIVE_SESSION_V1', 'SESSION_RESET_FAILED'], [configKey, 'CONFIG_WRITE_FAILED']]) {
    const values = new Map(); open(values);
    const response = save(values, {}, { write(value, name, store) {
      if (name === key) throw new Error('PRIVATE_EXCEPTION ' + secret);
      store.set(name, value); return true;
    } });
    assert.equal(response.response.status, 500);
    assert(response.response.body.includes(code));
    assert(!response.response.body.includes(secret));
    assert(!response.response.body.includes('PRIVATE_EXCEPTION'));
  }
  const values = new Map(); open(values);
  values.set(nonceKey, 'invalid JSON PRIVATE_EXCEPTION');
  const response = save(values, { nonce: 'any' });
  assert(response.response.body.includes('NONCE_READ_FAILED'));
  assert(!response.response.body.includes('PRIVATE_EXCEPTION'));
});

function previewSession(values) {
  const session = { session_id: '12345678-abcd-4000-8000-123456789abc', template_id: 'mkc_ptb_noel_4',
    origin: 'https://mkc-photobooth.onrender.com', expires_at: new Date(Date.now() + 60000).toISOString() };
  values.set('MKC_PTB_ACTIVE_SESSION_V1', JSON.stringify(session));
  return session;
}
function previewReceipt(session) {
  return { session_id: session.session_id, template_id: session.template_id, received: 1,
    preview_url: session.origin + '/v1/photobooth/images/' + 'a'.repeat(43) + '.png' };
}

test('preview reads the existing owner session and redirects only to its real image without changing slots', () => {
  const values = new Map(); open(values); save(values);
  const session = previewSession(values), receipt = previewReceipt(session);
  const before = [...values];
  const result = run({ url: origin + '/preview', method: 'GET', headers: { Authorization: 'PRIVATE_NATIVE_AUTH', Cookie: 'PRIVATE_COOKIE' } }, values, true, {
    networkCalls: 1, get(options, callback) {
      assert.equal(options.url, session.origin + '/v1/photobooth/sessions/' + session.session_id);
      assert.equal(options.headers.Authorization, 'Bearer ' + secret);
      assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Authorization']);
      assert(!JSON.stringify(options).includes('PRIVATE_NATIVE_AUTH'));
      assert(!JSON.stringify(options).includes('PRIVATE_COOKIE'));
      callback(null, { status: 200 }, JSON.stringify(receipt));
    }
  }).response;
  assert.equal(result.status, 302);
  assert.equal(result.headers.Location, receipt.preview_url);
  assert.equal(result.headers['Referrer-Policy'], 'no-referrer');
  assert.equal(result.body, '');
  assert(!JSON.stringify(result).includes(secret));
  assert.deepEqual([...values], before);
});

test('preview rejects missing, expired and foreign sessions before any network request', () => {
  for (const variant of ['missing', 'expired', 'foreign', 'invalid_id']) {
    const values = new Map(); open(values); save(values);
    const session = previewSession(values);
    if (variant === 'missing') values.delete('MKC_PTB_ACTIVE_SESSION_V1');
    else {
      if (variant === 'expired') session.expires_at = new Date(1).toISOString();
      if (variant === 'foreign') session.origin = 'https://other.invalid';
      if (variant === 'invalid_id') session.session_id = '../PRIVATE';
      values.set('MKC_PTB_ACTIVE_SESSION_V1', JSON.stringify(session));
    }
    const result = run({ url: origin + '/preview', method: 'GET' }, values).response;
    assert.equal(result.status, 500);
    assert(result.body.includes('PREVIEW_NOT_READY'));
    assert(!result.headers.Location);
    assert(!result.body.includes('PRIVATE'));
  }
});

test('preview errors never echo backend messages, credentials or unapproved image URLs', () => {
  for (const variant of ['network', 'unauthorized', 'expired', 'json', 'foreign', 'oversized']) {
    const values = new Map(); open(values); save(values);
    const session = previewSession(values), receipt = previewReceipt(session);
    if (variant === 'foreign') receipt.preview_url = 'https://private.invalid/' + secret;
    const result = run({ url: origin + '/preview', method: 'GET' }, values, true, {
      networkCalls: 1, get(options, callback) {
        if (variant === 'network') return callback(new Error('PRIVATE_EXCEPTION ' + secret));
        if (variant === 'unauthorized') return callback(null, { status: 401 }, secret);
        if (variant === 'expired') return callback(null, { status: 404 }, secret);
        callback(null, { status: 200 }, variant === 'json' ? 'PRIVATE_INVALID' : variant === 'oversized' ? 'x'.repeat(16385) : JSON.stringify(receipt));
      }
    }).response;
    assert.equal(result.status, 503);
    assert(result.body.includes('PREVIEW_'));
    assert(!result.headers.Location);
    assert(!result.body.includes(secret));
    assert(!result.body.includes('PRIVATE'));
  }
});

test('preview timeout and late callbacks still finish exactly once', () => {
  const values = new Map(); open(values); save(values);
  const session = previewSession(values);
  let timeout;
  const result = run({ url: origin + '/preview', method: 'GET' }, values, true, {
    networkCalls: 1, extra: { setTimeout(fn) { timeout = fn; return 1; }, clearTimeout() {} },
    get(options, callback) { timeout(); callback(null, { status: 200 }, JSON.stringify(previewReceipt(session))); }
  }).response;
  assert.equal(result.status, 503);
  assert(result.body.includes('PREVIEW_TIMEOUT'));
});

test('preview method and URL scope are exact and never accept a user-supplied image locator', () => {
  for (const url of [origin + '/preview?url=https://private.invalid/', origin + '/preview/extra', origin + '/preview#token=PRIVATE']) {
    assert.deepEqual(run({ url, method: 'GET' }), {});
  }
  assert.equal(run({ url: origin + '/preview', method: 'POST' }).response.status, 405);
});

test('status exposes only fixed return metadata and never the private pending response', () => {
  const values = new Map(); open(values); save(values);
  values.set('MKC_PTB_PENDING_RETURN_V1', JSON.stringify({ body: secret, nonce: secret, session_id: secret }));
  values.set('MKC_PTB_LAST_RETURN_V1', JSON.stringify({ state: 'backend_response', http_status: 200, received: 4,
    profile: 'minimal', backend_marker: true, observer_seen: true,
    body: secret, url: 'https://private.invalid/' + secret, nonce: secret }));
  const response = run({ url: origin + '/status', method: 'GET' }, values).response;
  assert.deepEqual(JSON.parse(response.body).last_return, { state: 'backend_response', recorded_at: null, http_status: 200, received: 4,
    profile: 'minimal', backend_marker: true, observer_seen: true, error_code: null,
    transport: null, transport_error: null, response_body_kind: null, elapsed_ms: null, response_protocol: null });
  assert(!response.body.includes(secret));
  assert(!response.body.includes('private.invalid'));
});

test('profile changes reuse the stored owner token and preserve an active frame', () => {
  const values = new Map(); open(values); save(values);
  previewSession(values);
  const session = values.get('MKC_PTB_ACTIVE_SESSION_V1');
  for (const profile of ['minimal', 'legacy']) {
    const page = open(values).response.body;
    assert(page.includes('<select id="profile"'));
    assert(!page.includes(secret));
    const response = save(values, { token: '', profile }).response;
    assert.equal(response.status, 200);
    const config = JSON.parse(values.get(configKey));
    assert.equal(config.backend_token, secret);
    assert.equal(config.response_profile, profile);
    assert.equal(JSON.parse(response.body).response_profile, profile);
    assert.equal(values.get('MKC_PTB_ACTIVE_SESSION_V1'), session);
    assert(!response.body.includes(secret));
    if (profile === 'minimal') assert.deepEqual(config.response_template,
      { result: { data: { output_url: '$MKC_PREVIEW_URL' } } });
  }
  open(values); save(values, { token: 'another_synthetic_key_'.repeat(3) });
  assert.equal(values.get('MKC_PTB_ACTIVE_SESSION_V1'), 'null');
});

test('empty tokens require an existing valid configuration and invalid profile changes are rejected', () => {
  for (const prior of [undefined, '{PRIVATE', JSON.stringify({ backend_token: secret })]) {
    const values = new Map();
    if (prior !== undefined) values.set(configKey, prior);
    open(values);
    assert.notEqual(save(values, { token: '', profile: 'minimal' }).response.status, 200);
    assert.equal(values.get(configKey), prior);
  }
  for (const variant of ['invalid', 'nonce', 'duplicate']) {
    const values = new Map(); open(values); save(values); open(values);
    const prior = values.get(configKey);
    const result = variant === 'duplicate' ? run({ url: origin + '/save', method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
      body: 'nonce=' + JSON.parse(values.get(nonceKey)).value + '&profile=minimal&profile=legacy' }, values)
      : save(values, { token: '', profile: variant === 'invalid' ? 'PRIVATE_PROFILE' : 'minimal',
        ...(variant === 'nonce' ? { nonce: 'wrong' } : {}) });
    assert.notEqual(result.response.status, 200);
    assert(!result.response.body.includes('PRIVATE_PROFILE'));
    assert.equal(values.get(configKey), prior);
  }
});

test('status distinguishes a fetched result from an observed native response and sanitizes relay metadata', () => {
  const values = new Map(); open(values); save(values);
  for (const unsafe of [false, true]) {
    values.set('MKC_PTB_LAST_RETURN_V1', JSON.stringify({ state: 'result_ready', received: 4, http_status: 200,
      profile: 'legacy', backend_marker: true, observer_seen: false, transport: unsafe ? secret : 'http_client',
      transport_error: unsafe ? secret : 'tls', response_body_kind: unsafe ? secret : 'typed_array',
      elapsed_ms: unsafe ? 999999 : 83, body: secret, ticket: secret, session_id: secret }));
    const response = run({ url: origin + '/status', method: 'GET' }, values).response;
    const last = JSON.parse(response.body).last_return;
    assert.equal(last.state, 'result_ready');
    assert.equal(last.observer_seen, false);
    assert.equal(last.transport, unsafe ? null : 'http_client');
    assert.equal(last.transport_error, unsafe ? null : 'tls');
    assert.equal(last.response_body_kind, unsafe ? null : 'typed_array');
    assert.equal(last.elapsed_ms, unsafe ? null : 83);
    assert(!response.body.includes(secret));
  }
});

test('delivery reads existing session counters without fetching images or exposing private backend fields', () => {
  const values = new Map(); open(values); save(values);
  const session = previewSession(values), receipt = previewReceipt(session);
  receipt.image_delivery = [{ received: 1, get_started: 1, get_completed: 1, head_started: 0, head_completed: 0,
    last_client: 'locket', last_requested_at: '2026-12-06T23:04:27.694Z', token: secret, url: receipt.preview_url }];
  const before = [...values];
  const response = run({ url: origin + '/delivery', method: 'GET', headers: { Authorization: 'PRIVATE_NATIVE', Cookie: 'PRIVATE_COOKIE' } }, values, true, {
    networkCalls: 1, get(options, callback) {
      assert.equal(options.url, session.origin + '/v1/photobooth/sessions/' + session.session_id);
      assert.equal(options.headers.Authorization, 'Bearer ' + secret);
      assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Authorization']);
      assert(!JSON.stringify(options).includes('PRIVATE'));
      callback(null, { status: 200 }, JSON.stringify(receipt));
    }
  }).response;
  assert.equal(response.status, 200);
  const report = JSON.parse(response.body);
  assert.equal(report.state, 'delivery_checked');
  assert.equal(report.client_is_hint_only, true);
  assert.equal(report.received, 1);
  assert.equal(report.image_delivery[0].get_completed, 1);
  assert.deepEqual(Object.keys(report.image_delivery[0]).sort(), ['get_completed', 'get_started', 'head_completed', 'head_started', 'last_client', 'last_requested_at', 'received']);
  for (const privateValue of [secret, session.session_id, receipt.preview_url, 'PRIVATE']) assert(!response.body.includes(privateValue));
  assert.deepEqual([...values], before);
});

test('delivery rejects old servers, malformed counts and expired receipts instead of claiming an image download', () => {
  for (const variant of ['old', 'slot', 'count', 'completed', 'expired', 'network', 'json']) {
    const values = new Map(); open(values); save(values);
    const session = previewSession(values), receipt = previewReceipt(session);
    receipt.image_delivery = [{ received: 1, get_started: 0, get_completed: 0, head_started: 0, head_completed: 0,
      last_client: 'PRIVATE_UA', last_requested_at: secret }];
    if (variant === 'old') delete receipt.image_delivery;
    if (variant === 'slot') receipt.image_delivery[0].received = 2;
    if (variant === 'count') receipt.image_delivery[0].get_started = 1000;
    if (variant === 'completed') receipt.image_delivery[0].get_completed = 1;
    const response = run({ url: origin + '/delivery', method: 'GET' }, values, true, {
      networkCalls: 1, get(options, callback) {
        callback(variant === 'network' ? new Error('PRIVATE_NETWORK') : null,
          { status: variant === 'expired' ? 404 : 200 }, variant === 'json' ? '{PRIVATE_JSON' : JSON.stringify(receipt));
      }
    }).response;
    assert.equal(response.status, 503, variant);
    assert.equal(JSON.parse(response.body).state, variant === 'old' ? 'BACKEND_UPDATE_REQUIRED' : variant === 'expired' ? 'PREVIEW_EXPIRED' : variant === 'network' ? 'PREVIEW_NETWORK' : 'PREVIEW_RESPONSE_INVALID');
    assert(!response.body.includes(secret));
    assert(!response.body.includes('PRIVATE'));
  }
  const values = new Map(); open(values); save(values);
  assert.equal(run({ url: origin + '/delivery', method: 'POST' }, values).response.status, 405);
  assert.deepEqual(run({ url: origin + '/delivery?url=PRIVATE', method: 'GET' }, values), {});
});

test('status only exposes fixed request negotiation enums and response protocol labels', () => {
  const values = new Map(); open(values); save(values);
  for (const unsafe of [false, true]) {
    values.set('MKC_PTB_LAST_BRIDGE_V1', JSON.stringify({ build: '20261207_m0_m1_27', state: 'captured',
      native_accept: unsafe ? secret : 'event_stream', native_filter_type: unsafe ? secret : 'cutout' }));
    values.set('MKC_PTB_LAST_RETURN_V1', JSON.stringify({ state: 'result_ready', response_protocol: unsafe ? secret : 'sse' }));
    const response = run({ url: origin + '/status', method: 'GET' }, values).response;
    const report = JSON.parse(response.body);
    assert.equal(report.last_capture.native_accept, unsafe ? 'unknown' : 'event_stream');
    assert.equal(report.last_capture.native_filter_type, unsafe ? 'unknown' : 'cutout');
    assert.equal(report.last_return.response_protocol, unsafe ? null : 'sse');
    assert(!response.body.includes(secret));
  }
});
