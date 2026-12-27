# Distribution

Installing Codophon? Start with the [Windows install](../README.md#install-on-windows)
in the README. See [GitHub Copilot setup](../README.md#use-github-copilot-in-codophon)
if you want to use Ask or Walkthrough.
This page is for building and releasing the app.

## Native Apps

`scripts/package-app.ts` packages the app with `@electron/packager`:

- App bundle ID: `com.github.raels0.codophon`
- Product name: `Codophon`
- URL scheme: `codophon`

Build commands:

```sh
pnpm package:app        # out/Codophon-<platform>-<arch>/ for this machine
pnpm make               # also zips it into out/make/Codophon-<platform>-<arch>-<version>.zip
pnpm make --arch=x64    # another architecture of this platform
```

Release zips are made on the platform they're for: macOS (Apple silicon) and Windows (x64, arm64).
Their names and layout are what the in-app updater downloads, so keep them stable.

For a local unsigned smoke test, run `CODOPHON_UNSIGNED_BUILD=1 pnpm package:app`. Release builds require a signing identity.

For a signed and notarized macOS build, export the Apple environment variables before `pnpm make`:

```sh
export APPLE_ID='apple-id@example.com'
export APPLE_PASSWORD='app-specific-password-or-keychain-profile'
export APPLE_TEAM_ID='TEAMID12345'
export APPLE_SIGNING_IDENTITY='Developer ID Application: Your Organization (TEAMID12345)'
pnpm make
```

The signing certificate must already be present in the local keychain. If `APPLE_SIGNING_IDENTITY` is omitted, Electron's signing tooling may choose a matching Developer ID identity automatically, but setting it explicitly is less ambiguous.

## GitHub Actions

`.github/workflows/build-app.yml` builds the macOS (Apple silicon) and Windows (x64, arm64) zips on every push and pull request. CI builds are unsigned. Pushing a `vX.Y.Z` tag that matches `package.json` publishes them as a GitHub release.
