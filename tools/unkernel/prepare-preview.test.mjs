import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { acquireImage, imageOptions, KNOWN_IMAGE, MAX_IMAGE_BYTES, PreviewError } from './prepare-preview.mjs';
import { hostOptions, verifyHost } from './verify-host.mjs';

const pin = bytes => ({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
const fixture = Buffer.from('A small inert image fixture; never executed.\n');
const spec = { ...pin(fixture), url: 'https://assets.example/fixture.erofs?private-build-token=do-not-log' };
const hostSpec = pin(Buffer.alloc(128, 3));
async function temporary(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'unkernel-preview-'));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
function bodyResponse(bytes = fixture, headers = {}) {
  return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length), ...headers } });
}
function streamResponse(chunks) {
  return new Response(new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
  }), { status: 200 });
}

test('image options keep the qualified default and require explicit custom pins/sizes', () => {
  const defaults = imageOptions({ UNKERNEL_IMAGE_PATH: 'fixture.erofs' }, '/project');
  assert.equal(defaults.sha256, KNOWN_IMAGE.sha256);
  assert.equal(defaults.bytes, 213225472);
  assert.equal(defaults.localPath, '/project/fixture.erofs');
  assert.equal(imageOptions({ UNKERNEL_IMAGE_PATH: 'local', UNKERNEL_IMAGE_URL: 'invalid' }, '/project').url, undefined);
  for (const env of [{}, { UNKERNEL_IMAGE_URL: 'http://assets.example/image' },
    { UNKERNEL_IMAGE_URL: 'https://user:secret@assets.example/image' },
    { UNKERNEL_IMAGE_PATH: 'x', UNKERNEL_IMAGE_SHA256: 'A'.repeat(64) },
    { UNKERNEL_IMAGE_PATH: 'x', UNKERNEL_IMAGE_SHA256: 'a'.repeat(64) },
    { UNKERNEL_IMAGE_PATH: 'x', UNKERNEL_IMAGE_BYTES: '1.5' },
    { UNKERNEL_IMAGE_PATH: 'x', UNKERNEL_IMAGE_BYTES: String(MAX_IMAGE_BYTES + 1) }])
    assert.throws(() => imageOptions(env), PreviewError);
});

test('a local verified image takes priority and performs no request', async () => {
  await temporary(async directory => {
    const filename = path.join(directory, 'local.erofs');
    await writeFile(filename, fixture);
    const result = await acquireImage({ ...spec, localPath: filename }, {
      fetchImpl() { throw new Error('A local image must not be fetched.'); },
    });
    assert.deepEqual(result, { filename, source: 'local' });
    const alias = path.join(directory, 'alias');
    await symlink(filename, alias);
    await assert.rejects(acquireImage({ ...spec, localPath: alias }), PreviewError);
    await writeFile(filename, Buffer.alloc(fixture.length, 1));
    await assert.rejects(acquireImage({ ...spec, localPath: filename }), /SHA-256/);
  });
});

test('streamed acquisition commits verified bytes once and validates cache reuse', async () => {
  await temporary(async cacheDirectory => {
    let requests = 0;
    const fetchImpl = async () => { requests++; return streamResponse([fixture.subarray(0, 7), fixture.subarray(7)]); };
    const first = await acquireImage(spec, { cacheDirectory, fetchImpl });
    assert.equal(first.source, 'download');
    assert.deepEqual(await readFile(first.filename), fixture);
    const second = await acquireImage(spec, { cacheDirectory, fetchImpl });
    assert.equal(second.source, 'cache');
    assert.equal(requests, 1);
    assert.deepEqual(await readdir(cacheDirectory), [`${spec.sha256}.erofs`]);
    await writeFile(first.filename, Buffer.alloc(fixture.length, 0));
    await assert.rejects(acquireImage(spec, { cacheDirectory, fetchImpl }), /SHA-256/);
    assert.equal(requests, 1, 'A corrupt cache is not silently replaced or retried.');
  });
});

test('wrong hash, oversize, truncation and declared-length failures remove only partial downloads', async () => {
  for (const kind of ['hash', 'oversize', 'truncated', 'length', 'encoding']) {
    await temporary(async cacheDirectory => {
      const unrelated = path.join(cacheDirectory, 'retain-this');
      await writeFile(unrelated, 'unchanged');
      const fetchImpl = async () => {
        if (kind === 'hash') return bodyResponse(Buffer.alloc(fixture.length, 2));
        if (kind === 'oversize') return streamResponse([fixture, Buffer.of(1)]);
        if (kind === 'truncated') return streamResponse([fixture.subarray(1)]);
        if (kind === 'length') return bodyResponse(fixture, { 'content-length': String(fixture.length + 1) });
        return bodyResponse(fixture, { 'content-encoding': 'gzip' });
      };
      await assert.rejects(acquireImage(spec, { cacheDirectory, fetchImpl }), PreviewError);
      assert.deepEqual(await readdir(cacheDirectory), ['retain-this']);
      assert.equal(await readFile(unrelated, 'utf8'), 'unchanged');
    });
  }
});

