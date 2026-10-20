@pixiv/three-vrm 3.5.5 — https://github.com/pixiv/three-vrm

MIT license; see LICENSE. The bundled ESM runtime comes from the pinned npm
distribution and includes the project's core, material, constraint, and spring-bone
modules. Its bare `three` imports were rewritten to the local vendored Three.js.
manifest.json records upstream URLs and SHA-256 checksums before and after rewriting.
No CDN requests are made at runtime. Avatar assets retain their own licenses.
