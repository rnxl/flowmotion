# FFmpeg browser converter

The JavaScript wrapper files are the unmodified ESM distribution of
`@ffmpeg/ffmpeg` 0.12.15, copyright Jerome Wu, under the MIT license. See
[LICENSE-wrapper.txt](LICENSE-wrapper.txt).

`ffmpeg-core.js` and the WASM bytes are the unmodified single-thread ESM
distribution of `@ffmpeg/core` 0.12.10. The package declares
`GPL-2.0-or-later`; see [LICENSE-core.txt](LICENSE-core.txt). Its build includes
FFmpeg 5.1.4 and codec libraries including x264, x265 and libvpx. The wrapper's
MIT license does not replace the core or its libraries' licenses.

The original WASM binary is split into four byte-exact chunks for static hosts
with per-file upload limits. `wasm-manifest.json` records the original length,
SHA-256, and each chunk's length and SHA-256. The app reconstructs it locally;
no decoder code has been modified. All assets load from the site's own origin.
Single-thread execution does not require cross-origin-isolation headers.

Upstream packages and source/build instructions:

- Wrapper package: https://registry.npmjs.org/@ffmpeg/ffmpeg/-/ffmpeg-0.12.15.tgz
- Core package: https://registry.npmjs.org/@ffmpeg/core/-/core-0.12.10.tgz
- Release source: https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v12.15
- Release source archive: https://github.com/ffmpegwasm/ffmpeg.wasm/archive/refs/tags/v12.15.tar.gz
- Build/dependency source versions: https://github.com/ffmpegwasm/ffmpeg.wasm/blob/v12.15/Dockerfile
- FFmpeg source: https://github.com/FFmpeg/FFmpeg/tree/n5.1.4
- FFmpeg source archive: https://github.com/FFmpeg/FFmpeg/archive/refs/tags/n5.1.4.tar.gz
- Build instructions: https://ffmpegwasm.netlify.app/docs/contribution/building-ffmpeg/

`upstream-build.Dockerfile` is included as an exact copy of the release's build
recipe and identifies the linked library repositories and revisions. Package
metadata is retained in the two `*-package.json` files. Keep these notices and
the license files with redistributed converter assets.
