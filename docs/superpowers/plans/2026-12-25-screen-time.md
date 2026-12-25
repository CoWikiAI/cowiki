# Screen time implementation plan

- [x] Test interval counting and device-only visibility with Node's test runner.
      Add web/src/plugins/activity/ model and integrate the trusted host.
- [x] Test capture, gaps, pause, overlap, private data, retention and clear
      against a temporary database. Wire the macOS sampler to Tauri.
- [x] Build the bilingual day view, date navigation, app drilldown, settings
      and Markdown copy. Use desktop IPC fixtures for Chromium and WebKit.
- [x] Inspect the rendered view. Check npm test, build, lint, native tests
      and an isolated macOS app build. Never turn on personal tracking in QA.
