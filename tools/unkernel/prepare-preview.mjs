/** Build-only acquisition and staging of a pinned image. Never executes that image. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const KNOWN_IMAGE = Object.freeze({
  sha256: 'cffe14c6af743d1937b2eaf134990145f5b561275f5b12bb34fda022a4aa4651',
  bytes: 213225472,
});
export const MAX_IMAGE_BYTES = 512 * 1024 * 1024;
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEADLINE_MS = 300000;
const CHUNK_BYTES = 256 * 1024;

export class PreviewError extends Error {}
function require(value, message) {
  if (!value) throw new PreviewError(message);
}
function identity(info) {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, info.mode, info.nlink].join(':');
}
function checkSignal(signal) {
  require(!signal?.aborted, 'Image preparation was interrupted or exceeded its deadline.');
}
export function waitWithSignal(promise, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      callback(value);
    };
    const abort = () => finish(reject,
      new PreviewError('The operation was interrupted or exceeded its deadline.'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
    if (signal.aborted) abort();
  });
}
function httpsURL(value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw new PreviewError('The image URL must be a valid HTTPS URL.'); }
  require(url.protocol === 'https:' && !url.username && !url.password && !url.hash,
    'The image URL must use HTTPS without URL user information or a fragment.');
  return url;
}

export function imageOptions(env = process.env, root = ROOT) {
  const sha256 = env.UNKERNEL_IMAGE_SHA256 || KNOWN_IMAGE.sha256;
  require(/^[0-9a-f]{64}$/.test(sha256), 'UNKERNEL_IMAGE_SHA256 must contain 64 lowercase hexadecimal digits.');
  const rawBytes = env.UNKERNEL_IMAGE_BYTES;
  require(rawBytes !== undefined || sha256 === KNOWN_IMAGE.sha256,
    'A custom image SHA-256 also requires UNKERNEL_IMAGE_BYTES.');
  require(rawBytes === undefined || /^[1-9][0-9]*$/.test(rawBytes),
    'UNKERNEL_IMAGE_BYTES must be a positive integer.');
  const bytes = rawBytes === undefined ? KNOWN_IMAGE.bytes : Number(rawBytes);
  require(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_IMAGE_BYTES,
    'The image size must be at most 512 MiB.');
  const localPath = env.UNKERNEL_IMAGE_PATH ? path.resolve(root, env.UNKERNEL_IMAGE_PATH) : undefined;
  const url = !localPath && env.UNKERNEL_IMAGE_URL ? httpsURL(env.UNKERNEL_IMAGE_URL).href : undefined;
  require(localPath || url, 'Set UNKERNEL_IMAGE_PATH or UNKERNEL_IMAGE_URL to the separately prepared image.');
  return { sha256, bytes, localPath, url };
}

export async function verifyImageFile(filename, expected, signal) {
  checkSignal(signal);
  const before = await lstat(filename);
  require(before.isFile() && !before.isSymbolicLink() && before.size === expected.bytes,
    'The image must be a regular file of exactly the pinned size.');
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    require(identity(await handle.stat()) === identity(before), 'The image changed before verification.');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let bytes = 0;
    for (;;) {
      checkSignal(signal);
      const result = await handle.read(buffer, 0, buffer.length, null);
      if (!result.bytesRead) break;
      bytes += result.bytesRead;
      require(bytes <= expected.bytes && bytes <= MAX_IMAGE_BYTES, 'The image exceeds its pinned size.');
      hash.update(buffer.subarray(0, result.bytesRead));
    }
    require(bytes === expected.bytes && hash.digest('hex') === expected.sha256,
      'The image bytes do not match the pinned SHA-256 and size.');
    require(identity(await handle.stat()) === identity(before)
      && identity(await lstat(filename)) === identity(before), 'The image changed during verification.');
  } finally {
    await handle.close();
  }
  return filename;
}

async function exists(filename) {
  try { await lstat(filename); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function discard(response) {
  // A custom stream's cancellation promise can remain pending after abort.
  try { void Promise.resolve(response?.body?.cancel()).catch(() => {}); }
  catch { /* Cancellation must never hold up the bounded request or its cleanup. */ }
}
async function writeAll(handle, chunk) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    require(bytesWritten > 0, 'The image cache write did not make progress.');
    offset += bytesWritten;
  }
}

