const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { summarizeHar } = require('../tools/summarize-image-har.cjs');
const { startServer } = require('../tools/serve-ptb.cjs');
const base = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(base, file), 'utf8');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const rcUrl = 'https://firebaseremoteconfig.googleapis.com/v1/projects/locket-4252a/namespaces/firebase:fetch';
const imageUrl = 'https://api.locketcamera.com/generateFilteredImage';
const id = 'mkc_ptb_noel_4';
const uiFilterId = 'okay_wig';
const groupTitle = 'Photobooth MKC ' + String.fromCodePoint(0x1f4f8);
const selectionFlags = ['camera_filters_enabled', 'camera_filter_enabled', 'filter_selection_enabled',
  'camera_filter_sheet_selection_enabled', 'sheet_filters_selectable', 'dismiss_filter_sheet_on_select'];

function run(file, request, response, argument, globals = {}) {
  const results = [], logs = [];
  const context = { $request: request, $argument: argument, $done: value => results.push(value), console: { log: line => logs.push(line) }, ...globals };
  if (response !== undefined) context.$response = response;
  vm.runInNewContext(read(file), context, { timeout: 1000 });
  assert.equal(results.length, 1, '$done must be called exactly once');
  return { result: JSON.parse(JSON.stringify(results[0])), logs };
}
function remote(entries, argument = undefined, request = { url: rcUrl, headers: { 'User-Agent': 'Locket/TEST' } }) {
  return run('scripts/forceLocketGold.js', request, { body: JSON.stringify({ entries }) }, argument);
}
function configOf(result) { return JSON.parse(JSON.parse(result.body).entries.camera_filter_config); }
function upstream() {
  return { show_filter_button: false, picker_filters: ['server_only', 'okay_wig'], sheet_filters: [
    { title: { en: 'Server only', vi: 'Server' }, filter_ids: ['server_only'], metadata: { untouched: true } },
    { title: { en: 'Goofy (Filters and AI coming soon)' }, filter_ids: ['new_goofy'] }
  ], remote_filters: [{ id: 'server_only', name: 'Existing', custom: { keep: true } }], future_field: { keep: true } };
}

test('output outside the filter config and explicit selection flags keeps the baseline', () => {
  const output = JSON.parse(remote({}, 'debug').result.body);
  delete output.entries.camera_filter_config;
  for (const key of selectionFlags) {
    assert.equal(output.entries[key], 'true');
    delete output.entries[key];
  }
  // Captured locally before edits using an empty entries response and synthetic UA.
  assert.equal(hash(JSON.stringify(output)), '393100575521a7408139f615c91aecd3601f68a1914d89bc74515c0350b2ad8f');
  assert.equal(hash(fs.readFileSync(path.join(base, 'scripts/revenuecat.js'))), '88fce7d32a2ceeeecdac1bcd633a7006a184de28bae66f252c1ecf5d71a8f707');
  assert.equal(hash(fs.readFileSync(path.join(base, 'scripts/deleteHeader.js'))), 'f2352ff9dc0b22037463c38ef316658165584119ccd1c6d9d2baa0d7036fba97');
});

test('registration preserves upstream definitions, groups, unknown fields and original filters', () => {
  const original = upstream();
  const { result, logs } = remote({ camera_filter_config: JSON.stringify(original), unrelated: 'keep' });
  const config = configOf(result);
  assert.deepEqual(config.remote_filters.slice(0, -1), original.remote_filters);
  assert.deepEqual(config.future_field, original.future_field);
  assert.deepEqual(config.sheet_filters[1], original.sheet_filters[0]);
  assert.equal(config.sheet_filters[2].filter_ids[0], 'new_goofy');
  assert(config.sheet_filters[2].filter_ids.includes('okay_wig'));
  assert.equal(config.sheet_filters[0].title.en, 'Photobooth MKC 📸');
  assert(config.picker_filters.includes('server_only'));
  const defaults = configOf(remote({}, 'debug').result);
  for (const oldId of defaults.picker_filters) assert(config.picker_filters.includes(oldId));
  assert.equal(config.picker_filters.filter(value => value === uiFilterId).length, 1);
  assert.deepEqual(config.sheet_filters.find(group => group.title.en === 'Photobooth MKC 📸'), { title: { en: 'Photobooth MKC 📸' }, filter_ids: [id, uiFilterId] });
  assert.equal(config.remote_filters.at(-1).id, id);
  assert.equal(JSON.parse(result.body).entries.unrelated, 'keep');
  assert.equal(logs.length, 0);
});

test('direct group registration is idempotent', () => {
  const once = remote({ camera_filter_config: JSON.stringify(upstream()) });
  const twice = remote(JSON.parse(once.result.body).entries);
  assert.deepEqual(configOf(twice.result), configOf(once.result));
  assert.equal(configOf(twice.result).picker_filters.filter(value => value === uiFilterId).length, 1);
});

