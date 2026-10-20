# Mediabunny 1.61.6

`mediabunny.min.mjs` is the unmodified browser ESM distribution from the upstream
v1.61.6 release. It provides the H.264 WebCodecs integration and MP4 muxer used by
Flowmotion. All runtime imports are local; no package installation or server-side
encoding is required.

- Release: https://github.com/Vanilagy/mediabunny/releases/tag/v1.61.6
- Download: https://github.com/Vanilagy/mediabunny/releases/download/v1.61.6/mediabunny.min.mjs
- Corresponding source: https://github.com/Vanilagy/mediabunny/tree/v1.61.6
- Source archive: https://github.com/Vanilagy/mediabunny/archive/refs/tags/v1.61.6.zip
- License: Mozilla Public License 2.0; see `LICENSE`.
- Copyright (c) 2026-present, Vanilagy and contributors.
- SHA-256: `cc6f1f3d5e09758eafc15f7c2712439be3f2e25c301d096b11405a2f78a96e8f`

API references:

- https://mediabunny.dev/guide/media-sources#canvassource
- https://mediabunny.dev/guide/writing-media-files
- https://mediabunny.dev/guide/supported-formats-and-codecs#querying-codec-encodability

The host browser must expose WebCodecs with an available H.264 encoder. Encoding
capability is checked at the requested output size before frames are rendered.
