/** Read-only static-host checks. This does not boot a guest or hash the full image. */
import { parseArgs } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { KNOWN_IMAGE, MAX_IMAGE_BYTES, PreviewError, waitWithSignal } from './prepare-preview.mjs';

const ISOLATION = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
};
function require(value, message) {
  if (!value) throw new PreviewError(message);
}
function isolation(response) {
  for (const [name, value] of Object.entries(ISOLATION))
    require(response.headers.get(name) === value, 'A static response lacks the required browser-isolation headers.');
}
function revalidation(response) {
  const directives = (response.headers.get('cache-control') || '')
    .toLowerCase().split(',').map(value => value.trim());
  require(directives.length === 3
    && ['public', 'max-age=0', 'must-revalidate'].every(value => directives.includes(value)),
  'HTML, SDK, configuration and image responses must use public, max-age=0, must-revalidate.');
}
function mediaType(response) {
  return (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
}
function asset(value, origin) {
  require(typeof value === 'string', 'A configured asset URL is missing.');
  let url;
  try { url = new URL(value, origin); } catch { throw new PreviewError('A configured asset URL is invalid.'); }
  require(url.origin === origin && !url.username && !url.password && !url.search && !url.hash,
    'SDK and image URLs must remain same-origin without credentials, query or fragment.');
  return url;
}
async function smallBody(response, maximum, signal) {
  const reader = response.body?.getReader();
  require(reader, 'A required static response has no body.');
  let bytes = 0;
  const chunks = [];
  try {
    for (;;) {
      const result = await waitWithSignal(reader.read(), signal);
      if (result.done) break;
      bytes += result.value.byteLength;
      require(bytes <= maximum, 'A static response exceeded the verification byte bound.');
      chunks.push(result.value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* Cancellation is still settling. */ }
  }
  return Buffer.concat(chunks, bytes);
}
function discard(response) {
  try { void Promise.resolve(response?.body?.cancel()).catch(() => {}); }
  catch { /* A pending or failed cancellation must not delay verification. */ }
}

export async function verifyHost(input, {
  fetchImpl = fetch, expected = KNOWN_IMAGE, signal = AbortSignal.timeout(30000),
} = {}) {
  let url;
  try { url = new URL(input); } catch { throw new PreviewError('Supply a valid deployment origin URL.'); }
  require((url.protocol === 'https:' || (url.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/',
  'Supply an HTTPS origin, or a loopback HTTP origin, without credentials or a path.');
  const origin = url.origin;
  require(Number.isSafeInteger(expected.bytes) && expected.bytes >= 64 && expected.bytes <= MAX_IMAGE_BYTES
    && /^[0-9a-f]{64}$/.test(expected.sha256), 'A bounded image pin of at least 64 bytes is required.');
  const request = async (target, options = {}) => {
    require(!signal.aborted, 'Static-host verification was interrupted or exceeded its deadline.');
    try {
      return await waitWithSignal(fetchImpl(target, {
        redirect: 'manual', signal, ...options,
        headers: { 'Accept-Encoding': 'identity', ...options.headers },
      }), signal);
    } catch {
      throw new PreviewError('A static HTTP request failed or exceeded its deadline.');
    }
  };
  const get = async (target, maximum, type) => {
    const response = await request(target);
    try {
      require(response.status === 200, 'A required public static resource did not return HTTP 200.');
      isolation(response);
      revalidation(response);
      require(mediaType(response) === type, 'A static resource has an unexpected MIME type.');
      return await smallBody(response, maximum, signal);
    } finally { discard(response); }
  };
  await get(origin + '/', 512 * 1024, 'text/html');
  const config = JSON.parse((await get(origin + '/unkernel/config.json', 16384, 'application/json')).toString());
  require(config && typeof config === 'object' && !Array.isArray(config)
    && config.wisp === undefined, 'This static preview must not configure a network relay.');
  const sdk = asset(config.sdk, origin);
  const image = asset(config.images?.chromium, origin);
  const manifest = JSON.parse((await get(origin + '/unkernel/setup-manifest.json', 16384, 'application/json')).toString());
  require(manifest.sdkVersion === '0.2.0-261127-3b71fa5'
    && manifest.imageBytes === expected.bytes && manifest.imageSha256 === expected.sha256,
  'The deployed staging manifest differs from the expected SDK/image pin.');
  for (const [target, type] of [[sdk, 'text/javascript'], [new URL('./unkernel.wasm', sdk), 'application/wasm'],
    [image, 'application/octet-stream']]) {
    const response = await request(target, { method: 'HEAD' });
    try {
      require(response.status === 200, 'A required asset HEAD did not return HTTP 200.');
      isolation(response);
      revalidation(response);
      require(mediaType(response) === type || (type === 'text/javascript'
        && mediaType(response) === 'application/javascript'), 'An SDK/image MIME type is incorrect.');
      if (target === image)
        require(response.headers.get('content-length') === String(expected.bytes),
          'Image HEAD length differs from the pinned image size.');
    } finally { discard(response); }
  }
  const ranged = await request(image, { headers: { Range: 'bytes=0-63' } });
  try {
    require(ranged.status === 206
      && ranged.headers.get('content-range') === `bytes 0-63/${expected.bytes}`
      && ranged.headers.get('content-length') === '64'
      && ranged.headers.get('accept-ranges') === 'bytes'
      && (!ranged.headers.get('content-encoding') || ranged.headers.get('content-encoding') === 'identity'),
    'The image host must return an exact identity-encoded 64-byte range.');
    isolation(ranged);
    revalidation(ranged);
    require((await smallBody(ranged, 64, signal)).byteLength === 64, 'The image range body length differs.');
  } finally { discard(ranged); }
  const invalid = await request(image, { headers: { Range: `bytes=${expected.bytes}-` } });
  try {
    require(invalid.status === 416
      && invalid.headers.get('content-range') === `bytes */${expected.bytes}`,
    'An unsatisfiable image range must return HTTP 416 with its total length.');
  } finally { discard(invalid); }
  const missing = await request(origin + '/unkernel/__missing_preview_check__.wasm', { method: 'HEAD' });
  try { require(missing.status === 404, 'Missing SDK assets must return 404 instead of the application HTML.'); }
  finally { discard(missing); }
  return {
    success: true, origin, staticDeliveryOnly: true, relayConfigured: false, rangeResponseBytes: 64,
    expectedImageBytes: expected.bytes, declaredImageSha256: expected.sha256,
    fullImageSha256VerifiedByThisProbe: false, guestExecuted: false,
    qualification: 'HTTP/header/range checks only; run the real guest smoke separately.',
  };
}

export function hostOptions(argv) {
  const { values, tokens } = parseArgs({ args: argv, strict: true, allowPositionals: false,
    tokens: true, options: { url: { type: 'string' }, sha256: { type: 'string' }, bytes: { type: 'string' } } });
  const names = tokens.filter(token => token.kind === 'option').map(token => token.name);
  require(new Set(names).size === names.length, 'Each verification option must appear exactly once.');
  require(values.url, 'Supply --url with the deployment origin.');
  const custom = values.sha256 !== undefined || values.bytes !== undefined;
  require(!custom || (values.sha256 !== undefined && values.bytes !== undefined),
    'Custom verification requires both --sha256 and --bytes.');
  const expected = custom ? { sha256: values.sha256, bytes: Number(values.bytes) } : KNOWN_IMAGE;
  require(/^[0-9a-f]{64}$/.test(expected.sha256)
    && (!custom || /^[1-9][0-9]*$/.test(values.bytes))
    && Number.isSafeInteger(expected.bytes) && expected.bytes >= 64 && expected.bytes <= MAX_IMAGE_BYTES,
  'Supply a lowercase SHA-256 and an integer image size from 64 bytes through 512 MiB.');
  return { url: values.url, expected };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = hostOptions(process.argv.slice(2));
    console.log(JSON.stringify(await verifyHost(options.url, { expected: options.expected })));
  } catch (error) {
    console.error(error instanceof PreviewError ? error.message : 'Static-host verification failed.');
    process.exitCode = 1;
  }
}