test('direct declarations work without an upstream filter config', () => {
  for (const entries of [{}, { camera_filter_config: '{}' }]) {
    const { result, logs } = remote(entries);
    const configured = configOf(result);
    assert.equal(configured.sheet_filters[0].title.en, groupTitle);
    assert.deepEqual(configured.sheet_filters[0].filter_ids, [id, uiFilterId]);
    assert(configured.picker_filters.includes(uiFilterId));
    assert(configured.picker_filters.includes(id));
    assert.equal(configured.filters[0].name, 'Noel 4 ảnh');
    assert.equal(logs.length, 0);
  }
});

test('Noel candidate includes its own name and thumbnail, with an unchanged native fallback', () => {
  const configured = configOf(remote({}).result);
  const existingIds = new Set(configured.sheet_filters.slice(1).flatMap(group => group.filter_ids));
  const mkc = configured.sheet_filters[0];
  assert(mkc.filter_ids.length > 0);
  assert(mkc.filter_ids.some(filterId => existingIds.has(filterId)));
  assert.equal(configured.picker_filters.length, 36);
  assert.equal(new Set(configured.picker_filters).size, 36);
  assert(configured.picker_filters.includes(id));
  const manifest = JSON.parse(read('assets/mkc_ptb_noel_4.template.json'));
  assert(mkc.filter_ids.includes(manifest.registration.ui_placeholder_filter_id));
  assert.equal(manifest.registration.catalog_definition_emitted, true);
  assert.equal(manifest.registration.custom_filter_registered, true);
  assert.equal(manifest.registration.backend_connected, true);
  assert.equal(manifest.backend_candidate.capture_device_verified, true);
  assert.equal(manifest.backend_candidate.response_profile_device_verified, false);
  assert.equal(manifest.device_observation.native_preview_visible, false);
  assert.equal(manifest.registration.device_verified, false);
  for (const key of ['remoteFilters', 'remote_filters', 'filters']) {
    assert.equal(configured[key].length, 1);
    const frame = configured[key][0];
    assert.equal(frame.id, id);
    assert.equal(frame.uid, id);
    assert.equal(frame.name, 'Noel 4 ảnh');
    assert.equal(frame.category, groupTitle);
    assert.equal(frame.prompt, id);
    assert.equal(frame.imageUrl, manifest.production_overlay.url);
    assert.equal(frame.iconUrl, manifest.thumbnail.url);
    assert.equal(frame.icon.remoteImage, manifest.thumbnail.url);
    assert.equal(new URL(frame.imageUrl).pathname.split('/').at(-1), manifest.production_overlay.file);
    assert.equal(frame.type, 'normal');
    assert.equal(frame.filterType, 'normal');
    assert.equal(frame.overlay, true);
    assert.equal(frame.overlayImageUrl, manifest.production_overlay.url);
    assert.equal(frame.overlayImageURL, manifest.production_overlay.url);
    assert.equal(frame.outputUrl, null);
    assert.equal(frame.productUrl, null);
    assert(!configured[key].some(filter => filter.id === uiFilterId), 'never rename the native fallback');
  }
});

test('incompatible live values are preserved and never used for guessed registration', () => {
  for (const value of ['broken', '[]', 'null', JSON.stringify({ picker_filters: { keep: true }, sheet_filters: ['live'] })]) {
    const { result } = remote({ camera_filter_config: value });
    const returned = JSON.parse(result.body).entries.camera_filter_config;
    if (value.startsWith('{')) {
      const original = JSON.parse(value), actual = JSON.parse(returned);
      for (const key of Object.keys(original)) assert.deepEqual(actual[key], original[key]);
    } else assert.equal(returned, value);
    assert(!returned.includes(id));
  }
});

test('removed RC arguments no longer select diagnostic or control modes', () => {
  const expected = configOf(remote({}).result);
  for (const argument of [undefined, null, {}, '', 'debug', 'ptb-register', 'ptb-register-control', 'ptb-observe']) {
    const { result, logs } = remote({}, argument);
    assert.deepEqual(configOf(result), expected);
    assert.equal(logs.length, 0);
    assert(!configOf(result).sheet_filters.some(group => group.title.en === 'MKC \u2014 Ki\u1ec3m tra UI'));
  }
});

test('MKC group leads the sheet while live groups retain their metadata and order', () => {
  const original = upstream();
  original.sheet_filters.push({ title: { en: 'Another live group' }, filter_ids: ['live_more'], keep: { marker: true } });
  const configured = configOf(remote({ camera_filter_config: JSON.stringify(original) }).result);
  assert.equal(configured.sheet_filters[0].title.en, groupTitle);
  assert.deepEqual(configured.sheet_filters.slice(1, 4).map(group => group.title), original.sheet_filters.map(group => group.title));
  assert.deepEqual(configured.sheet_filters[1], original.sheet_filters[0]);
  assert.deepEqual(configured.sheet_filters[3], original.sheet_filters[2]);
});

