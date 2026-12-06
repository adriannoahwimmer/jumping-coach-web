# Changed in this copy

`vision_bundle.mjs` is `@mediapipe/tasks-vision` 1.3.0 from npm with one change: the usage logger
(`flush()`, which posts statistics about the models' use to `https://odml.pa.googleapis.com/v1/log`
every 60 s) drops its queue instead of sending it. The page promises that nothing leaves the
device; the Content-Security-Policy in `_headers` blocks the request as well.

Search for "Jumping Coach:" in the file to find the change.
