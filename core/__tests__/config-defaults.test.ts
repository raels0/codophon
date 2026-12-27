import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import {
  createDefaultConfig as createElectronDefaultConfig,
  readConfig,
  watchConfig,
  writeConfig,
} from '../../electron/config.ts';
import packageJson from '../../package.json' with { type: 'json' };
import { copySharedRuntimeModules } from '../../scripts/package-app.ts';
import { createDefaultConfig } from '../config/defaults.ts';
import { createTemporaryDirectorySync, createTemporaryEnvironment } from './helpers/resources.ts';

const readElectronConfig = (raw: unknown) => {
  using home = createTemporaryDirectorySync('codophon-config-home.');
  using _environment = createTemporaryEnvironment({ HOME: home.path, USERPROFILE: home.path });
  const configDirectory = join(home.path, '.codophon');
  mkdirSync(configDirectory);
  writeFileSync(join(configDirectory, 'codophon.jsonc'), `${JSON.stringify(raw)}\n`);
  return readConfig();
};

const readElectronConfigText = (text: string) => {
  using home = createTemporaryDirectorySync('codophon-config-home.');
  using _environment = createTemporaryEnvironment({ HOME: home.path, USERPROFILE: home.path });
  const configDirectory = join(home.path, '.codophon');
  mkdirSync(configDirectory);
  writeFileSync(join(configDirectory, 'codophon.jsonc'), text);
  return readConfig();
};

test('each config has independent defaults', () => {
  const config = createDefaultConfig();
  config.settings.agents.anthropic.model = 'custom';
  expect(createElectronDefaultConfig().settings.agents.anthropic.model).toBe('claude-opus-5-5');
});

test('prompt overrides persist independently of legacy guidance and can be reset', () => {
  using home = createTemporaryDirectorySync('codophon-agent-prompts.');
  using _environment = createTemporaryEnvironment({ HOME: home.path, USERPROFILE: home.path });
  const config = createDefaultConfig();
  config.settings.agentPrompts = {
    ask: '  Answer briefly.  ',
    walkthroughSummary: 'Name the risk.',
  };
  config.settings.agentPrompts.walkthrough = 'Use Japanese.';
  writeConfig(config);
  const saved = readConfig();
  expect(saved.settings.agentPrompts).toEqual({
    ask: 'Answer briefly.',
    walkthrough: 'Use Japanese.',
    walkthroughSummary: 'Name the risk.',
  });
  delete saved.settings.agentPrompts.ask;
  writeConfig(saved);
  expect(readConfig().settings).toMatchObject({
    agentPrompts: { walkthrough: 'Use Japanese.', walkthroughSummary: 'Name the risk.' },
  });
  expect(readConfig().settings.agentPrompts.ask).toBeUndefined();
  expect(
    readElectronConfig({
      settings: { agentPrompts: { ask: ' ', unknown: 'ignored', walkthroughTitles: 9 } },
    }).settings.agentPrompts,
  ).toEqual({});
});

test('command palette bindings accept aliases and retain custom single shortcuts', () => {
  const aliases = ['Mod+Shift+p', 'Mod+k'];
  expect(readElectronConfig({ keymap: { commandBar: aliases } }).keymap.commandBar).toEqual(
    aliases,
  );
  expect(readElectronConfig({ keymap: { commandBar: 'Alt+c' } }).keymap.commandBar).toBe('Alt+c');
  expect(readElectronConfig({ keymap: { commandBar: ['Mod+p', 42] } }).keymap.commandBar).toEqual(
    createDefaultConfig().keymap.commandBar,
  );
});

test('electron config normalizes code font settings', () => {
  expect(readElectronConfig({}).settings.codeFontFamily).toBe('');
  expect(readElectronConfig({}).settings.codeFontSize).toBe(13);

  expect(
    readElectronConfig({
      settings: {
        codeFontFamily: '  JetBrains Mono  ',
        codeFontSize: 14.6,
      },
    }).settings,
  ).toMatchObject({
    codeFontFamily: 'JetBrains Mono',
    codeFontSize: 15,
  });

  expect(
    readElectronConfig({ settings: { codeFontFamily: 42, codeFontSize: 'large' } }).settings,
  ).toMatchObject({
    codeFontFamily: '',
    codeFontSize: 13,
  });
  expect(readElectronConfig({ settings: { codeFontSize: 8 } }).settings.codeFontSize).toBe(10);
  expect(readElectronConfig({ settings: { codeFontSize: 99 } }).settings.codeFontSize).toBe(32);
});

test('old and invalid review themes use the neutral preset', () => {
  expect(readElectronConfig({}).settings.reviewTheme).toBe('neutral');
  for (const reviewTheme of ['classic', null, 42]) {
    expect(readElectronConfig({ settings: { reviewTheme } }).settings.reviewTheme).toBe('neutral');
  }
});

test.each(['neutral', 'blue-amber'] as const)(
  'review theme %s survives save and reload',
  (reviewTheme) => {
    using home = createTemporaryDirectorySync('codophon-review-theme.');
    using _environment = createTemporaryEnvironment({ HOME: home.path, USERPROFILE: home.path });
    const config = createDefaultConfig();
    config.settings.reviewTheme = reviewTheme;
    config.settings.theme = 'dark';
    writeConfig(config);
    expect(readConfig().settings).toMatchObject({ reviewTheme, theme: 'dark' });
  },
);