test('catalog candidate leaves unrelated upstream fields intact', () => {
  const original = { pickerFilters: ['live'], sheetFilters: [], customCatalog: { keep: true } };
  const configured = configOf(remote({ camera_filter_config: JSON.stringify(original) }).result);
  for (const key of Object.keys(original)) assert.deepEqual(configured[key], original[key]);
  assert(configured.picker_filters.includes(uiFilterId));
  assert.equal(configured.remoteFilters[0].id, id);
  assert.equal(configured.filters[0].id, id);
});

test('catalog merge preserves unsupported server schemas without reinterpreting them', () => {
  for (const value of [null, 'opaque', { server_only: { future: 'keep' } }, [null], ['legacy'], [{ unknown: 'keep' }]]) {
    const original = upstream();
    original.remote_filters = value;
    const configured = configOf(remote({ camera_filter_config: JSON.stringify(original) }).result);
    assert.deepEqual(configured.remote_filters, original.remote_filters);
    assert.equal(configured.remoteFilters[0].id, id);
    assert.equal(configured.filters[0].id, id);
    assert.equal(configured.sheet_filters[0].title.en, 'Photobooth MKC 📸');
    assert.deepEqual(configured.sheet_filters[0].filter_ids, [id, uiFilterId]);
    assert(configured.picker_filters.includes(uiFilterId));
  }
});

test('catalog merge preserves native definitions and refreshes only MKC metadata without duplicates', () => {
  const original = upstream();
  for (const key of ['remoteFilters', 'remote_filters', 'filters']) {
    original[key] = [
      { id: uiFilterId, name: 'Native wig', extra: { keep: true } },
      { uid: 'native_uid_only', name: 'Native UID filter' },
      { id, uid: id, name: 'Old MKC name', server_field: { keep: true } }
    ];
  }
  const once = remote({ camera_filter_config: JSON.stringify(original) });
  const configured = configOf(once.result);
  for (const key of ['remoteFilters', 'remote_filters', 'filters']) {
    assert.deepEqual(configured[key].slice(0, 2), original[key].slice(0, 2));
    assert.equal(configured[key].length, 3);
    assert.equal(configured[key][2].name, 'Noel 4 ảnh');
    assert.deepEqual(configured[key][2].server_field, { keep: true });
  }
  assert.deepEqual(configOf(remote(JSON.parse(once.result.body).entries).result), configured);
});

test('base module does not pass removed registration arguments', () => {
  const line = read('modules/mkc.sgmodule').split(/\r?\n/).find(line => line.startsWith('locket_rc ='));
  assert(!line.includes('argument='));
  assert(line.includes('v=20261207_ui_26'));
  const configured = configOf(remote({}).result);
  assert.equal(configured.sheet_filters[0].title.en, groupTitle);
  assert.equal(configured.filters[0].name, 'Noel 4 ảnh');
});

test('selection flags are strings and both auto-open variants are disabled without altering native items', () => {
  const original = upstream();
  original.open_sheet_immediately = true;
  original.openSheetImmediately = true;
  original.remote_filters.push({ id: uiFilterId, name: 'Native wig', native_field: { keep: true } });
  const entries = Object.fromEntries(selectionFlags.map(key => [key, 'false']));
  entries.camera_filter_config = JSON.stringify(original);
  const { result, logs } = remote(entries);
  const output = JSON.parse(result.body);
  for (const key of selectionFlags) assert.equal(output.entries[key], 'true');
  const configured = configOf(result);
  assert.equal(configured.open_sheet_immediately, false);
  assert.equal(configured.openSheetImmediately, false);
  assert.deepEqual(configured.remote_filters.find(filter => filter.id === uiFilterId), original.remote_filters[1]);
  assert.deepEqual(configured.sheet_filters[0].filter_ids, [id, uiFilterId]);
  assert.equal(configured.filters[0].name, 'Noel 4 ảnh');
  assert.equal(logs.length, 0);
});

test('empty/malformed RC and wrong identity or endpoint pass through', () => {
  for (const body of ['', '{', 'null', '[]', '{"entries":[]}']) {
    assert.deepEqual(run('scripts/forceLocketGold.js', { url: rcUrl, headers: { 'User-Agent': 'Locket/TEST' } }, { body }, 'ptb-register').result, {});
  }
  for (const request of [{ url: rcUrl, headers: {} }, { url: rcUrl, headers: { 'User-Agent': 'Other/1' } }, { url: rcUrl + '/extra', headers: { 'User-Agent': 'Locket/TEST' } }]) {
    assert.deepEqual(remote({}, 'ptb-register', request).result, {});
  }
});

test('RC handler preserves private fields without logging them', () => {
  const original = upstream();
  original.SECRET_DYNAMIC_KEY = 'PRIVATE_CONFIG';
  original.remote_filters[0].SECRET_DYNAMIC_KEY = 'PRIVATE_CATALOG';
  const { result, logs } = remote({ camera_filter_config: JSON.stringify(original) });
  assert.equal(logs.length, 0);
  const configured = configOf(result);
  assert.equal(configured.SECRET_DYNAMIC_KEY, 'PRIVATE_CONFIG');
  assert.equal(configured.remote_filters[0].SECRET_DYNAMIC_KEY, 'PRIVATE_CATALOG');
});

