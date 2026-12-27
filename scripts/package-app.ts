// Packages Codophon with @electron/packager and, with --zip, makes the release zip.
// Usage: node scripts/package-app.ts [--platform=darwin|win32] [--arch=arm64|x64] [--zip]
//
// Release zips keep the names and layout the updater (electron/updater.ts) expects:
// `Codophon-<platform>-<arch>-<version>.zip`, holding `Codophon.app` on macOS and the
// contents of the app folder (with `codophon.exe` at the root) on Windows.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { packager, type Options } from '@electron/packager';

const root = resolve(import.meta.dirname, '..');

// The renderer source in core/ is bundled into dist/ and left out of the package, except for
// these modules that the main process and CLI also load at runtime.
const sharedRuntimeModules = [
  'core/config/agents.ts',
  'core/config/defaults.ts',
  'core/config/codophon-config.schema.json',
  'core/lib/narrative-walkthrough-diff.ts',
];

/** Copies the runtime modules shared with the renderer into a packaged app's folder. */
export const copySharedRuntimeModules = async (buildPath: string) => {
  for (const path of sharedRuntimeModules) {
    await mkdir(dirname(join(buildPath, path)), { recursive: true });
    await copyFile(join(root, path), join(buildPath, path));
  }
};

const notarize =
  process.env.APPLE_ID && process.env.APPLE_PASSWORD && process.env.APPLE_TEAM_ID
    ? {
        appleId: process.env.APPLE_ID,
        appleIdPassword: process.env.APPLE_PASSWORD,
        teamId: process.env.APPLE_TEAM_ID,
      }
    : undefined;

const platforms = ['darwin', 'win32'] as const;
const archs = ['arm64', 'x64'] as const;
type Platform = (typeof platforms)[number];
type Arch = (typeof archs)[number];

const packagerOptions = (platform: Platform, arch: Arch): Options => ({
  afterCopy: [
    async ({ buildPath }) => {
      // Links to dev tools that would break signing and have no use in the app.
      await rm(join(buildPath, 'node_modules', '.bin'), { force: true, recursive: true });
      await copySharedRuntimeModules(buildPath);
    },
  ],
  appBundleId: 'com.github.raels0.codophon',
  appCopyright: 'Copyright (c) 2026 Nakazawa Tech and Codophon contributors',
  arch,
  asar: false,
  dir: root,
  download: { cacheRoot: process.env.ELECTRON_CACHE || join(root, '.cache/electron') },
  executableName: 'codophon',
  ...(existsSync(join(root, 'electron/icons/icon.icns'))
    ? { icon: join(root, 'electron/icons/icon') }
    : {}),
  ignore: [
    /^\/\.DS_Store$/,
    /^\/\.cache(?:$|\/)/,
    /^\/\.enum_manifest\.json$/,
    /^\/\.env(?:$|[.])/,
    /^\/\.git(?:$|\/)/,
    /^\/\.gitignore$/,
    /^\/\.github(?:$|\/)/,
    /^\/\.vite-hooks(?:$|\/)/,
    /^\/\.vscode(?:$|\/)/,
    /^\/README\.md$/,
    /^\/e2e(?:$|\/)/,
    /^\/test-results(?:$|\/)/,
    /^\/playwright/,
    /\/__tests__(?:$|\/)/,
    /^\/electron\/icons(?:$|\/)/,
    /^\/node_modules\/\.(?:vite|vitest-cache)(?:$|\/)/,
    /^\/(?:AGENTS|CONTRIBUTING)\.md$/,
    /^\/patches(?:$|\/)/,
    /^\/coverage(?:$|\/)/,
    /^\/docs(?:$|\/)/,
    /^\/scripts(?:$|\/)/,
    /^\/index\.html$/,
    /^\/out(?:$|\/)/,
    /^\/pnpm-workspace\.yaml$/,
    /^\/public(?:$|\/)/,
    /^\/core(?:$|\/)/,
    /^\/tsconfig/,
    /^\/vite\.config\./,
  ],
  name: 'Codophon',
  ...(notarize ? { osxNotarize: notarize } : {}),
  ...(process.env.CODOPHON_UNSIGNED_BUILD === '1'
    ? {}
    : {
        osxSign: {
          identity: process.env.APPLE_SIGNING_IDENTITY,
          optionsForFile: () => ({
            entitlements: join(root, 'electron/entitlements.plist'),
            hardenedRuntime: true,
          }),
        },
      }),
  out: join(root, 'out'),
  overwrite: true,
  platform,
  protocols: [{ name: 'Codophon', schemes: ['codophon'] }],
  quiet: true,
});

/** Zips a packaged app the way release assets have always been laid out. */
const zipApp = (appDirectory: string, platform: Platform, zipPath: string) => {
  if (platform === 'darwin') {
    // -y stores the framework symlinks inside the bundle as links rather than copies.
    execFileSync('/usr/bin/zip', ['-q', '-r', '-y', zipPath, 'Codophon.app'], {
      cwd: appDirectory,
    });
  } else {
    // Paths go through the environment: -Command splices extra arguments into its script text.
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:CODOPHON_ZIP_FROM, $env:CODOPHON_ZIP_TO)',
      ],
      { env: { ...process.env, CODOPHON_ZIP_FROM: appDirectory, CODOPHON_ZIP_TO: zipPath } },
    );
  }
};

const oneOf = <T extends string>(value: string, allowed: ReadonlyArray<T>, name: string): T => {
  if (!(allowed as ReadonlyArray<string>).includes(value)) {
    throw new Error(`--${name} must be one of ${allowed.join(', ')}, not ${value}.`);
  }
  return value as T;
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      arch: { default: process.arch, type: 'string' },
      platform: { default: process.platform, type: 'string' },
      zip: { default: false, type: 'boolean' },
    },
  });
  const platform = oneOf(values.platform, platforms, 'platform');
  const arch = oneOf(values.arch, archs, 'arch');
  const [appDirectory] = await packager(packagerOptions(platform, arch));
  process.stdout.write(`Packaged ${appDirectory}\n`);
  if (values.zip) {
    const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const zipPath = join(root, 'out', 'make', `Codophon-${platform}-${arch}-${version}.zip`);
    await mkdir(dirname(zipPath), { recursive: true });
    await rm(zipPath, { force: true });
    zipApp(appDirectory, platform, zipPath);
    process.stdout.write(`Zipped ${zipPath}\n`);
  }
}
