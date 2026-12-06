import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createImageUrlLoader, isPublicIPv4 } from '../image-url.mjs';
import { MAX_IMAGE_BYTES } from '../pipeline.mjs';

const origin = 'https://images.example.test';
function harness({ addresses = [{ address: '8.8.8.8', family: 4 }], status = 200,
  type = 'image/png', length, chunks = [Buffer.from('synthetic raster bytes')] } = {}) {
  const calls = [];
  const loader = createImageUrlLoader({ allowedOrigins: [origin],
    lookup: async () => addresses,
    get(url, options, callback) {
      const client = new EventEmitter(); client.destroy = () => {};
      calls.push({ url, options });
      queueMicrotask(() => {
        const response = Readable.from(chunks);
        response.statusCode = status;
        response.headers = { 'content-type': type, ...(length === undefined ? {} : { 'content-length': String(length) }) };
        callback(response);
      });
      return client;
    }
  });
  return { loader, calls };
}

test('approved HTTPS downloads pin public DNS and forward no credentials', async () => {
  const { loader, calls } = harness();
  const bytes = await loader(origin + '/photo.png?token=PRIVATE_SOURCE_TOKEN');
  assert.equal(bytes.toString(), 'synthetic raster bytes');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.headers.authorization, undefined);
  assert.equal(calls[0].options.headers.cookie, undefined);
  assert.notEqual(calls[0].options.rejectUnauthorized, false);
  let pinned;
  calls[0].options.lookup('images.example.test', {}, (error, address, family) => { assert.ifError(error); pinned = { address, family }; });
  assert.deepEqual(pinned, { address: '8.8.8.8', family: 4 });
});

test('unapproved origins, credentials, fragments and private-address DNS never reach HTTPS', async () => {
  const { loader, calls } = harness();
  for (const url of ['http://images.example.test/x', origin + '/x#PRIVATE',
    'https://user:PRIVATE@images.example.test/x', 'https://images.example.test.evil/x',
    'https://127.0.0.1/x', origin + '/bad path', origin + '/bad\\path']) {
    await assert.rejects(loader(url), error => error.code === 'IMAGE_URL_NOT_ALLOWED' && !error.message.includes('PRIVATE'));
  }
  assert.equal(calls.length, 0);
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '172.16.0.1', '100.64.0.1',
    '0.0.0.0', '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255', '::1']) {
    assert.equal(isPublicIPv4(address), false);
    const blocked = harness({ addresses: [{ address, family: address.includes(':') ? 6 : 4 }] });
    await assert.rejects(blocked.loader(origin + '/photo.png'), error => error.code === 'IMAGE_URL_NOT_ALLOWED');
    assert.equal(blocked.calls.length, 0);
  }
  assert.equal(isPublicIPv4('8.8.8.8'), true);
});

test('redirects, non-raster types and byte overflows fail without following another URL', async () => {
  for (const [options, code] of [[{ status: 302 }, 'IMAGE_DOWNLOAD_FAILED'],
    [{ type: 'text/html' }, 'UNSUPPORTED_IMAGE_SOURCE'], [{ type: 'image/svg+xml' }, 'UNSUPPORTED_IMAGE_SOURCE'],
    [{ length: MAX_IMAGE_BYTES + 1 }, 'IMAGE_TOO_LARGE'], [{ chunks: [Buffer.alloc(MAX_IMAGE_BYTES + 1)] }, 'IMAGE_TOO_LARGE']]) {
    const { loader, calls } = harness(options);
    await assert.rejects(loader(origin + '/photo'), error => error.code === code);
    assert.equal(calls.length, 1);
  }
});

test('DNS work respects cancellation and source configuration accepts no wildcard or HTTP', async () => {
  for (const value of ['http://images.example.test', 'https://*.example.test', 'https://images.example.test/path',
    'https://images.example.test?token=PRIVATE', 'https://127.0.0.1']) {
    assert.throws(() => createImageUrlLoader({ allowedOrigins: [value] }));
  }
  const abort = new AbortController();
  const loader = createImageUrlLoader({ allowedOrigins: [origin], lookup: () => new Promise(() => {}) });
  const pending = loader(origin + '/photo', { signal: abort.signal });
  setImmediate(() => abort.abort());
  await assert.rejects(pending, error => error.code === 'IMAGE_DOWNLOAD_TIMEOUT');
});