test('RC guards fail open without logs or additional done calls', () => {
  const request = { url: rcUrl, headers: { 'User-Agent': 'Locket/SECRET_UA' } };
  for (const body of ['', '{SECRET_JSON', 'null', '[]', '{"entries":[]}']) {
    const { result, logs } = run('scripts/forceLocketGold.js', request, { body });
    assert.deepEqual(result, {});
    assert.deepEqual(logs, []);
  }
  for (const url of [rcUrl + '/extra', rcUrl.replace('locket-4252a', 'other-project'), rcUrl.replace('https:', 'http:')]) {
    const { result, logs } = remote({}, undefined, { ...request, url });
    assert.deepEqual(result, {});
    assert.deepEqual(logs, []);
  }
});

test('RC identity matching handles header case and preserves unsupported filter groups', () => {
  for (const key of ['User-Agent', 'user-agent', 'USER-AGENT', 'uSeR-aGeNt']) {
    const { result, logs } = remote({}, undefined, { url: rcUrl, headers: { [key]: 'Locket/TEST' } });
    assert(configOf(result).picker_filters.includes(uiFilterId));
    assert.equal(logs.length, 0);
  }
  const original = JSON.stringify({ picker_filters: ['live'], sheet_filters: [{ title: { vi: 'PRIVATE_TITLE' }, filter_ids: ['live'] }] });
  const { result } = remote({ camera_filter_config: original });
  assert.equal(JSON.parse(result.body).entries.camera_filter_config, original);
});

test('RC request probe observes fetch attempts without modifying headers or logging their values', () => {
  const request = { url: rcUrl + '?key=SECRET_QUERY', method: 'POST', headers: {
    'USER-AGENT': 'Locket/SECRET_UA', Authorization: 'SECRET_AUTH', Cookie: 'SECRET_COOKIE', 'If-None-Match': 'SECRET_ETAG'
  }, body: 'SECRET_BODY' };
  const original = JSON.stringify(request);
  const { result, logs } = run('scripts/ptb_rc_fetch_metadata.js', request, undefined, 'metadata');
  assert.deepEqual(result, {});
  assert.equal(JSON.stringify(request), original);
  assert.equal(logs.length, 1);
  assert(!logs[0].includes('SECRET'));
  const report = JSON.parse(logs[0].slice('[MKC-PTB-RC-FETCH] '.length));
  assert.equal(report.user_agent_state, 'locket');
  assert.equal(report.conditional_headers_present, true);
  assert.equal(report.method, 'POST');
  for (const url of [rcUrl + '/extra', rcUrl.replace('locket-4252a', 'other-project'), rcUrl.replace('https:', 'http:')]) {
    assert.deepEqual(run('scripts/ptb_rc_fetch_metadata.js', { ...request, url }, undefined, 'metadata').logs, []);
  }
  assert.deepEqual(run('scripts/ptb_rc_fetch_metadata.js', request, undefined, '').logs, []);
});

test('RC refresh removes only conditional headers on the scoped Locket POST', () => {
  const request = { url: rcUrl + '?key=SECRET_KEY', method: 'POST', body: 'SECRET_BODY', headers: {
    'USER-AGENT': 'Locket/TEST', Authorization: 'SECRET_AUTH', Cookie: 'SECRET_COOKIE',
    'X-Goog-Firebase-Installations-Auth': 'SECRET_INSTALLATION', 'Content-Type': 'application/json',
    'If-None-Match': 'SECRET_ETAG', 'IF-MODIFIED-SINCE': 'SECRET_DATE', 'x-goog-if-none-match': 'SECRET_ETAG_2'
  } };
  const before = JSON.stringify(request);
  const { result, logs } = run('scripts/ptb_rc_fetch_metadata.js', request, undefined, 'refresh');
  assert.equal(JSON.stringify(request), before);
  assert.equal(result.body, undefined);
  for (const key of ['USER-AGENT', 'Authorization', 'Cookie', 'X-Goog-Firebase-Installations-Auth', 'Content-Type']) assert.equal(result.headers[key], request.headers[key]);
  assert.equal(Object.keys(result.headers).length, 5);
  const report = JSON.parse(logs[0].slice('[MKC-PTB-RC-FETCH] '.length));
  assert.equal(report.conditional_headers_removed_count, 3);
  assert.equal(report.mode, 'refresh');
  assert(!logs.join('').includes('SECRET'));
});

test('RC refresh preserves unsupported identities, methods, endpoints and unconditional requests', () => {
  const original = { url: rcUrl, method: 'POST', headers: { 'User-Agent': 'Locket/TEST', 'If-None-Match': 'SECRET_ETAG' } };
  for (const request of [
    { ...original, method: 'GET' },
    { ...original, headers: { 'User-Agent': 'Other/TEST', 'If-None-Match': 'SECRET_ETAG' } },
    { ...original, headers: { 'If-None-Match': 'SECRET_ETAG' } },
    { ...original, url: rcUrl + '/extra' },
    { ...original, headers: { 'User-Agent': 'Locket/TEST' } }
  ]) assert.deepEqual(run('scripts/ptb_rc_fetch_metadata.js', request, undefined, 'refresh').result, {});
});