export async function downloadImage(expected, cacheDirectory, {
  fetchImpl = fetch, signal = AbortSignal.timeout(DEADLINE_MS),
} = {}) {
  const temporary = path.join(cacheDirectory, `.${expected.sha256}.${randomUUID()}.download`);
  const filename = path.join(cacheDirectory, `${expected.sha256}.erofs`);
  let response, reader, handle;
  let created = false;
  try {
    let url = httpsURL(expected.url);
    for (let redirects = 0; ; redirects++) {
      checkSignal(signal);
      response = await waitWithSignal(fetchImpl(url.href, {
        redirect: 'manual', signal,
        headers: { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' },
      }), signal);
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      discard(response);
      require(location && redirects < 5, 'The image download exceeded its redirect limit.');
      url = httpsURL(location, url);
    }
    require(response.status === 200, 'The image server did not return HTTP 200.');
    const length = response.headers.get('content-length');
    require(length === null || (/^[0-9]+$/.test(length) && Number(length) === expected.bytes),
      'The image response length differs from its pinned size.');
    require(!response.headers.get('content-encoding') || response.headers.get('content-encoding') === 'identity',
      'The image download requires identity content encoding.');
    require(response.body, 'The image response has no body.');
    handle = await open(temporary, 'wx', 0o600);
    created = true;
    reader = response.body.getReader();
    const hash = createHash('sha256');
    let bytes = 0;
    for (;;) {
      const { done, value } = await waitWithSignal(reader.read(), signal);
      if (done) break;
      require(value instanceof Uint8Array, 'The image response did not contain byte chunks.');
      bytes += value.byteLength;
      require(bytes <= expected.bytes && bytes <= MAX_IMAGE_BYTES, 'The image response exceeds its pinned size.');
      hash.update(value);
      await writeAll(handle, value);
    }
    require(bytes === expected.bytes && hash.digest('hex') === expected.sha256,
      'The downloaded image does not match its pinned SHA-256 and size.');
    await handle.sync();
    await handle.close();
    handle = undefined;
    // An exclusive link commits verified bytes without replacing another cached file.
    await link(temporary, filename);
    return filename;
  } catch (error) {
    if (error instanceof PreviewError) throw error;
    throw new PreviewError('Image download or cache commit failed; no unverified image was staged.');
  } finally {
    if (reader) {
      void reader.cancel().catch(() => {});
      try { reader.releaseLock(); } catch { /* A cancelled pending read may still be settling. */ }
    } else {
      discard(response);
    }
    if (handle) await handle.close();
    if (created) await unlink(temporary);
  }
}

export async function acquireImage(expected, {
  cacheDirectory = path.join(ROOT, 'node_modules/.cache/unkernel-preview'),
  fetchImpl = fetch, signal = AbortSignal.timeout(DEADLINE_MS),
} = {}) {
  if (expected.localPath) {
    await verifyImageFile(expected.localPath, expected, signal);
    return { filename: expected.localPath, source: 'local' };
  }
  cacheDirectory = path.resolve(cacheDirectory);
  await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
  const directory = await lstat(cacheDirectory);
  require(directory.isDirectory() && !directory.isSymbolicLink(), 'The image cache must be a regular directory.');
  cacheDirectory = await realpath(cacheDirectory);
  const filename = path.join(cacheDirectory, `${expected.sha256}.erofs`);
  if (await exists(filename)) {
    await verifyImageFile(filename, expected, signal);
    return { filename, source: 'cache' };
  }
  return { filename: await downloadImage(expected, cacheDirectory, { fetchImpl, signal }), source: 'download' };
}

async function stage(filename, sha256, root) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'tools/unkernel/stage.mjs'),
      '--image', filename, '--sha256', sha256], { cwd: root, stdio: 'inherit' });
    child.once('error', () => reject(new PreviewError('Could not start the existing asset stager.')));
    child.once('exit', (code, signal) => code === 0 && !signal ? resolve()
      : reject(new PreviewError('The existing SDK/image asset stager failed.')));
  });
}

export async function preparePreview(env = process.env, root = ROOT) {
  require(Number(process.versions.node.split('.')[0]) >= 24, 'Preview preparation requires Node 24 or newer.');
  const expected = imageOptions(env, root);
  require(!await exists(path.join(root, 'frontend/public/unkernel')),
    'Generated frontend/public/unkernel already exists; use a clean checkout or explicitly remove that generated directory.');
  const acquired = await acquireImage(expected, {
    cacheDirectory: path.join(root, 'node_modules/.cache/unkernel-preview'),
  });
  await stage(acquired.filename, expected.sha256, root);
  return { success: true, source: acquired.source, imageBytes: expected.bytes,
    imageSha256: expected.sha256, execution: 'browser-local', guestExecutedDuringBuild: false };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { console.log(JSON.stringify(await preparePreview())); }
  catch (error) {
    console.error(error instanceof PreviewError ? error.message : 'Preview preparation failed.');
    process.exitCode = 1;
  }
}
