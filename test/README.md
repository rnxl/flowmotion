# Browser checks

Serve the project as a static site and open `test/video-import-qa.html`. Select **Run video import checks** to exercise real video decoding, fallback conversion, active cancellation, and damaged-file rejection. The page provides downloadable fixtures for testing the regular file chooser.

The latest local run passed native H.264 MP4/MOV, HEVC MOV/MKV, and VP8 WebM imports; converted Main8 and Main10 raw HEVC, MPEG-4 AVI, and H.264 transport streams to playable MP4; and passed cancellation and damaged-file checks. Native codec support varies by browser and operating system, so the page checks the decoded result rather than requiring every container to use the same path.

Run the importer validation and vendored-asset integrity checks with:

```sh
node --test test/video-import.test.mjs
```

The HEVC fixture sources are listed in `fixtures/SOURCES.md`. Test pages and fixtures are not needed when deploying the app.
