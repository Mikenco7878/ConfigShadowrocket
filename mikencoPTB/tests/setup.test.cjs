const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/ptb_backend_setup.js'), 'utf8');
const origin = 'http://mkc-ptb-setup.invalid';
const configKey = 'MKC_PTB_BACKEND_CONFIG_V1', nonceKey = 'MKC_PTB_SETUP_NONCE_V1';
const secret = 'AbCd+/'.repeat(7) + '==';

function run(request, values = new Map(), storage = true) {
  const done = [], logs = []; let network = 0;
  const context = { $request: request, $done: value => done.push(JSON.parse(JSON.stringify(value))),
    console: { log: value => logs.push(value) },
    $httpClient: { post: () => { network++; }, get: () => { network++; } } };
  if (storage) context.$persistentStore = { read: key => values.get(key), write: (value, key) => { values.set(key, value); return true; } };
  vm.runInNewContext(source, context, { timeout: 1000 });
  assert.equal(done.length, 1);
  assert.equal(network, 0);
  assert.equal(logs.length, 0);
  return done[0];
}
function open(values) { return run({ url: origin + '/', method: 'GET' }, values); }
function save(values, { token = secret, nonce, browserOrigin = origin } = {}) {
  const expected = nonce === undefined ? JSON.parse(values.get(nonceKey)).value : nonce;
  return run({ url: origin + '/save', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: browserOrigin },
    body: 'nonce=' + encodeURIComponent(expected) + '&token=' + encodeURIComponent(token) }, values);
}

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
  assert.equal(values.get('MKC_PTB_ACTIVE_SESSION_V1'), '');
  assert.equal(save(values, { nonce: 'replayed' }).response.status, 403);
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
  assert.equal(run({ url: origin + '/', method: 'GET' }, new Map(), false).response.status, 400);
  assert.equal(run({ url: origin + '/favicon.ico', method: 'GET' }).response.status, 204);
  assert.equal(run({ url: origin + '/', method: 'PUT' }).response.status, 405);
});
