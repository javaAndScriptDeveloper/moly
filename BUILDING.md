# Building Moly

## What you need

- A Mac to build either version. The macOS app requires Apple silicon and an administrator account.
- Node.js 22 (22.18 or newer) or 24, and Git. Run `xcode-select --install` to install the command
  line tools, including Git.
- The agents you want to run, on your `PATH`: Claude Code (`npm install -g @anthropic-ai/claude-code`)
  and Codex (`npm install -g @openai/codex`).
- A Claude or ChatGPT account. Sign in under **Accounts** in Moly's settings. If you use several
  accounts with one provider, check that provider's terms.
- Optional: the GitHub CLI `gh`, to see pull requests.

## Build and install

```sh
git clone https://github.com/molylab/moly.git
cd moly
npm ci
npm run app:install
```

`npm run app:install` builds the app and installs it as `/Applications/Moly.app`, replacing a
copy that is already there. The build is signed ad hoc and, made on your Mac, is not quarantined, so
macOS opens it without a warning.

To build the Windows installer, run `npm run package:win` on your Mac after `npm ci` instead of
`npm run app:install`. This creates `dist/Moly-Setup-<version>-x64.exe`, `dist/SHA256SUMS`
and `dist/build.json`.

## Development

- Run in development: `npm run dev`. It keeps its own profile (`Moly Dev`) and agent wiring,
  apart from the installed app's; `MOLY_USER_DATA` and `MOLY_HOME` choose others. `MOLY_APP_DATA`
  stands in for the system's app-data folder, so a copy of a data folder can be tried without touching
  the real one.
- Run tests: `npm test`. End-to-end tests: `npm run e2e`.
- Type-check: `npm run typecheck`. Lint: `npm run lint`.
- `npm ci` turns on a pre-commit hook that runs [gitleaks](https://github.com/gitleaks/gitleaks);
  install it (`brew install gitleaks`) before you commit.

`AGENTS.md` holds the rules every change follows, for people and coding agents alike.
`CONTRIBUTING.md` says how to send one.

## Signed releases

`npm run package:release` writes a `.dmg` to `dist/release`, signed with a Developer ID
certificate, notarized by Apple and stapled. It needs a **Developer ID Application** certificate in
the login keychain (`CSC_NAME` picks one of several), a notarytool keychain profile named in
`MOLY_NOTARY_PROFILE`, and a real `node_modules` from `npm ci`; it stops before building when any of
them is missing. Where no keychain profile can be stored, set `MOLY_NOTARY_KEY` (the path of an App
Store Connect API key's `.p8` file), `MOLY_NOTARY_KEY_ID` and `MOLY_NOTARY_ISSUER` instead.

`npm run package:win:release` writes the Windows installer signed through SSL.com eSigner: the app,
its uninstaller and the installer, one signature each. It needs Java 11 or newer, SSL.com's
CodeSignTool unpacked into the folder named in `CODE_SIGN_TOOL_PATH`, and the eSigner sign-in in
`ES_USERNAME`, `ES_PASSWORD`, `ES_CREDENTIAL_ID` and `ES_TOTP_SECRET`.

Both commands mark the build as a release, which updates from Moly's releases and never from the
project's source. They run on a Mac.

A release build looks for a newer release at launch and every hour. To try one without publishing,
start it with `MOLY_UPDATE_FEED=http://127.0.0.1:<port>/`, a local server holding `latest-mac.yml` or
`latest.yml` and the files it names; an address outside this computer is refused, there and in the
version file. The release is offered only when it is signed like the running copy: macOS checks that
itself, and on Windows Moly compares the signers of `Moly.exe` and the installer. It installs on
Restart now or on a quit; an attempt that did not finish is told at the next start and waits for
Try again.

`node scripts/mac-sign-bundle.mjs <Moly.app> <folder>` signs an app built elsewhere the same
way, without npm: it signs the app with Developer ID, checks its entitlements and designated
requirement, packs it into a `.dmg` (without the window layout `package:release` gives it) and
signs, notarizes and staples that. It then staples the app too and packs it into
`Moly-<version>-arm64-mac.zip`, the file an installed copy on a Mac updates from.

The Release workflow (`.github/workflows/release.yml`) runs on GitHub for a `v*` tag that matches
`package.json`'s version and opens a draft release with the `.dmg`, the `.zip`, the installer, the
version files and `SHA256SUMS`, which covers all of them. It stops at once when `CHANGELOG.md` has
no changes under `## <version> · <YYYY-MM-DD>`, and before signing when `build.json` does not mark
the build as a release. Its secrets live in the `release` environment, whose reviewer approves each
run and each re-run of failed jobs. The Mac app is built without secrets and signed by
`mac-sign-bundle` in a separate job that runs no npm install and no build. The Windows installer is
still signed while it is made, since its uninstaller is signed and packed inside it in the same
step; it is then installed on a Windows runner to check that the installer, the app and its
uninstaller are signed by the certificate whose SHA-256 fingerprint is in the repository variable
`WINDOWS_SIGNER_SHA256`. Take that fingerprint from the certificate file downloaded from the
SSL.com account (`openssl x509 -in <file> -noout -fingerprint -sha256`, with `-inform DER` for a
binary `.cer`), never from a signed file, and update it when the certificate is renewed.

The version files tell installed copies what to update to: `latest-mac.yml` names the `.zip` and
`latest.yml` the Windows installer, each with its size, its SHA-512 in base64 and the text of
`CHANGELOG.md`. `node scripts/release-files.mjs <folder>` writes them and `SHA256SUMS` beside the
signed files, in a job without secrets that runs after signing, notarizing and stapling, and fails
when a size or hash is not the signed file's. Replacing a file on the release by hand breaks
updates.

Build artifacts are kept for a week, so a run approved later than that is re-run in full. A re-run
fills the draft an earlier attempt opened and stops without changes when the tag already has a
published release. A tag `v<version>-dry.<n>` for that version, such as `v0.1.1-dry.1`, runs the
same builds, signing and checks, approvals included, makes the same files and opens no release; its
artifacts stay in the run for a week.

When the installed copy is such a release, `npm run app:install` signs the new build the same way,
so macOS keeps the folder access it granted; without that certificate it stops and leaves the
installed copy as it was.

Self-update packages the same way, against the running app. When that Mac cannot sign like it,
no update is prepared and the board shows why. During an update macOS may ask to let `codesign`
use the certificate's private key; choose Always Allow, or the packaging waits until it is stopped
and the board says what to allow.