test('redirects remain HTTPS, bounded and do not expose signed URL text in errors', async () => {
  for (const kind of ['http', 'loop', 'network']) {
    await temporary(async cacheDirectory => {
      let requests = 0;
      const fetchImpl = async () => {
        requests++;
        if (kind === 'network') throw new Error(spec.url);
        return new Response(null, { status: 302, headers: {
          location: kind === 'http' ? 'http://assets.example/file' : spec.url,
        } });
      };
      await assert.rejects(acquireImage(spec, { cacheDirectory, fetchImpl }), error => {
        assert.ok(error instanceof PreviewError);
        assert.ok(!error.message.includes('do-not-log'));
        return true;
      });
      assert.ok(requests <= 6);
      assert.deepEqual(await readdir(cacheDirectory), []);
    });
  }
});

test('interrupting a pending stream removes its partial file', async () => {
  await temporary(async cacheDirectory => {
    const controller = new AbortController();
    const fetchImpl = async () => new Response(new ReadableStream({
      start(stream) { stream.enqueue(fixture.subarray(0, 4)); queueMicrotask(() => controller.abort()); },
    }));
    await assert.rejects(acquireImage(spec, { cacheDirectory, fetchImpl, signal: controller.signal }), /interrupted/);
    assert.deepEqual(await readdir(cacheDirectory), []);
  });
});

test('image redirect and error cleanup do not wait for an unsettled body cancellation',
  { timeout: 1000 }, async () => {
    for (const status of [302, 503]) {
      await temporary(async cacheDirectory => {
        let requests = 0;
        let cancellations = 0;
        const fetchImpl = async () => {
          if (requests++) return bodyResponse();
          return new Response(new ReadableStream({
            cancel() { cancellations++; return new Promise(() => {}); },
          }), { status, headers: { location: 'https://assets.example/final.erofs' } });
        };
        if (status === 302) {
          const result = await acquireImage(spec, { cacheDirectory, fetchImpl });
          assert.deepEqual(await readFile(result.filename), fixture);
          assert.equal(requests, 2);
        } else {
          await assert.rejects(acquireImage(spec, { cacheDirectory, fetchImpl }), /HTTP 200/);
          assert.deepEqual(await readdir(cacheDirectory), []);
        }
        assert.equal(cancellations, 1);
      });
    }
  });

test('Vercel configuration stays static, local-only, isolated and revalidates unversioned images', async () => {
  const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.outputDirectory, 'frontend/dist');
  assert.match(config.installCommand, /npm ci --prefix tools\/unkernel/);
  assert.match(config.installCommand, /npm ci --prefix frontend/);
  assert.match(config.buildCommand, /prepare-preview\.mjs/);
  assert.match(config.buildCommand, /VITE_LOCAL_ONLY=1/);
  for (const key of ['functions', 'rewrites', 'redirects', 'routes'])
    assert.equal(config[key], undefined);
  const global = config.headers.find(row => row.source === '/(.*)').headers;
  assert.ok(global.some(row => row.key === 'Cross-Origin-Opener-Policy' && row.value === 'same-origin'));
  assert.ok(global.some(row => row.key === 'Cross-Origin-Embedder-Policy' && row.value === 'require-corp'));
  const image = config.headers.find(row => row.source.includes('erofs')).headers;
  assert.ok(image.some(row => row.key === 'Content-Type' && row.value === 'application/octet-stream'));
  const allRuntimeAssets = config.headers.find(row => row.source === '/unkernel/(.*)').headers;
  assert.ok(allRuntimeAssets.some(row => row.key === 'Cache-Control' && row.value.includes('must-revalidate')));
  assert.ok(!config.headers.some(group => group.headers.some(row =>
    row.key.toLowerCase() === 'cache-control' && row.value.includes('immutable'))));
  assert.ok(!image.some(row => /content-encoding/i.test(row.key)));
});

