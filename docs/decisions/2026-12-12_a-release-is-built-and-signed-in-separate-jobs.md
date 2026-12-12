# A release is built and signed in separate jobs

Decision (2026-12-12, @joshxpierce): the Mac release workflow builds in one job and signs in another, and the job that holds the signing secrets runs nothing the build made.

1. **The build job holds one secret.** It runs npm's and Cargo's build code, builds Postgres, stages the server and compiles the shell. Its GitHub environment, `models`, holds only the read-only token for the models.
2. **The signing job holds the Developer ID and the notarization key**, in the `release` environment. It compiles nothing and runs no npm install script. It signs, bundles, notarizes and packages as `2026-12-10_uuli-is-signed-and-notarized-for-release.md` says.
3. **Three things cross, and nothing else.** The staged server, Node and the compiled shell, in one tar. The signing job takes it only with the SHA-256 the build job reported, refuses a tar that holds any other path, and unpacks it into an empty folder. Its scripts and entitlements come from the commit.
4. **The app's own code runs in a third job, with no secrets.** The signing ruling's last check, the bundled Node running JavaScript and WebAssembly and loading every native module, runs there, on the app inside the finished disk image. The draft is written only after it passes.

Why: a job's secrets can be read by any code that runs in that job. The build runs thousands of other people's packages. One bad package there could take the Developer ID and sign anything as New Altitude. Now the most it can take is a token that reads the models.

What it costs: the `release` environment's reviewer now approves the signing, after the build, so a build starts on every merge without waiting. A reviewer on `models` too brings the wait back before the build, for two approvals a run.

Code: `.github/workflows/mac-draft.yml`, `apps/desktop/scripts/handoff.ts`, `apps/desktop/scripts/sign.ts` (`--compile`, `--bundle`, `--verify --expect`); setup in `docs/mac-releases.md`.
