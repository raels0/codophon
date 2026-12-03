# Contributing to Codophon

## AI Assistance Notice

> [!IMPORTANT]
>
> If you use any kind of AI assistance to contribute to Codophon, disclose it in
> the pull request.

Include the extent of the assistance, such as research, documentation, tests, or
code generation. Disclose AI-generated pull request responses as well. Trivial
tab completion limited to a keyword or short phrase does not need disclosure.

Example:

> This PR was written primarily with Claude Code.

Or:

> I used ChatGPT to understand the review flow. I wrote and tested the change
> myself.

Contributors are expected to understand submitted code and be able to explain
its behavior and tradeoffs.

Thanks to
[Ghostty's contribution guidelines](https://github.com/ghostty-org/ghostty/blob/main/CONTRIBUTING.md)
for inspiring this policy.

## Requirements

Codophon uses Node.js 24.21.0 or later, pnpm 12, and
[Vite+](https://viteplus.dev/). Install Vite+ before working in the repository.

You will also need Git. The native application requires a platform supported by
Electron.

## Initial Setup

From the repository root:

```bash
vp install
vp run build
```

The build creates the renderer used by the desktop application.

## Native Application Development

Start the renderer from the repository root:

```bash
vp run dev
```

In another terminal, launch Electron against the development renderer:

```bash
vp run dev:app
```

Run the built application without the development server with:

```bash
vp run electron
```

Changes to `core/`, Electron code, or CLI behavior should include focused tests
under the corresponding `__tests__` directory.

## Validation

Before opening a pull request, run:

```bash
vp check --fix
vp exec tsc --noEmit
vp test
vp run build
```

`vp check` does not lint or type-check `electron/` or `bin/`, so `tsc` is what catches
undefined names and type errors in the main process. CI runs it too.

`vp run build` builds the desktop renderer. This fork has no hosted service.

Run a focused test while iterating:

```bash
vp test path/to/file.test.ts
```

For UI changes, test the affected desktop workflow and include
screenshots in the pull request when they help reviewers verify the result.