test('electron config normalizes sidebar position', () => {
  expect(readElectronConfig({}).settings.sidebarPosition).toBe('left');
  expect(
    readElectronConfig({ settings: { sidebarPosition: 'right' } }).settings.sidebarPosition,
  ).toBe('right');
  expect(
    readElectronConfig({ settings: { sidebarPosition: 'bottom' } }).settings.sidebarPosition,
  ).toBe('left');
});

const migrate = (agentBackend: string, agents: object) =>
  readElectronConfig({ settings: { agentBackend, agents } }).settings;

test('configs from the agent CLIs move to the provider and model they used', () => {
  expect(migrate('claude', { claude: { model: 'claude-haiku-5-5' } })).toMatchObject({
    agentBackend: 'anthropic',
    agents: { anthropic: { model: 'claude-haiku-5-5' } },
  });
  expect(migrate('claude', { claude: { model: 'haiku' } }).agents.anthropic.model).toBe(
    'claude-haiku-5-5',
  );
  expect(migrate('opencode', { opencode: { model: ' github-copilot/org/gpt-6 ' } })).toMatchObject({
    agentBackend: 'copilot',
    agents: { copilot: { model: 'org/gpt-6' } },
  });
  // The Copilot model is kept even while another agent was in use.
  expect(migrate('codex', { opencode: { model: 'github-copilot/gpt-6' } })).toMatchObject({
    agentBackend: 'anthropic',
    agents: { copilot: { model: 'gpt-6' } },
  });
  expect(migrate('opencode', { opencode: { model: 'anthropic/claude-sonnet-5-5' } })).toMatchObject(
    {
      agentBackend: 'anthropic',
      agents: { anthropic: { model: 'claude-sonnet-5-5' } },
    },
  );
  expect(migrate('constructor', {}).agentBackend).toBe('anthropic');
});

test('a chosen model survives save and reload', async () => {
  using home = createTemporaryDirectorySync('codophon-model-config.');
  using _environment = createTemporaryEnvironment({ HOME: home.path, USERPROFILE: home.path });
  mkdirSync(join(home.path, '.codophon'));
  const config = readConfig();
  let reloaded: ReturnType<typeof createDefaultConfig> | undefined;
  const stop = watchConfig((next) => {
    reloaded = next;
  });
  try {
    // macOS FSEvents subscribes asynchronously and has no ready signal, so a write made the
    // instant the watcher starts can be missed. Real config edits never race startup like this.
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    config.settings.agents.anthropic.model = 'claude-sonnet-5-5';
    writeConfig(config);
    expect(readConfig().settings.agents.anthropic.model).toBe('claude-sonnet-5-5');
    await vi.waitFor(
      () => expect(reloaded?.settings.agents.anthropic.model).toBe('claude-sonnet-5-5'),
      { timeout: 5000 },
    );
  } finally {
    stop();
  }
});

test('electron config keeps custom walkthrough prompt text only when it is a string', () => {
  expect(
    readElectronConfig({
      settings: {
        walkthroughPrompt: 'Respond in German with product-review terminology.',
      },
    }).settings.agentPrompts.walkthrough,
  ).toBe('Respond in German with product-review terminology.');

  expect(
    readElectronConfig({
      settings: {
        walkthroughPrompt: ['Respond in German'],
      },
    }).settings.agentPrompts.walkthrough,
  ).toBeUndefined();
});

test('electron config strips trailing commas without changing strings', () => {
  const config = readElectronConfigText(`{
    // JSONC comments and trailing commas remain supported.
    "settings": {
      "walkthroughPrompt": "Preserve comma,} and comma,] with an escaped quote: \\"",
      "wordWrap": false,
    },
    "keymap": {
      "nextHunk": ["j", "n",],
    },
  }`);

  expect(config.settings.agentPrompts.walkthrough).toBe(
    'Preserve comma,} and comma,] with an escaped quote: "',
  );
  expect(config.settings.wordWrap).toBe(false);
  expect(config.keymap.nextHunk).toEqual(['j', 'n']);
});

test('electron defaults load from packaged app shape', async () => {
  using directory = createTemporaryDirectorySync('codophon-package-shape.');
  const packageRoot = directory.path;
  cpSync('electron', join(packageRoot, 'electron'), {
    filter: (path) => !path.includes('__tests__') && !path.includes('icons'),
    recursive: true,
  });
  writeFileSync(join(packageRoot, 'package.json'), '{"type":"module"}');
  await copySharedRuntimeModules(packageRoot);

  const packaged = (await import(
    join(packageRoot, 'electron/config.ts')
  )) as typeof import('../../electron/config.ts');
  expect(packaged.createDefaultConfig()).toEqual(createDefaultConfig());
});

test('npm package includes runtime config and bundled skills', () => {
  expect(packageJson.files).toContain('core');
  expect(packageJson.files).toContain('skills');
});