test('RC processing preserves upstream state and unrelated entries', () => {
  for (const state of ['NO_CHANGE', 'UPDATE', 'EMPTY_CONFIG', 'NO_TEMPLATE', 'PRIVATE_STATE']) {
    const { result, logs } = run('scripts/forceLocketGold.js', { url: rcUrl, headers: { 'User-Agent': 'Locket/TEST' } }, { body: JSON.stringify({ state }) });
    assert.equal(JSON.parse(result.body).state, state);
    assert.equal(logs.length, 0);
  }
  const { result } = remote({ SECRET_DYNAMIC_ENTRY: 'PRIVATE_VALUE', camera_filter_catalog: 'PRIVATE_CATALOG' });
  assert.equal(JSON.parse(result.body).entries.SECRET_DYNAMIC_ENTRY, 'PRIVATE_VALUE');
  assert.equal(JSON.parse(result.body).entries.camera_filter_catalog, 'PRIVATE_CATALOG');
});

function probe(body, type = 'application/json', requestExtra = {}, response) {
  const request = { url: imageUrl + '?token=SECRET_QUERY', method: 'POST', headers: { 'Content-Type': type, Authorization: 'SECRET_AUTH', Cookie: 'SECRET_COOKIE' }, body, ...requestExtra };
  return run('scripts/ptb_image_metadata.js', request, response, 'metadata');
}
function summary(logs) { return JSON.parse(logs[0].slice('[MKC-PTB-M1] '.length)); }

test('image probe emits names/types but no credentials, IDs, image or URL values', () => {
  const input = JSON.stringify({ data: { filter_id: id, image: 'SECRET_BASE64', image_url: 'https://private/?signed=SECRET_SIGNED', sessionId: 'SECRET_SESSION', token: 'SECRET_TOKEN', authorization: { SECRET_NESTED: 'SECRET_NESTED_VALUE' }, SECRET_DYNAMIC_KEY: 'SECRET_VALUE', metadata: { width: 1254 } } });
  const { result, logs } = probe(input);
  assert.deepEqual(result, {});
  const text = logs.join('\n');
  for (const secret of ['SECRET', id, 'https://private/']) assert(!text.includes(secret));
  const value = summary(logs);
  assert.equal(value.path, '/generateFilteredImage');
  assert.equal(value.body_bytes, Buffer.byteLength(input));
  assert(value.fields.some(field => field.name === 'data.filter_id' && field.type === 'string'));
  assert(value.fields.some(field => field.name === 'data.sessionId'));
  assert(value.fields.some(field => field.name === 'data.<other>'));
});

test('M1 identifies image transport and nested carrier fields without logging values', () => {
  const body = JSON.stringify({ data: { filter_id: id,
    image: { base64: 'iVBORw0KGgoSECRET_PNG', url: 'https://private.invalid/?token=SECRET_URL' },
    inputImage: 'data:image/jpeg;base64,SECRET_JPEG', output_image: '/9j/SECRET_JPEG',
    imageData: 'UklGRSECRET_WEBP', token: { image: 'SECRET_CREDENTIAL' } } });
  const value = summary(probe(body).logs);
  assert.equal(value.build, '20261206_m0_m1_15');
  assert.equal(value.mkc_template_in_allowed_fields, true);
  const fields = Object.fromEntries(value.fields.map(field => [field.name, field]));
  assert.equal(fields['data.filter_id'].mkc_template_match, true);
  assert.equal(fields['data.image.base64'].transport, 'png_base64_hint');
  assert.equal(fields['data.image.url'].transport, 'https_url');
  assert.equal(fields['data.inputImage'].transport, 'image_data_url');
  assert.equal(fields['data.output_image'].transport, 'jpeg_base64_hint');
  assert.equal(fields['data.imageData'].transport, 'webp_base64_hint');
  assert(!fields['data.token.image']);
  for (const secret of ['SECRET', id, 'private.invalid', 'data:image/jpeg']) assert(!JSON.stringify(value).includes(secret));
});

test('M1 only reports the persisted bridge setting state and never writes or reveals credentials', () => {
  for (const [raw, expected] of [[undefined, 'missing'], ['', 'missing'], ['{SECRET', 'invalid'],
    ['[]', 'invalid'], [JSON.stringify({ enabled: false, backend_token: 'SECRET_TOKEN' }), 'disabled'],
    [JSON.stringify({ enabled: true, backend_origin: 'https://SECRET.invalid', backend_token: 'SECRET_TOKEN' }), 'enabled']]) {
    let writes = 0;
    const { result, logs } = run('scripts/ptb_image_metadata.js', { url: imageUrl, method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{}' }, undefined, 'metadata', {
      $persistentStore: { read: key => { assert.equal(key, 'MKC_PTB_BACKEND_CONFIG_V1'); return raw; }, write: () => { writes++; } }
    });
    assert.deepEqual(result, {});
    assert.equal(summary(logs).persisted_bridge_config, expected);
    assert.equal(writes, 0);
    assert(!logs.join('').includes('SECRET'));
  }
  assert.equal(summary(probe('{}').logs).persisted_bridge_config, 'unavailable');
});

