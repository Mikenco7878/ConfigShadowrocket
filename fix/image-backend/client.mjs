import { readFile, writeFile, mkdir, stat, lstat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { MAX_IMAGE_BYTES, MAX_REQUEST_BYTES, MAX_OUTPUT_BYTES } from './pipeline.mjs';

class ClientError extends Error {}

const backendDirectory = fileURLToPath(new URL('.', import.meta.url));

async function loadClientEnvironment() {
  try {
    const values = parseEnv(await readFile(new URL('./.env.photobooth', import.meta.url), 'utf8'));
    for (const name of ['IMAGE_API_TOKEN', 'IMAGE_API_ORIGIN', 'IMAGE_PORT']) {
      if (process.env[name] === undefined && values[name] !== undefined) process.env[name] = values[name];
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw new ClientError('Backend .env.photobooth could not be loaded. Check its format and permissions.');
  }
}

const backendErrors = {
  UNKNOWN_TEMPLATE: 'Unknown photobooth template. Use christmas-4 on the photobooth MVP server.',
  UNAUTHORIZED: 'Backend authorization failed. Check that IMAGE_API_TOKEN matches the running server.',
  INVALID_INPUT: 'Backend rejected the image or input fields. Check image format, size and request options.',
  INVALID_JSON: 'Backend could not parse the image request.',
  REQUEST_TOO_LARGE: 'Combined input exceeds the backend request size limit.',
  UNSUPPORTED_MEDIA_TYPE: 'Backend rejected the request content type.',
  IMAGE_PROCESSING_FAILED: 'Backend could not render the supplied image.',
  SERVER_BUSY: 'Backend is busy processing other images. Try again after current requests finish.',
  PROCESSING_TIMEOUT: 'Backend image processing timed out.',
  INTERNAL_ERROR: 'Backend image processing failed.'
};

async function backendErrorMessage(response) {
  if (!response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 8192) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(part.value));
    }
    const code = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))?.error?.code;
    return typeof code === 'string' && Object.hasOwn(backendErrors, code) ? backendErrors[code] : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

// Send four photos to the fixed Christmas frame renderer.
try {
  const { values } = parseArgs({ options: {
    mode: { type: 'string', default: 'photobooth' }, image: { type: 'string', multiple: true },
    out: { type: 'string' }, template: { type: 'string', default: 'christmas-4' }
  } });
  if (values.mode !== 'photobooth' || values.template !== 'christmas-4' || values.image?.length !== 4 || !values.out) {
    throw new ClientError('Use christmas-4 with exactly four --image arguments and --out new-output.png.');
  }
  if (/[\\/]$/.test(values.out)) throw new ClientError('Output must be a PNG file path. Remove the trailing slash or backslash from --out.');
  if (!/\.png$/i.test(values.out)) throw new ClientError('Output must have the .png extension.');
  await loadClientEnvironment();
  const token = process.env.IMAGE_API_TOKEN || '';
  if (!/^[A-Za-z0-9_+/=-]{32,128}$/.test(token)) throw new ClientError('Set IMAGE_API_TOKEN in the environment.');
  const origin = new URL(process.env.IMAGE_API_ORIGIN || `http://127.0.0.1:${process.env.IMAGE_PORT || 8788}`);
  if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/' ||
      (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) {
    throw new ClientError('IMAGE_API_ORIGIN must be an HTTPS origin, or HTTP on loopback.');
  }
  const outputPath = path.resolve(backendDirectory, values.out);
  try { await lstat(outputPath); throw new ClientError('Output already exists; choose a new filename.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const images = [];
  for (const file of values.image) {
    const inputPath = path.resolve(backendDirectory, file);
    try {
      const info = await stat(inputPath);
      if (!info.isFile()) throw new ClientError('Input image path is a directory. Use an existing image file.');
      if (info.size > MAX_IMAGE_BYTES) throw new ClientError('Input image exceeds the file size limit.');
      images.push((await readFile(inputPath)).toString('base64'));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new ClientError('Input image not found. Put an image at the --image path or update that argument.');
      throw error;
    }
  }
  const payload = { mode: 'photobooth', template: 'christmas-4', images };
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) throw new ClientError('Combined input exceeds the request size limit.');
  const response = await fetch(new URL('/v1/process-image', origin), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(185000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body
  });
  if (response.status !== 200 || response.headers.get('content-type') !== 'image/png') {
    const message = await backendErrorMessage(response);
    throw new ClientError(message || `Image backend returned HTTP ${response.status}; check its configuration and input contract.`);
  }
  const output = Buffer.from(await response.arrayBuffer());
  if (output.length > MAX_OUTPUT_BYTES || output.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new ClientError('Backend returned invalid PNG data.');
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, output, { flag: 'wx' });
  const processingHeader = response.headers.get('x-image-processing-ms');
  const processingMs = processingHeader && /^\d{1,6}(?:\.\d{1,2})?$/.test(processingHeader) ? Number(processingHeader) : null;
  const timing = processingMs !== null && processingMs <= 180000 ? ` Backend processing: ${processingMs} ms.` : '';
  console.log('PNG output saved.' + timing);
} catch (error) {
  // Never print raw HTTP errors, credentials, image data or file paths.
  let message = 'Image client failed; check backend connectivity, file paths and configuration.';
  if (error instanceof ClientError) message = error.message;
  else if (error.code?.startsWith('ERR_PARSE_ARGS_')) message = 'Invalid command arguments. Run one complete command per line; remove trailing backslashes.';
  else if (error.code === 'ERR_INVALID_URL') message = 'IMAGE_API_ORIGIN must be a valid backend origin.';
  else if (error.code === 'EACCES' || error.code === 'EPERM') message = 'File access was denied. Check input and output permissions.';
  else if (error.code === 'EEXIST') message = 'Output already exists; choose a new filename.';
  else if (error.name === 'TimeoutError' || error.name === 'AbortError') message = 'Image request timed out. Check backend availability and processing time.';
  else if (error.cause?.code === 'ECONNREFUSED' || error.cause?.errors?.some(cause => cause.code === 'ECONNREFUSED')) message = 'Image backend is not reachable. Run npm start in a separate terminal.';
  console.error(message);
  process.exitCode = 1;
}
