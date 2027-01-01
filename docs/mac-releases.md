# Release Uuli for Mac

A push to `main` starts **Desktop installer draft** unless it only changes `README.md`, the README banner or Markdown under `docs/`. Manual runs on main are always available. It runs in four steps, each a job of its own (`docs/decisions/2026-12-12_a-release-is-built-and-signed-in-separate-jobs.md`):

1. **build** stages the server and compiles the shell for Apple silicon. It holds no signing secret.
2. **sign** automatically signs, bundles, notarizes and packages the successful build on main.
3. **verify** opens the finished disk image and runs the checks that run the app’s own code. It holds no secret.
4. **draft** attaches the DMG and its SHA-256 checksum to a GitHub draft.

Only a human maintainer may publish a release. Agents and workflows may prepare and verify drafts only. Never publish, mark a release latest, or create a release tag, even when asked to merge or ship. A maintainer must open the verified draft in GitHub Releases and personally select **Publish release**.

The first draft is `v0.0.1`. A successful current installer build refreshes that draft with the latest main commit, installer, checksum and cumulative GitHub release notes. Add your own notes outside the generated section to keep them on later builds. The upload job includes the proposed tag on every edit and verifies the release ID and tag before removing older assets. If GitHub replaces the tag with an `untagged-*` name, the job can restore a single matching installer draft using its title and generated notes. If several match and none has the intended tag, it stops for review.

Publishing `v0.0.1` makes the next installer build start `v0.0.2`. Each run builds its own commit. Only the final draft job waits for other runs. Superseded builds skip the draft, except that changes ignored by the installer trigger do not disqualify a build. Once uploads start, the job finishes that set before handing off to another run.

Each upload has five minutes. After an interruption, the job checks the draft and the asset digest before retrying a transient failure up to twice. The upload step has 25 minutes and the whole draft job has 40 minutes. If the draft job fails, keep the release private. Rerun the failed job for the current commit to reuse matching assets. If a package digest conflicts, start a fresh workflow run and verify its complete draft before publishing.

You can run the workflow again on main to refresh the current draft after configuring signing.

The build reuses Cargo dependencies for the same lockfile, release profile, compiler and SDK. A cached Postgres installation must match the pinned versions and pass the same relocation, vector and text search checks as a new build. Shell compilation runs alongside staging and its smoke test. The shell embeds the loading pages. The signing job adds the staged server and Node using the release bundle configuration. Signing and verification always run on the new app. The signing job compresses the updater while it builds and notarizes the disk image. Both must succeed.

The installer uses LZFSE compression so checks can read a mounted image quickly. After verifying the artifact checksums, the verification job checks the updater and mounted installer in parallel. A failure in either blocks the draft. For timing comparisons, separate time waiting for a previous build from the time between the start of the plan job and the end of the draft job. Compare the combined build and verification steps and the two Apple submission times separately.

If GitHub returns incomplete release notes, the draft job retries the preview up to twice before uploading anything. If only the draft job failed, rerun that job while its verified installer artifact is available. Check the commit and all six assets before publishing.

## Prepare an Alpha draft

After 0.0.24 ships, open **Actions → Desktop installer draft → Run workflow**, select main and choose **alpha**. Pushes and default manual runs still prepare Stable. The first Alpha after 0.0.24 is `v0.0.25-alpha.1`. Another Alpha run refreshes that draft until it is published. The next number then advances. Stable has its own draft and notes. Rebuild Stable from the desired commit before release. Never rename an Alpha build to Stable.

Check that **Set as a pre-release** is selected, the tag matches the signed version and the usual checks below pass. A human maintainer publishes it as a public prerelease. Alpha builds use Mac signing and notarization. They omit Windows and Linux previews and remote diagnostics registration, which require numeric versions.

On two disposable installed Macs, leave one on Stable and select Alpha under **Settings → Software updates** on the other. Check that only the latter offers Alpha. Download it, switch back and confirm the offer clears. Rejoin Alpha, install and verify the setting survives restart. Check a second Alpha and then the matching Stable on both Macs. Returning to Stable never downgrades an installed Alpha. Both channels share the same data, so test migrations before offering them.

## Give the build access to the models

1. In **uulicom/uuli → Settings → Environments**, create an environment named `models`.
2. Under its **Deployment branches and tags**, choose **Selected branches and tags** and add `main`.
3. Add the environment secret `MODELS_READ_TOKEN` there. Use a fine-grained GitHub token owned by uulicom, with repository access limited to **uuli-models** and **Contents: Read-only**. If the organization requires approval, have an owner approve it.
4. Remove `MODELS_READ_TOKEN` from the `release` environment if it is there. The signing job does not use it.

The build job runs in `models`, so the signing secrets in `release` are out of its reach. Uuli’s default workflow token can write the draft in its own repository but cannot download these private model releases.

