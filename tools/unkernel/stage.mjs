/** Stage public SDK assets and a separately prepared, explicitly pinned guest image. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, stat, lstat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';

const version = '0.2.0-261127-3b71fa5';
const { values } = parseArgs({ strict: true, options: {
  image: { type: 'string' }, sha256: { type: 'string' },
  out: { type: 'string' }, sdk: { type: 'string' },
} });
if (!values.image || !/^[0-9a-f]{64}$/.test(values.sha256 ?? ''))
  throw new Error('Supply --image PATH and its explicit --sha256 SHA256.');
const image = path.resolve(values.image);
const sdk = path.resolve(values.sdk ?? fileURLToPath(new URL('./node_modules/unkernel/', import.meta.url)));
const out = path.resolve(values.out ?? fileURLToPath(new URL('../../frontend/public/unkernel/', import.meta.url)));
const temporary = `${out}.staging-${process.pid}`;
const info = await lstat(image);
if (!info.isFile() || info.size < 1 || info.size > 4 * 1024 ** 3)
  throw new Error('Image must be a regular file of at most 4 GiB.');
try { await lstat(out); throw new Error('Output already exists; use a new directory.'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const meta = JSON.parse(await readFile(path.join(sdk, 'package.json'), 'utf8'));
if (meta.name !== 'unkernel' || meta.version !== version) throw new Error('SDK version does not match the pinned experiment.');
const digest = async file => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};
if (await digest(image) !== values.sha256) throw new Error('Image SHA-256 mismatch.');
await mkdir(path.dirname(out), { recursive: true });
await mkdir(temporary);
try {
  await cp(path.join(sdk, 'dist'), path.join(temporary, 'sdk'), { recursive: true });
  for (const notice of ['LICENSE', 'LICENSE-MIT', 'THIRD-PARTY.md'])
    await cp(path.join(sdk, notice), path.join(temporary, notice));
  await cp(image, path.join(temporary, 'chromium.erofs'));
  if (await digest(path.join(temporary, 'chromium.erofs')) !== values.sha256)
    throw new Error('Copied image did not match its pin.');
  await writeFile(path.join(temporary, 'config.json'), JSON.stringify({
    sdk: '/unkernel/sdk/web.mjs', images: { chromium: '/unkernel/chromium.erofs' },
    memoryMiB: 2048, cpus: 4, timeoutMs: 180000,
  }, null, 2) + '\n');
  await writeFile(path.join(temporary, 'setup-manifest.json'), JSON.stringify({
    sdkVersion: version, imageSha256: values.sha256, imageBytes: (await stat(image)).size,
    qualification: 'Asset staging only; run the real guest smoke separately.',
  }, null, 2) + '\n');
  await rename(temporary, out);
  console.log(JSON.stringify({ out, sdkVersion: version, imageBytes: info.size, imageSha256: values.sha256 }));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
