Three.js 0.180.0 — https://github.com/mrdoob/three.js/tree/r180

MIT license; see LICENSE. Runtime files come from the pinned npm distribution.
GLTFLoader, GLTFExporter, OrbitControls, and BufferGeometryUtils bare `three` import specifiers
were rewritten to the local build/three.module.min.js. The core builds are unchanged.
manifest.json records upstream URLs and SHA-256 checksums before and after rewriting.
No CDN requests are made at runtime.
