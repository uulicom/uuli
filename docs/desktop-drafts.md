# Test desktop installers from a GitHub draft

Open **Actions → Desktop installer draft** on `main`. The [workflow](../.github/workflows/mac-draft.yml) uses the Mac release plan for the commit and patch version. A maintainer can also choose **Run workflow** on main. Allow the entire run to finish before downloading from **Releases → Draft**. Only a human maintainer publishes. Do not publish a partially uploaded draft.

When the repository variable `UULI_DESKTOP_DRAFTS` is `true`, the draft requires the notarized Mac app, two signed Windows installers and four Linux packages. With the variable off, the next successful Mac draft refresh removes previous generated Windows and Linux assets to avoid mixing commits. The Mac update feed is unchanged. GitHub Actions artifacts in a public repository can be downloaded by signed-in GitHub users. Keep private profiles and credentials out of all build inputs.

## Configure Windows signing

1. Create the GitHub environment `windows-signing`. Restrict deployments to the branch `main`, with no tag rules. Keep the separate `models` environment restricted to main.
2. Register a single-tenant Microsoft Entra app. Add a federated credential with issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange` and the exact subject returned by the following command, including any immutable IDs. Leave client secrets empty.

   ```sh
   gh api repos/uulicom/uuli/actions/oidc/customization/sub --jq '.sub_claim_prefix + ":environment:windows-signing"'
   ```

3. Assign **Artifact Signing Certificate Profile Signer** to that application at the individual certificate profile. Confirm the application ID and **This resource** on the profile's IAM page.
4. Set environment variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` and `WINDOWS_PUBLISHER`. The last value is the exact certificate subject common name. Use the endpoint for the signing account region.
5. Enable `UULI_DESKTOP_DRAFTS`. Only the Windows signing jobs can request an OIDC token. The signing runner uses [Microsoft SignTool and Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations) through Tauri. It leaves vendor binaries unchanged. Fresh runners verify the installer, install silently and check the installed app, uninstaller, timestamps, publisher and model payload. Pull requests exercise the draft logic without Azure access.

## Check a draft

Download the matching `SHA256SUMS-desktop-*.txt` with the installers and compare each SHA-256. The last two numbers identify the run and attempt. Follow the [Windows](windows-preview.md) and [Linux](linux-preview.md) checklists with disposable profiles. For Parallels on Apple Silicon, choose Arm64 Windows, arm64 Debian for Ubuntu and aarch64 RPM for Fedora. Linux packages are unsigned. Keep system security checks enabled.

On Windows, check the setup file's Digital Signatures tab and confirm the expected publisher before running it. After installation, check the app opens from Start, the displayed version matches the draft, a restart keeps data and uninstall works. Check Linux launches from Applications, loads an offline profile and exits cleanly. Repeat on Intel or AMD hardware with the x64, amd64 and x86_64 files.
