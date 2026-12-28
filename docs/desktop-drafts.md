# Test desktop installers from a GitHub draft

Open **Actions → Desktop installer draft** on `main`. The [workflow](../.github/workflows/mac-draft.yml) uses the Mac release plan for the commit and patch version. A maintainer can also choose **Run workflow** on main. Allow the entire run to finish before downloading from **Releases → Draft**. Only a human maintainer publishes. Do not publish a partially uploaded draft.

When the repository variable `UULI_DESKTOP_DRAFTS` is `true`, the draft requires the notarized Mac app, two signed Windows installers and four Linux packages. With the variable off, the next successful Mac draft refresh removes previous generated Windows and Linux assets to avoid mixing commits. The update feed keeps the Mac entry and only includes the six additional installers on a combined draft. GitHub Actions artifacts in a public repository can be downloaded by signed-in GitHub users. Keep private profiles and credentials out of all build inputs.

## Verify the desktop update feed

The main-only `release` environment uses the same updater key as the Mac. The Windows Authenticode signature remains in place. The updater checks a separate signature for each installer, including its filename and version. Linux packages still lack a distribution signature. Keep the system’s normal package policies in place.

Check the signatures in `latest.json` and all checksums before publication. A draft cannot trigger the public updater. For an upgrade test, use a previous updater-enabled build and a newer public release on a disposable profile. Older releases without this support need one manual installation first. Dev and the Windows sample stay out of this flow.

- Verify that the installed app opens immediately and an eligible release appears without downloading. Check that **Download** starts the same transfer shown in **Software updates**. Start a chat before choosing **Install** and verify that the restart waits until idle.
- On Windows, quit Dev first, then verify that NSIS reopens the installed app with the same profile.
- On Linux, cancel the system prompt once and check that Uuli reopens on the old version. Retry and approve. Verify the installed version with `dpkg-query -W uuli` or `rpm -q uuli`. Linux does not schedule an unattended install.

## Configure Windows signing

1. Create the GitHub environment `windows-signing`. Restrict deployments to the branch `main`, with no tag rules. Keep the separate `models` environment restricted to main.
2. Register a single-tenant Microsoft Entra app. Add a federated credential with issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange` and the exact subject returned by the following command, including any immutable IDs. Leave client secrets empty.

   ```sh
   gh api repos/uulicom/uuli/actions/oidc/customization/sub --jq '.sub_claim_prefix + ":environment:windows-signing"'
   ```

3. Assign **Artifact Signing Certificate Profile Signer** to that application at the individual certificate profile. Confirm the application ID and **This resource** on the profile's IAM page.
4. Set environment variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` and `WINDOWS_PUBLISHER`. The last value is the exact certificate subject common name. Use the endpoint for the signing account region.
5. Enable `UULI_DESKTOP_DRAFTS`. Only the Windows signing jobs can request an OIDC token. The signing runner uses [Microsoft SignTool and Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations) through Tauri. It leaves vendor binaries unchanged. Fresh runners verify the installer, install silently and check the installed app, uninstaller, timestamps, publisher and model payload. Pull requests exercise the draft logic without Azure access.

## Enable optional diagnostics

1. Configure the collector and verify retention, access controls and rate limits. In the main-only `models` environment, set secrets `UULI_TELEMETRY_MASTER_KEY` and `CI_PUBLISH_TOKEN`. The release workflow derives the shell credential before installing dependencies. Keep the master key out of the activation environment.
2. In the `telemetry-publish` environment, allow only release tags matching `v*` and set secret `CI_PUBLISH_TOKEN`. Keep telemetry credentials out of repository secrets and pull request jobs.
3. Set repository variables `UULI_MAC_TEAM_ID` to the signing team and `UULI_WINDOWS_PUBLISHER` to `New Altitude, Inc.`, matching both certificate organization and common name. Set `UULI_RELEASE_TELEMETRY=true` and build a new draft. Windows checks the trusted publisher so Azure can renew the certificate. Check Linux package hashes before installation.
4. Check the frame registration step for each native build. It stages relative file names only. The collector keys by platform and build. Arm64 uses the first 12 lowercase hex digits of the planned commit. Windows and Linux x64 use the first 12 hex digits of SHA-256 over the full lowercase commit followed by `:x64`. The Mac DMG and updater share one binary. Debian and RPM share one binary per architecture. Retrying the same build may restage identical maps. A different map at the same ID fails the draft.
5. A draft stays inactive unless an operator explicitly enables its staged IDs for a controlled test. Verify consent and opt-out in disposable profiles. After a maintainer publishes, check **Activate published diagnostics build**. The workflow reads the release assets, checks that the tagged commit belongs to main, and activates each matching identity. Rerun a failed activation after correcting the cause. Repeating activation cannot extend the lifetime or reverse a revocation.

## Keep private symbols

Set the public age recipient in the `models` environment as `UULI_SYMBOLS_RECIPIENT` before enabling diagnostics. Back up the private identity separately. Never put the identity in GitHub. Drafts with diagnostics enabled require encrypted symbols. No user reports are included.

Before publishing, save the five matching Actions artifacts in private storage. GitHub keeps them for up to 90 days. Match the full commit, platform, CPU and build attempt to the specific installer. Keep older archives if you support an earlier build from the same commit. The archives are separate from public assets and signing inputs.

- For `mac-symbols-*`, follow [Mac symbol recovery](mac-releases.md).
- For `linux-symbols-{x64,arm64}-*`, the Debian and RPM executables must be identical. Compare the ELF build ID in `readelf -n` with `symbols.json` and `uuli.debug`. Use `addr2line -Cfe uuli.debug` with the image-relative address from the matching crash report.
- For `windows-symbols-{x64,arm64}-*`, use the matching `uuli.pdb` in WinDbg. The installer test checks the signed app against the PDB GUID and age. Only that identifier, already in the executable, is also saved as `codeview.txt` outside the ciphertext.

All five archives use the [same decryption and JavaScript lookup steps](mac-releases.md). Use the build ID from the decrypted manifest. Native symbols help with reports that contain addresses. They do not add stacks to telemetry.

## Check a draft

Download the matching `SHA256SUMS-desktop-*.txt` with the installers and compare each SHA-256. The last two numbers identify the run and attempt. Follow the [Windows](windows-preview.md) and [Linux](linux-preview.md) checklists with disposable profiles. For Parallels on Apple Silicon, choose Arm64 Windows, arm64 Debian for Ubuntu and aarch64 RPM for Fedora. Linux packages are unsigned. Keep system security checks enabled.

On Windows, check the setup file's Digital Signatures tab and confirm the expected publisher before running it. After installation, check the app opens from Start, the displayed version matches the draft, a restart keeps data and uninstall works. Check Linux launches from Applications, loads an offline profile and exits cleanly. Repeat on Intel or AMD hardware with the x64, amd64 and x86_64 files.
