# A release fetches only the models it names

Decision (2026-12-12, @joshxpierce): a release build downloads only the model files that `packages/models/shipping.json` names, and takes each only when its size and SHA-256 match that tracked file. The test voice's file is on its never list, so it is never downloaded to a release runner. A bundle that still holds something it must not is refused before anything is signed.

1. **Fetched by name, into an empty folder.** `npm run fetch-shipping -w @uuli/models` asks the models release for the named files only. A file that is not named, a wrong size or hash, or a tar that holds anything under a `voices/` folder stops it before anything is unpacked.
2. **Checked before signing.** `check-bundle.ts` refuses a bundle with a voice, audio or `.safetensors` file that the manifest does not list by hash, models that did not come through this fetch, a `.env` file, a key or certificate, a database's data, or a missing piece. It runs on the stage in the build job, again in the signing job before the certificate is imported, and on the app before and after it goes into the disk image.
3. **Developers fetch as before.** `npm run fetch -w @uuli/models` still brings everything, the test voice included.
4. **A new models release is a change to `shipping.json`**: the tag, and each file's size and SHA-256, in a pull request.

Why: the test voice is a real person's, lent for testing only (`2026-12-04_uuli-speaks-with-its-own-voice.md`). The release build used to download every file of the models release, the voice among them, and counted on the stage to leave it out. One switch or one mistake there would have shipped it. It also checked each file against sums kept in the same release, so whoever could change the release could change both. Now the hashes are in the repo, and shipping a different file takes a reviewed change.

Code: `packages/models/shipping.json`, `packages/models/scripts/shipping.ts`, `apps/desktop/scripts/check-bundle.ts`.