The build downloads only the files `packages/models/shipping.json` names and checks each against the size and SHA-256 pinned there. It checks the approved Pocket TTS voice separately (`docs/decisions/2026-12-12_a-release-fetches-only-the-models-it-names.md`). For a new models release, change the tag, sizes and hashes in that file in a pull request.

Both environments are limited to main. The build and signing jobs run automatically. Publication remains manual.

## Keep private build symbols

On a local Mac, `npm run bundle -w @uuli/desktop` prints the private folder under `apps/desktop/src-tauri/target/symbols-*`. Save it before cleaning the build. It contains the shell’s dSYM, the client and server source maps, and `symbols.json` with the app version, commit when available, native UUID and frame index. Maps can include full sources. Keep this folder out of release assets, issues and diagnostic reports.

For hosted builds, put a maintainer’s public age recipient (`age1…`) in the `models` environment variable `UULI_SYMBOLS_RECIPIENT`. Keep the private identity offline. The build job checks the staged JavaScript against Vite’s output and compares the dSYM’s UUID with the stripped shell’s UUID. It uploads only the encrypted symbols archive as a separate Actions artifact for up to 90 days. With the variable unset the workflow warns and the runner discards the symbols. Set the recipient before building a version that needs offline lookup.

Before publishing, download the `mac-symbols-*` artifact from the installer’s workflow run and build attempt. Save the encrypted file privately for as long as that build needs support. On a maintainer’s Mac with age installed, unpack the artifact ZIP and run the following from the repository root. Set `IDENTITY` to the local age identity path and `ARCHIVE` to the downloaded `symbols.tar.gz.age` path.

```sh
symbols=$(mktemp -d)
age -d -i "$IDENTITY" "$ARCHIVE" | tar -xzf - -C "$symbols"
dwarfdump --uuid "$symbols/uuli.dSYM"
```

For a JavaScript frame, use the event’s 12-character `build` ID and the frame’s `file`, `line` and `column` in order. For a local build without a commit ID, use `local`. The helper runs offline with Node 24. It reports the original file and one-based location. Framework glue and dependencies can have no mapping.

```sh
node apps/desktop/scripts/symbols.ts lookup "$symbols" "$build" "$file" "$line" "$column"
```

For `shell.panic`, use the archive for `data.sourceBuild`. The event is collected on the next launch. `data.occurredAtMs` is the time of the panic in Unix milliseconds. Each offset is relative to the executable’s load address. Use the same base for both arguments to atos, for example the following with a decimal offset from the report.

```sh
atos -arch arm64 -o "$symbols"/uuli.dSYM/Contents/Resources/DWARF/uuli* -l 0x100000000 "$(printf '0x%x' "$((0x100000000 + offset))")"
```

For a native crash, match the shell image UUID in the macOS crash report to the UUID above. Use that image’s load address and the frame address in hex. If the report gives an image offset, add it to the load address first.

```sh
atos -arch arm64 -o "$symbols"/uuli.dSYM/Contents/Resources/DWARF/uuli* -l "$load_address" "$frame_address"
```

## Model downloads

The release build uses FFmpeg to encode the fixed setup lines with the approved voice. It keeps all executable code in the app. The app uses the reviewed `packages/models/runtime.json` in both the DMG and updater. There is no live model selection feed.

For an app-only change, keep the same pins. For a model change, prepare only the changed data archives from the approved inputs, include the notices and licences, and exclude programs and voice identities. Use a new versioned path such as `search/v2.tar.gz`. Never overwrite an existing version. Set `Cache-Control: public, max-age=31536000, immutable`. Upload changed archives first, then the new versioned manifest to `models.uuli.com`. Keep previous files available. Change the manifest name in `packages/models/scripts/check-runtime.ts`, its test and the reviewed `runtime.json` together.

For voice controls, the source check fetches the pinned Decima Base Clean INT8 files and compares the prepared data with the reviewed runtime manifest. The separate `decima` pack contains the nine verified classifier files under `uuli/decima/`, including LICENSE and NOTICE. Never copy the surrounding development folder.

Run `node packages/models/scripts/check-runtime.ts sources packages/models/assets` after fetching the shipping inputs. Run `node packages/models/scripts/check-runtime.ts public` to check the public manifest, sizes and SHA-256 digests. Both checks must pass before a draft can be prepared. GitHub needs no R2 write credentials.

### Dictation downloads

The installer and updater include the Parakeet V2 pin in their model inventory. The app fetches the 661 MB of weights after search if the profile uses the default. The public check probes every pinned file before drafting. Verify the mirror before publishing. Settings downloads optional dictation models. Both try Hugging Face first. If a revision disappears or retries fail, they keep completed files and request the rest at `https://models.uuli.com/sha256/<digest>`. A bad digest, unexpected redirect or cancellation stops installation.

Run `node packages/models/scripts/dictation-inventory.ts` for the app’s pinned files, source revisions and licence texts. Mirror only files cleared for redistribution. Include the notices and licences, keep each digest path immutable and verify the public bytes before relying on them. These files are separate from the runtime pack manifest. Changing a model’s bytes still requires a reviewed app update.