test('M1 reports only fixed source classes and authorization presence for observed image_url requests', () => {
  for (const [url, expected] of [['https://firebasestorage.googleapis.com/v0/b/private?token=SECRET', 'firebase_storage'],
    ['https://storage.googleapis.com/private?sig=SECRET', 'google_storage'],
    ['https://firebasestorage.googleapis.com.evil/private', 'other_http_origin'],
    ['https://firebasestorage.googleapis.com@evil/private', 'other_http_origin']]) {
    const value = summary(probe(JSON.stringify({ data: { image_url: url, filter_id: id } })).logs);
    assert.equal(value.fields.find(field => field.name === 'data.image_url').source_class, expected);
    assert.equal(value.request_host_class, 'locket_api');
    assert.equal(value.native_bearer_present, false);
    assert(!JSON.stringify(value).includes('SECRET'));
    assert(!JSON.stringify(value).includes('private?'));
  }
  const result = probe('{}', 'application/json', { headers: { 'Content-Type': 'application/json', Authorization: 'Bearer SECRET_NATIVE' } });
  assert.equal(summary(result.logs).native_bearer_present, true);
  assert(!result.logs.join('').includes('SECRET_NATIVE'));
});

test('M1 handles photo envelopes above 2 MiB and allowlists error labels without exporting messages', () => {
  const body = JSON.stringify({ data: { image: 'A'.repeat(2 * 1024 * 1024 + 32) } });
  const value = summary(probe(body).logs);
  assert.equal(value.body_state, 'json_shape_only');
  assert.equal(value.body_bytes, Buffer.byteLength(body));
  assert.equal(value.fields.find(field => field.name === 'data.image').transport, 'base64_hint');
  for (const [status, expected] of [['UNAVAILABLE', 'UNAVAILABLE'], ['SECRET_UNKNOWN', 'other']]) {
    const result = probe(undefined, undefined, {}, { status: 503, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: { status, message: 'SECRET_MESSAGE', details: { SECRET_KEY: 'SECRET_DETAIL' } } }) });
    assert.equal(summary(result.logs).error_status, expected);
    assert.equal(summary(result.logs).http_status, 503);
    assert(!result.logs.join('').includes('SECRET'));
  }
});

test('probe handles invalid JSON, empty, binary, unavailable and oversized bodies', () => {
  for (const [body, type, expected] of [
    ['{SECRET_INVALID', 'application/json', 'invalid_json'],
    ['', 'application/json', 'empty'],
    [undefined, 'application/json', 'unavailable'],
    [new Uint8Array([255, 0, 1]), 'application/protobuf', 'not_inspected'],
    ['SECRET_MULTIPART', 'multipart/form-data; boundary=SECRET_BOUNDARY', 'not_inspected'],
    ['x'.repeat(8388609), 'application/json', 'over_limit_or_unknown']
  ]) {
    const { result, logs } = probe(body, type);
    assert.deepEqual(result, {});
    assert.equal(summary(logs).body_state, expected);
    assert(!logs.join('').includes('SECRET'));
  }
  assert.equal(summary(probe(JSON.stringify({ message: 'Tiếng Việt 📸' })).logs).body_bytes, Buffer.byteLength(JSON.stringify({ message: 'Tiếng Việt 📸' })));
});

test('response metadata keeps HTTP status and schema; never mutates input', () => {
  const response = { status: 'HTTP/1.1 200 OK', headers: { 'Content-Type': 'application/json', 'Content-Length': '59' }, body: JSON.stringify({ result: { outputUrl: 'SECRET_OUTPUT', requestId: 'SECRET_ID' } }) };
  const copy = JSON.stringify(response);
  const { result, logs } = probe(undefined, undefined, {}, response);
  assert.deepEqual(result, {});
  assert.equal(JSON.stringify(response), copy);
  assert.equal(summary(logs).http_status, 200);
  assert.equal(summary(logs).phase, 'response');
  assert(!logs.join('').includes('SECRET'));
});

test('probe bounds schema walking and suppresses invalid header values', () => {
  const fields = Object.fromEntries(Array.from({ length: 120 }, (_, i) => ['private_' + i, 'SECRET']));
  const { logs } = probe(JSON.stringify(fields), 'SECRET_TYPE', { headers: { 'Content-Type': 'application/json; secret=SECRET', 'Content-Length': 'SECRET_LENGTH' }, method: 'SECRET_METHOD' });
  const value = summary(logs);
  assert(value.fields_truncated);
  assert(value.fields.length <= 96);
  assert.equal(value.declared_bytes, null);
  assert.equal(value.method, 'unknown');
  assert(!logs.join('').includes('SECRET'));
  assert.equal(summary(probe('SECRET', 'application/json; boundary=SECRET').logs).body_state, 'invalid_json');
});

