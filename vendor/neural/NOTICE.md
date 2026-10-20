# Local neural texture completion

LaMa predicts missing texture pixels from the surrounding visible image. This is learned 2D inpainting, not a camera-conditioned multiview reconstruction, and it cannot recover the true appearance of unseen surfaces.

## LaMa model

- Authors: Roman Suvorov, Elizaveta Logacheva, Anton Mashikhin, Anastasia Remizova, Arsenii Ashukha, Aleksei Silvestrov, Naejin Kong, Harshith Goka, Kiwoong Park, and Victor Lempitsky.
- Original project: https://github.com/advimman/lama
- ONNX conversion: https://github.com/Carve-Photos/lama
- Model card: https://huggingface.co/Carve/LaMa-ONNX
- Revision: `c3c0c9e468934d62e79c329e35d82dd09ff8c444`
- File: `lama_fp32.onnx`, 208,044,816 bytes.
- SHA-256: `1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6`
- License: Apache License 2.0; see [LaMa-LICENSE](./LaMa-LICENSE).
- Export contract: https://github.com/Carve-Photos/lama/blob/main/export_LaMa_to_onnx.ipynb

The unmodified model is downloaded from its pinned Hugging Face revision only when AI texture generation is selected. Its exact length and SHA-256 are checked before use, including cached copies. The model is not bundled in this repository.

## ONNX Runtime Web

- Version: `1.26.0`, Microsoft Corporation.
- Project: https://github.com/microsoft/onnxruntime/tree/v1.26.0
- License: MIT; see [ORT-LICENSE](./ORT-LICENSE) and [ORT-ThirdPartyNotices.txt](./ORT-ThirdPartyNotices.txt).
- Runtime assets: `https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/`
- Loaded files: `ort.webgpu.min.mjs`, `ort-wasm-simd-threaded.asyncify.mjs`, and `ort-wasm-simd-threaded.asyncify.wasm`.

The runtime is loaded on demand inside a dedicated worker. WebGPU is preferred; an unavailable or failed GPU initialization can use single-threaded local WebAssembly. CPU fallback remains neural inference, and failures never silently substitute procedural textures. Uploads and generated pixels are not sent to either asset host.

The browser implementation was informed by the public tensor and runtime examples in https://github.com/luojiyin1987/Instant-Cleanup (MIT); Flowmotion's worker, caching, integrity, cancellation, and texture integration are independently implemented.