## Sign as New Altitude

1. Sign in to Apple Developer under the **New Altitude organization team**. Its Account Holder can issue a **Developer ID Application** certificate. If the team already has a valid exportable identity and its private key, use that identity. Otherwise, on the signing Mac open **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**. Save the request to disk. In **Certificates, Identifiers & Profiles → Certificates → +**, select **Developer ID Application**, upload the request and download the certificate. Double-click it on the Mac that generated the request. [Apple’s certificate instructions](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) and [certificate signing request instructions](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/).
2. In **Keychain Access → login → My Certificates**, expand the identity to confirm the private key is present. Select the identity, choose **File → Export Items**, save it as **Personal Information Exchange (.p12)** and set an export password. Run `security find-identity -v -p codesigning` to see the complete identity name. [GitHub’s macOS signing guide](https://docs.github.com/en/actions/how-tos/deploy/deploy-to-third-party-platforms/sign-xcode-applications).
3. In **developer.apple.com/account → Membership details**, copy the organization’s Team ID. In **App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys**, generate a Developer-role key named **Uuli Release Notarization**. Copy its Key ID and the team’s Issuer ID and download its private key once. [Apple’s Team ID instructions](https://developer.apple.com/help/account/manage-your-team/locate-your-team-id/) and [team API key instructions](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/).
4. Set the following in the same GitHub **release** environment. Keep the certificate, private key and passwords out of the repository, issues and PRs.

| Kind     | Name                         | Value                                                                                   |
| -------- | ---------------------------- | --------------------------------------------------------------------------------------- |
| Variable | `APPLE_TEAM_ID`              | New Altitude’s ten-character Team ID. Verify the existing value.                        |
| Variable | `APPLE_SIGNING_IDENTITY`     | Full identity name from Keychain, including the Team ID in parentheses                  |
| Secret   | `APPLE_CERTIFICATE_BASE64`   | Base64 of the exported .p12, including its private key                                  |
| Secret   | `APPLE_CERTIFICATE_PASSWORD` | Password chosen when exporting the .p12                                                 |
| Secret   | `APPLE_API_KEY`              | Raw contents of the team key’s downloaded .p8 file, including its PEM header and footer |
| Secret   | `APPLE_API_KEY_ID`           | Key ID for Uuli Release Notarization                                                    |
| Secret   | `APPLE_API_ISSUER`           | Issuer ID shown on the Team Keys page                                                   |

On a Mac signed in to the GitHub CLI, send the certificate directly to the secret. To upload the raw API key, run `gh secret set APPLE_API_KEY --env release --repo uulicom/uuli < /path/to/AuthKey_KEYID.p8`. For each remaining secret, the corresponding `gh secret set NAME --env release --repo uulicom/uuli` command prompts for the value.

```sh
base64 -i "$HOME/Downloads/New-Altitude-Developer-ID.p12" |
  gh secret set APPLE_CERTIFICATE_BASE64 --env release --repo uulicom/uuli
```

Before anything is signed, `apps/desktop/scripts/check-bundle.ts` fails the run if the bundle holds a voice file the manifest does not list, a `.env` file, a key or certificate, or a database’s data.

With only the model token set, the workflow produces an ad-hoc test build and labels its draft accordingly. Gatekeeper can block that build on another Mac. Once the Apple credentials are present, the workflow imports the identity into a temporary runner keychain, signs and notarizes the app, signs and notarizes the final DMG, staples the tickets and checks Gatekeeper. An incomplete signing configuration or rejected submission fails the build. [Apple’s notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).

## Launch readiness

- [ ] Check the SHA-256 of each official Mac installer against `apps/core/src/lib/server/ai/provider-install.ts`. Review any changed script and its download sources before updating a pin in a pull request. On a clean Mac without npm, install Claude Code, Codex and Grok Build from the picker. Verify browser sign-in, cancellation, retry and detection after relaunch.

- [ ] Publish and verify the three onboarding pages before launch. Open each link from a clean install and confirm it opens in the default browser without changing the selected mode.
  - [Privacy Policy](https://uuli.com/privacy-policy)
  - [Terms of Service](https://uuli.com/terms-of-service)
  - [Zero data retention for AI](https://uuli.com/zero-data-retention-for-ai). For each supported provider, explain which accounts and features qualify, how to enable and verify the setting, what exceptions apply and when it is unavailable. Check the guide link in all three info popups.

## Human publication checklist

Open the draft in **Releases**. Check the commit, the signing status in the notes, and the version. Download all assets and run `shasum -a 256 -c SHA256SUMS-*.txt` beside them. Open the DMG on a clean Apple silicon Mac, drag Uuli into Applications and launch it there. Check that setup speaks immediately, a search download can resume after interruption, optional packs load on demand, and search works offline after restart. Check an upgrade with the same model pins reuses the cache. Add the release notes and click **Publish release** when the team is ready.
