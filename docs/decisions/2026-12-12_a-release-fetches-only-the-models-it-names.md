# A release fetches only the models it names

Decision (2026-12-12, @joshxpierce): A release downloads only the named archives pinned by size and checksum. The approved Uuli voice has a separate archive and file checksum. The older testing archive remains excluded.

1. **Fetched by name, into an empty folder.** `npm run fetch-shipping -w @uuli/models` asks the models release for the named files only. A file that is not named, a wrong size or hash, or any voice outside the approved archive stops it before anything is unpacked.
2. **Checked before signing.** `check-bundle.ts` refuses a bundle with a voice, audio or `.safetensors` file that the manifest does not list by hash, models that did not come through this fetch, a `.env` file, a key or certificate, a database's data, or a missing piece. It runs on the stage in the build job, again in the signing job before the certificate is imported, and on the app before and after it goes into the disk image.
3. **Developer builds.** The same approved voice is available to developers fetching the pinned models release.
4. **A new models release is a change to `shipping.json`**: the tag, and each file's size and SHA-256, in a pull request.

Pinning the archives and the approved voice separately lets the release check reject any other voice, even at the expected path.
