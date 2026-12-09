# Static browser-local preview

This deployment serves the frontend, Unkernel SDK and a prepared Chromium
filesystem image. Linux, Node and Playwright run in the visitor's browser.
The preview config builds with `VITE_LOCAL_ONLY=1`: it adds no execution
function, queue, artifact service or network relay.

The guest remains alive between successful Runs; each Run starts a fresh
Node process and the example starts and closes Chromium. This deployment
does not include the separate research experiment that retains Chromium.
The ordinary build's server runner remains unchanged.

## Prepare the image

Use Node 24 or newer. Follow [the image recipe and runtime limits](UNKERNEL.md)
to prepare your own compatible image, or obtain the exact qualified artifact
through its separately maintained distribution. A clone does not contain it,
and this repository does not publish a download URL.

The default expected artifact is 213,225,472 bytes, SHA-256:

```text
cffe14c6af743d1937b2eaf134990145f5b561275f5b12bb34fda022a4aa4651
```

For a local build, reuse an existing image without downloading it:

```sh
export UNKERNEL_IMAGE_PATH=/absolute/path/to/chromium.erofs
npm ci --prefix tools/unkernel
npm ci --prefix frontend
node tools/unkernel/prepare-preview.mjs
VITE_LOCAL_ONLY=1 npm run build --prefix frontend
```

Preparation verifies the source SHA-256 and size, then calls the existing
SDK stager, which checks its pinned SDK version, retains the three SDK notice
files and verifies the copied image again. It never boots or executes the
image. Generated assets go into ignored `frontend/public/unkernel/`; Vite
copies them into `frontend/dist/`. An existing generated directory fails
preparation rather than being deleted. Use a clean checkout or explicitly
remove only that generated directory before restaging.

A remote build can instead set `UNKERNEL_IMAGE_URL` to its HTTPS artifact
URL. Set it in the build environment, not in source. A local image path takes
precedence. URLs and signed query values are not printed or embedded in the
frontend, config or setup manifest. The downloader permits at most five
HTTPS redirects, requests identity encoding, streams at most the exact pinned
size and has a five-minute deadline. It commits only checksum-verified bytes;
failed partial downloads are removed. It does not install OS packages or
execute guest preparation commands.

Verified downloads use a SHA-keyed cache under
`node_modules/.cache/unkernel-preview/`. Existing cache entries are checked
again and corrupt entries fail; they are not silently replaced. Cache
retention between builds depends on the host.

To use a different compatible image, set both `UNKERNEL_IMAGE_SHA256` and
`UNKERNEL_IMAGE_BYTES`. Sizes are bounded to 512 MiB. A changed image requires
its own real guest qualification; a successful checksum is not compatibility
evidence. Retain its applicable notices and corresponding build/source
materials alongside its distribution.

## Vercel project

Create a project with this repository's root as its root directory and select
Node 24.x or newer. Configure the image build variables above. The committed
`vercel.json` explicitly installs the two lockfiles, prepares assets, builds
the local-only frontend and publishes `frontend/dist`. No credentials belong
in `vercel.json` or frontend environment variables.

Vercel documents these overrides in its
[static configuration reference](https://vercel.com/docs/project-configuration/vercel-json)
and explains project roots and static output in
[Configuring a Build](https://vercel.com/docs/builds/configure-a-build).

The configuration supplies COOP/COEP and same-origin resource headers, plus
JavaScript, WebAssembly and image MIME types. HTML and all `/unkernel/` assets,
including unversioned SDK modules, configuration and the image, explicitly
revalidate instead of receiving a year-long immutable cache policy.
No application fallback rewrite hides missing worker/Wasm/image
files behind an HTML response. The
[custom response header reference](https://vercel.com/docs/project-configuration/vercel-json#headers)
describes matching static responses with these rules.

The image is already an EROFS filesystem compressed with zstd. The host must
serve exact byte ranges of that file with identity content encoding, HTTP
206 and correct `Content-Range`/`Content-Length`; unsatisfiable ranges must
return 416. It must not turn a small range into a full 213 MB response.
SDK and image URLs remain same-origin. A direct third-party Blob/CDN URL
does not satisfy the current frontend configuration policy.

Prefer a Git-triggered build that obtains the image during the build, rather
than uploading generated assets as source with a CLI. Vercel's
[limits reference](https://vercel.com/docs/limits#static-file-uploads),
checked on December 9, 2026, limits total CLI source uploads to 100 MB on Hobby
and 1 GB on Pro. That source-upload limit does not establish a limit for an
individual generated build asset. Check current plan limits before deployment.
A 213 MB asset and its range behavior still need verification on the actual
preview; this configuration alone does not establish a successful Vercel
deployment.

## Verify the actual preview

Run the finite source controls before deployment:

```sh
node --test tools/unkernel/prepare-preview.test.mjs
```

After a preview is available:

```sh
node tools/unkernel/verify-host.mjs --url https://your-preview.example/
```

For a custom image, supply both explicit verification pins:

```sh
node tools/unkernel/verify-host.mjs --url https://your-preview.example/ \
  --sha256 YOUR_LOWERCASE_IMAGE_SHA256 --bytes EXACT_IMAGE_BYTES
```

The verifier accepts image sizes from 64 bytes through 512 MiB. Omitting both
pin options selects the qualified default; supplying only one fails.

The verifier checks anonymous static delivery, isolation, MIME and exact
revalidation headers for HTML, configuration, SDK and image responses,
same-origin asset configuration, the declared image pin, image HEAD length,
one 64-byte range, an invalid range and missing-asset 404 behavior. It reads
bounded small responses and never downloads the complete disk image.
Consequently it **does not independently verify the full image SHA-256**.
That verification belongs to build staging.

The same command accepts a loopback HTTP origin for local delivery checks.
An ordinary Vite preview does not apply `vercel.json`, so missing headers
correctly fail this check. A local server that applies those rules can test
the verifier, but cannot establish Vercel's actual delivery behavior.

Then run the real frontend smoke at that exact preview: first and repeated
successful examples with PNGs, Reset, invalid JavaScript, Cancel after actual
guest output and recovery. Verify actual guest exits and session retirement,
and confirm no execution API or artifact-upload request occurred. HTTP checks
alone do not qualify browser behavior, arbitrary snippets or leak freedom.

This preview intentionally has no guest Internet relay. Start with
`page.setContent()` examples. There is no server-side browser executor to
configure, and no relay endpoint or authentication service is introduced here.
