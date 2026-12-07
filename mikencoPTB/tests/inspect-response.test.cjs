const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inspect } = require('../tools/inspect-native-response.cjs');

test('native schema inspection retains structure and URL classes without payload values', () => {
  const secret = 'PRIVATE_ACCOUNT_AND_TICKET';
  const report = inspect(JSON.stringify({ result: { status: 200, data: {
    output_url: 'https://firebasestorage.googleapis.com/v0/b/locket-filters/o/' + secret + '.jpg?token=' + secret,
    imageUrl: '', ai_credits: 987654321, unlocked: true,
    token: { output_url: secret }, headers: { authorization: secret },
    [secret]: { url: secret }, message: { output_url: secret }
  } } }));
  const output = JSON.stringify(report);
  assert(!output.includes(secret)); assert(!output.includes('987654321'));
  assert(!output.includes('https://')); assert(!output.includes('"unlocked":true'));
  assert(report.fields.some(f => f.name === 'result.status' && f.http_status === 200));
  assert(report.fields.some(f => f.name === 'result.data.output_url' && f.host_class === 'firebase_storage' && f.path_class === 'firebase_filter_object' && f.has_query));
  assert(report.fields.some(f => f.name === 'result.data.imageUrl' && f.transport === 'empty'));
  assert(!report.fields.some(f => f.name.includes('headers.') || f.name.includes('token.') || f.name.includes('message.')));
});

test('native schema inspection bounds arrays, depth and fields', () => {
  let value = { url: 'PRIVATE' };
  for (let i = 0; i < 20; i++) value = { data: value };
  assert(inspect(JSON.stringify(value)).truncated);
  assert(inspect(JSON.stringify({ images: [{ url: 'PRIVATE' }, { url: 'PRIVATE' }] })).truncated);
  const fields = inspect(JSON.stringify({ result: Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['PRIVATE' + i, i])) }));
  assert(fields.truncated); assert(fields.fields.length <= 96);
  assert(!JSON.stringify(fields).includes('PRIVATE'));
});

test('native schema inspection handles empty, malformed and oversized JSON without echoing it', () => {
  assert.deepEqual(inspect('null').fields, []);
  assert.deepEqual(inspect('{}').fields, []);
  for (const value of ['', '{"PRIVATE":', 'x'.repeat(262145)]) {
    assert.throws(() => inspect(value), error => ['INVALID_JSON', 'INPUT_TOO_LARGE'].includes(error.message));
  }
});

test('CLI reads a private file without modifying it and reports fixed errors only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mkc-shape-'));
  const file = path.join(dir, 'PRIVATE_CAPTURE.json');
  const cli = path.join(__dirname, '../tools/inspect-native-response.cjs');
  try {
    const input = JSON.stringify({ result: { data: { output_url: 'https://PRIVATE_HOST/PRIVATE_PHOTO?token=PRIVATE_TOKEN' } } });
    fs.writeFileSync(file, input);
    const ok = spawnSync(process.execPath, [cli, file], { encoding: 'utf8' });
    assert.equal(ok.status, 0); assert.equal(ok.stderr, '');
    assert(!ok.stdout.includes('PRIVATE'));
    assert.equal(JSON.parse(ok.stdout).fields[2].transport, 'https_url');
    assert.equal(fs.readFileSync(file, 'utf8'), input);
    for (const [bytes, expected] of [[Buffer.from('{PRIVATE_TOKEN'), 'INVALID_JSON'],
      [Buffer.from([255]), 'INVALID_UTF8'], [Buffer.alloc(262145), 'INPUT_TOO_LARGE']]) {
      fs.writeFileSync(file, bytes);
      const failed = spawnSync(process.execPath, [cli, file], { encoding: 'utf8' });
      assert.equal(failed.status, 1); assert.equal(failed.stdout, '');
      assert.equal(failed.stderr.trim(), expected);
    }
    const missing = spawnSync(process.execPath, [cli, path.join(dir, 'PRIVATE_MISSING')], { encoding: 'utf8' });
    assert.equal(missing.status, 1); assert.equal(missing.stdout, '');
    assert.equal(missing.stderr.trim(), 'READ_FAILED');
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
