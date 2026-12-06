import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createImageServer } from './server.mjs';

export function loadPhotoboothOptions(env = process.env) {
  const port = Number(env.PORT || env.IMAGE_PORT || 8788);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid photobooth port.');
  return { host: env.IMAGE_HOST || (env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1'),
    port, token: env.IMAGE_API_TOKEN,
    publicOrigin: env.IMAGE_PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL,
    // Conservative Firebase compatibility defaults, not proof of a device URL's host.
    // Set IMAGE_SOURCE_ORIGINS='' to disable URL downloads, or an explicit CSV to override.
    imageSourceOrigins: (env.IMAGE_SOURCE_ORIGINS === undefined
      ? 'https://firebasestorage.googleapis.com,https://storage.googleapis.com'
      : env.IMAGE_SOURCE_ORIGINS).split(',').map(value => value.trim()).filter(Boolean) };
}

export function createPhotoboothServer({ token, timeoutMs = 45000, publicOrigin, imageSourceOrigins } = {}) {
  return createImageServer({ token, timeoutMs, publicOrigin, imageSourceOrigins });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    sharp.cache({ memory: 16, files: 0, items: 16 });
    sharp.concurrency(1);
    const { host, port, token, publicOrigin, imageSourceOrigins } = loadPhotoboothOptions();
    const server = createPhotoboothServer({ token, publicOrigin, imageSourceOrigins });
    server.on('error', () => { console.error('Photobooth could not listen on the configured address.'); process.exitCode = 1; });
    server.listen(port, host, () => console.log(`Photobooth listening on ${host}:${port}; template=christmas-4.`));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
      const deadline = setTimeout(() => server.closeAllConnections(), 46000);
      deadline.unref();
      server.close(() => clearTimeout(deadline));
    });
  } catch {
    console.error('Invalid photobooth configuration. Check IMAGE_API_TOKEN and IMAGE_PUBLIC_ORIGIN in the environment.');
    process.exitCode = 1;
  }
}
