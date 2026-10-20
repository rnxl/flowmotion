# Browser checks

Serve the project as a static site and open `test/video-import-qa.html`. Select **Run video import checks** to exercise real video decoding, fallback conversion, active cancellation, and damaged-file rejection. The page provides downloadable fixtures for testing the regular file chooser.

The latest local run passed native H.264 MP4/MOV, HEVC MOV/MKV, and VP8 WebM imports; converted Main8 and Main10 raw HEVC, MPEG-4 AVI, and H.264 transport streams to playable MP4; and passed cancellation and damaged-file checks. Native codec support varies by browser and operating system, so the page checks the decoded result rather than requiring every container to use the same path.

Run the importer validation and vendored-asset integrity checks with:

```sh
node --test test/video-import.test.mjs
```

The HEVC fixture sources are listed in `fixtures/SOURCES.md`. Test pages and fixtures are not needed when deploying the app.

For proportions, face stability and the neck join, open `test/natural-motion-qa.html` and select **Track and compare**. It uses the same source rig, cutout and motion track for both renderers. Play or scrub the comparison, use the timestamp buttons, and inspect the paired head crops. Synthetic cases exercise changing limb lengths, weak ear detections and narrow shoulders; the cutout toggle checks the unmasked fallback. **Download source rig** and **Download cutout** save the data needed to replay a geometry issue without running detection again.

This comparison requires an optional copy of the pre-change renderer at `outputs/baseline-natural/puppet.js`. Keep any relative imports that snapshot needs. The baseline snapshot is only for development, is not included as a runtime dependency, and is not needed by the app. The local comparison confirmed stable source proportions through the squat; visual quality should also be checked with the intended character and reference clip.
