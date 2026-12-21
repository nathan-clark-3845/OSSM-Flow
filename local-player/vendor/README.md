# Browser flashing dependencies

These files are vendored so the USB installer needs no CDN or package installation.

- `esptool-js/bundle.mjs`: unmodified `bundle.js` from the official npm package `esptool-js@0.7.1`, renamed for explicit module MIME handling. Source: https://github.com/espressif/esptool-js. Apache-2.0; see `esptool-js/LICENSE`. Its pako and atob-lite dependency licenses are included beside it. The published bundle also embeds Espressif flasher stubs.
- `spark-md5/spark-md5.min.js`: unmodified file from `spark-md5@3.0.2`. Source: https://github.com/satazor/js-spark-md5. See `spark-md5/LICENSE`. Used solely for the ESP flashing protocol's post-write checksum verification.

Pinned archive SHA-256 digests (npm downloads used for this release):

- `esptool-js-0.7.1.tgz`: `2fec38259eaeb65aacfac87806625c2da6d2296da59c6dfaee7debba9f63f6b9`
- `spark-md5-3.0.2.tgz`: `a9934737094fc9479f73e9fbe651b1f93da7d1af8f0f126dee028d62b92ae360`