test('host CLI defaults to the qualified pin and requires a complete bounded custom pin', () => {
  assert.deepEqual(hostOptions(['--url', 'https://preview.example/']), {
    url: 'https://preview.example/', expected: KNOWN_IMAGE,
  });
  assert.deepEqual(hostOptions(['--url', 'https://preview.example/',
    '--sha256', hostSpec.sha256, '--bytes', String(hostSpec.bytes)]), {
    url: 'https://preview.example/', expected: hostSpec,
  });
  for (const args of [[], ['--url', 'https://preview.example/', '--sha256', hostSpec.sha256],
    ['--url', 'https://preview.example/', '--bytes', '128'],
    ['--url', 'https://preview.example/', '--sha256', 'A'.repeat(64), '--bytes', '128'],
    ['--url', 'https://preview.example/', '--sha256', hostSpec.sha256, '--bytes', '63'],
    ['--url', 'https://preview.example/', '--sha256', hostSpec.sha256, '--bytes', '128.0'],
    ['--url', 'https://preview.example/', '--sha256', hostSpec.sha256, '--bytes', String(MAX_IMAGE_BYTES + 1)],
    ['--url', 'https://first.example/', '--url', 'https://second.example/']])
    assert.throws(() => hostOptions(args), PreviewError);
});

function hostFixture(change) {
  const isolation = { 'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin',
    'cache-control': 'public, max-age=0, must-revalidate' };
  return async (input, options = {}) => {
    const target = new URL(input);
    const headers = { ...isolation };
    if (change === 'isolation') delete headers['cross-origin-embedder-policy'];
    if (change === `immutable:${target.pathname}`)
      headers['cache-control'] = 'public, max-age=31536000, immutable';
    if (target.pathname === '/') return new Response('<html></html>', {
      headers: { ...headers, 'content-type': 'text/html' },
    });
    if (target.pathname === '/unkernel/config.json') return Response.json({
      sdk: change === 'cross-origin' ? 'https://other.example/web.mjs' : '/unkernel/sdk/web.mjs',
      images: { chromium: '/unkernel/chromium.erofs' },
      ...(change === 'relay' ? { wisp: 'wss://relay.example/wisp/' } : {}),
    }, { headers });
    if (target.pathname === '/unkernel/setup-manifest.json') return Response.json({
      sdkVersion: '0.2.0-261127-3b71fa5', imageSha256: hostSpec.sha256,
      imageBytes: change === 'pin' ? hostSpec.bytes + 1 : hostSpec.bytes,
    }, { headers });
    if (target.pathname.includes('__missing')) return new Response(null, { status: change === 'fallback' ? 200 : 404 });
    if (options.method === 'HEAD') return new Response(null, { headers: {
      ...headers, 'content-type': target.pathname.endsWith('.wasm') ? 'application/wasm'
        : target.pathname.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream',
      'content-length': String(hostSpec.bytes),
    } });
    if (options.headers.Range === `bytes=${hostSpec.bytes}-`) return new Response(null, { status: 416,
      headers: { 'content-range': `bytes */${hostSpec.bytes}` } });
    const body = Buffer.alloc(64);
    return new Response(body, { status: change === 'range' ? 200 : 206, headers: {
      ...headers, 'content-range': `bytes 0-63/${hostSpec.bytes}`, 'content-length': '64',
      'accept-ranges': 'bytes', ...(change === 'gzip' ? { 'content-encoding': 'gzip' } : {}),
    } });
  };
}

test('HTTP verification checks delivery only and rejects hidden hosting regressions', async () => {
  const result = await verifyHost('https://preview.example/', { fetchImpl: hostFixture(), expected: hostSpec });
  assert.equal(result.fullImageSha256VerifiedByThisProbe, false);
  assert.equal(result.guestExecuted, false);
  for (const change of ['isolation', 'cross-origin', 'relay', 'pin', 'fallback', 'range', 'gzip',
    ...['/', '/unkernel/config.json', '/unkernel/setup-manifest.json', '/unkernel/sdk/web.mjs',
      '/unkernel/sdk/unkernel.wasm', '/unkernel/chromium.erofs'].map(value => `immutable:${value}`)])
    await assert.rejects(verifyHost('https://preview.example/', {
      fetchImpl: hostFixture(change), expected: hostSpec,
    }), PreviewError);
});

test('HTTP failure cleanup does not wait for an unsettled body cancellation',
  { timeout: 1000 }, async () => {
    let cancellations = 0;
    await assert.rejects(verifyHost('https://preview.example/', {
      fetchImpl: async () => new Response(new ReadableStream({
        cancel() { cancellations++; return new Promise(() => {}); },
      }), { status: 503 }),
      expected: hostSpec,
    }), /HTTP 200/);
    assert.equal(cancellations, 1);
  });