test('debug is opt-in and out-of-scope URLs are silent', () => {
  assert.deepEqual(run('scripts/ptb_image_metadata.js', { url: imageUrl }, undefined, '').logs, []);
  for (const url of ['http://api.locketcamera.com/generateFilteredImage', imageUrl + '/extra', imageUrl + '#secret', 'https://api.locketcamera.com.evil/generateFilteredImage', 'https://api.locketcamera.com/getUser', 'https://api.locketcamera.com/x/generateFilteredImage']) {
    const { result, logs } = probe('{}', undefined, { url });
    assert.deepEqual(result, {});
    assert.deepEqual(logs, []);
  }
});

test('module regexes match only intended hosts/paths; attributes and local scripts are valid', () => {
  const names = new Set();
  for (const file of ['modules/mkc.sgmodule', 'modules/ptb_image_debug.module', 'modules/ptb_backend.module']) {
    const text = read(file);
    assert(text.startsWith('#!name='));
    assert(text.includes('\n#!desc='));
    assert(!text.includes('%APPEND%,'));
    assert.equal((text.match(/^\[Script\]$/gm) || []).length, 1);
    for (const line of text.split(/\r?\n/).filter(line => /^\w[^#]* = type=/.test(line))) {
      const name = line.split(' = ')[0];
      assert(!names.has(name)); names.add(name);
      assert.equal((line.match(/type=http-/g) || []).length, 1);
      const pattern = /(?:^|,)pattern=([^,]+)/.exec(line)[1];
      const regex = new RegExp(pattern);
      const scriptUrl = /script-path=([^,]+)/.exec(line)[1];
      const relative = scriptUrl.split('/mikencoPTB/')[1].split('?')[0];
      assert(fs.existsSync(path.join(base, relative)));
      assert(!regex.test('https://api.locketcamera.com.evil/generateFilteredImage'));
      if (name.startsWith('mkc_ptb_image') && name !== 'mkc_ptb_image_download') {
        for (const host of ['api.locketcamera.com', 'us-central1-locket-4252a.cloudfunctions.net']) for (const endpoint of ['generateFilteredImage', 'applyFilter']) {
          const url = `https://${host}/${endpoint}`;
          assert(regex.test(url)); assert(regex.test(url + '?x=1'));
          for (const wrong of [url + '/extra', url + '#x', url + 'Fake', url.replace('https:', 'http:')]) assert(!regex.test(wrong));
        }
        assert(line.includes('max-size=8388608'));
      }
      if (name === 'locket_rc' || name === 'mkc_ptb_rc_fetch') {
        assert(regex.test(rcUrl)); assert(regex.test(rcUrl + '?x=1'));
        assert(!regex.test(rcUrl.replace('locket-4252a', 'other-project')));
        assert(!regex.test(rcUrl + '/extra'));
      }
      if (name === 'mkc_ptb_backend') {
        for (const host of ['api.locketcamera.com', 'us-central1-locket-4252a.cloudfunctions.net']) {
          for (const endpoint of ['generateFilteredImage', 'applyFilter']) {
            const url = `https://${host}/${endpoint}`;
            assert(regex.test(url)); assert(regex.test(url + '?x=1'));
            for (const wrong of [url + '/extra', url + '#x', url + 'Fake', url.replace('https:', 'http:')]) assert(!regex.test(wrong));
          }
        }
        assert(line.includes('max-size=8388608'));
        assert(line.includes('timeout=60'));
      }
      if (name === 'mkc_ptb_image_download') {
        const url = 'https://api.locketcamera.com/ai-filters/' + 'a'.repeat(43) + '.png';
        assert(regex.test(url)); assert(regex.test(url + '?cache=1'));
        for (const wrong of [url + '/extra', url + '#x', url.replace('api.locketcamera.com', 'api.locketcamera.com.evil'), url.replace('https:', 'http:'), url.replace('ai-filters/', 'assets/')]) assert(!regex.test(wrong));
        assert(line.includes('requires-body=false')); assert(line.includes('timeout=15'));
      }
      if (name === 'mkc_ptb_native_return') {
        for (const host of ['api.locketcamera.com', 'us-central1-locket-4252a.cloudfunctions.net', 'mkc-photobooth.onrender.com']) {
          for (const endpoint of ['generateFilteredImage', 'applyFilter']) {
            const url = `https://${host}/${endpoint}`;
            assert(regex.test(url)); assert(regex.test(url + '?x=1'));
            assert(regex.test(`https://${host}:443/${endpoint}`));
            for (const wrong of [url + '/extra', url + '#x', url.replace(host, host + '.evil'), url.replace('https:', 'http:')]) assert(!regex.test(wrong));
          }
        }
        assert(!regex.test('https://mkc-photobooth.onrender.com/v1/photobooth/sessions/12345678-abcd-4000-8000-123456789abc'));
        assert(line.includes('type=http-response'));
        assert(line.includes('requires-body=false'));
        assert(!line.includes('max-size='));
        assert(text.includes('hostname = %APPEND% api.locketcamera.com, us-central1-locket-4252a.cloudfunctions.net, mkc-photobooth.onrender.com'));
      }
      if (name === 'mkc_ptb_setup') {
        for (const url of ['http://mkc-ptb-setup.invalid', 'http://mkc-ptb-setup.invalid/', 'http://mkc-ptb-setup.invalid/save', 'http://mkc-ptb-setup.invalid/preview', 'http://mkc-ptb-setup.invalid/delivery', 'http://mkc-ptb-setup.invalid/status', 'http://mkc-ptb-setup.invalid/status?code=SAVED']) assert(regex.test(url));
        for (const url of ['https://mkc-ptb-setup.invalid/', 'http://mkc-ptb-setup.invalid.evil/', 'http://mkc-ptb-setup.invalid/save?x=1', 'http://mkc-ptb-setup.invalid/status?token=SECRET', 'http://mkc-ptb-setup.invalid/status/extra']) assert(!regex.test(url));
        assert(line.includes('max-size=8192'));
        assert(!regex.test('http://mkc-ptb-setup.invalid/preview?url=SECRET'));
        assert(!regex.test('http://mkc-ptb-setup.invalid/delivery?url=SECRET'));
        assert(scriptUrl.endsWith('ptb_backend_setup.js?v=20261207_m0_m1_28'));
        assert(text.includes('# Build: 20261207_m0_m1_28'));
        assert(text.includes('mkc-ptb-setup.invalid = 198.18.0.1'));
      }
    }
  }
});

test('offline HAR sanitizer drops unrelated entries, base64 bodies and sensitive values', () => {
  const har = { log: { entries: [
    { request: { url: 'https://api.locketcamera.com/getUser', headers: [], postData: { text: 'SECRET_UNRELATED' } } },
    { request: { url: imageUrl + '?token=SECRET', method: 'POST', headers: [{ name: 'Authorization', value: 'SECRET_AUTH' }], postData: { mimeType: 'application/json', text: JSON.stringify({ data: { filterId: id, sessionId: 'SECRET_SESSION' } }) } }, response: { status: 200, headers: [], content: { mimeType: 'application/json', text: JSON.stringify({ result: { imageUrl: 'SECRET_OUTPUT' } }) } } },
    { request: { url: imageUrl, method: 'POST', headers: [] }, response: { status: 200, content: { mimeType: 'image/png', text: 'SECRET_BASE64', encoding: 'base64' } } }
  ] } };
  const results = summarizeHar(har);
  assert.equal(results.length, 4);
  assert(!JSON.stringify(results).includes('SECRET'));
  assert(!JSON.stringify(results).includes(id));
  assert.equal(results[3].body_state, 'unavailable');
});

test('template has four non-overlapping in-canvas slots and a valid PNG thumbnail', () => {
  const template = JSON.parse(read('assets/mkc_ptb_noel_4.template.json'));
  assert.equal(template.template_id, id);
  assert.equal(template.display_name, 'Noel 4 ảnh');
  assert.equal(template.layout.slots.length, 4);
  assert.equal(template.production_overlay.native_device_verified, false);
  const png = fs.readFileSync(path.join(base, 'assets', template.thumbnail.file));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), template.layout.canvas.width);
  assert.equal(png.readUInt32BE(20), template.layout.canvas.height);
  for (const slot of template.layout.slots) {
    assert(slot.x >= 0 && slot.y >= 0 && slot.width > 0 && slot.height > 0);
    assert(slot.x + slot.width <= template.layout.canvas.width);
    assert(slot.y + slot.height <= template.layout.canvas.height);
    for (const other of template.layout.slots) if (slot.index !== other.index) assert(slot.x + slot.width <= other.x || other.x + other.width <= slot.x || slot.y + slot.height <= other.y || other.y + other.height <= slot.y);
  }
});

test('LAN installation server rewrites script URLs and exposes only allowlisted assets', async () => {
  const port = 18765;
  const server = startServer('127.0.0.1', port);
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  try {
    const origin = `http://127.0.0.1:${port}`;
    const response = await fetch(origin + '/mikencoPTB/modules/mkc.sgmodule');
    assert.equal(response.status, 200);
    const text = await response.text();
    assert(!text.includes('script-path=https://raw.'));
    for (const match of text.matchAll(/script-path=([^\s,]+)/g)) assert.equal((await fetch(match[1])).status, 200);
    for (const suffix of ['tests/ptb.test.cjs', '.git/config', 'captures/private.har', 'scripts/no.js', '../AGENTS.md']) assert.equal((await fetch(origin + '/mikencoPTB/' + suffix)).status, 404);
    assert.equal((await fetch(origin + '/mikencoPTB/modules/mkc.sgmodule', { method: 'POST' })).status, 404);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
