# Codophon

Codophon is a desktop code review app for Git, GitHub, and Azure DevOps. It started from [Codiff](https://github.com/nkzw-tech/codiff) by Nakazawa Tech (MIT), with Azure DevOps support from the raels0 fork.
Start with **Walkthrough** to understand what the PR is trying to do and where the design
decisions are. Then jump to the code in **Tree**, or use **Ask** on a line when something
doesn't add up. You can also review local Git changes without setting up an AI agent.

## Install on Windows

1. Build from [source](#development), or use a Windows ZIP when one is available on [Codophon Releases](https://github.com/raels0/codophon/releases). Pick `win32-arm64` for a Windows on Arm machine or `win32-x64` for Intel/AMD. If you're not sure, check **Settings > System > About > System type** in Windows.
2. Extract the **whole ZIP** to a folder you own and run `codophon.exe` from that folder. Don't move the executable out on its own. You don't need the terminal helper on Windows.
3. To review an Azure DevOps PR, follow the [Azure DevOps setup](#open-an-azure-devops-pr). If you're just looking at a local diff, open a Git checkout and you're done.

## Install on macOS

1. Download the `darwin-arm64` ZIP from [Codophon Releases](https://github.com/raels0/codophon/releases) (Apple silicon Macs) and unzip it.
2. Move `Codophon.app` into **Applications** before opening it. Opened straight from Downloads, macOS runs a read-only copy that can't update itself.
3. The app isn't signed yet, so macOS blocks the first launch. Open it once, then choose **Open Anyway** in **System Settings > Privacy & Security**. Or run `xattr -dr com.apple.quarantine /Applications/Codophon.app`.

## Updates

Codophon checks [Releases](https://github.com/raels0/codophon/releases) once a day. When a newer version
is out, it downloads in the background and is verified against the release's checksum. The sidebar then
shows **Restart to update**. If you don't restart, the update installs when you quit. Use **Check for
Updates** in the command palette (or the Codophon/File menu) to check right away.

Codophon replaces itself in the folder it runs from, so that folder needs to be writable. If it isn't
(for example, a managed install), the update notice links to the release page instead. Set
`settings.checkForUpdates` to `false` to turn checks off.

## Open an Azure DevOps PR

Install Git for Windows and Azure CLI if you don't already have them. In PowerShell:

```powershell
winget install --id Git.Git --exact
winget install --id Microsoft.AzureCLI --exact
```

Open a new PowerShell window and run `az login --allow-no-subscriptions`. In the browser, pick
an account with access to the Azure DevOps organization. You need
access to the PR and Git access to the repo, not an Azure subscription. If the wrong tenant
is selected, use `az login --tenant <tenant-id> --allow-no-subscriptions`.

Open the PR from **+ > Open PR** and paste the full PR URL. Both `dev.azure.com` and
`*.visualstudio.com` links work. You don't need to check out the PR branch.

If you already have the repo cloned, open that checkout with **File > Open Folder** first and the PR
loads from it. If you don't, Codophon downloads the repo for you; see
[PRs from repositories you haven't cloned](#prs-from-repositories-you-havent-cloned).

## PRs from repositories you haven't cloned

You don't need a local clone to review a PR. Paste a GitHub or Azure DevOps PR URL with **+ > Open
PR**, or pass it to `codophon`, and if the PR belongs to a repository Codophon can't find locally,
it opens in its own window and downloads the repository first. The window shows what Git is doing
and how far along it is, because a large repository can take a few minutes the first time.

Codophon keeps a lightweight copy: the full history, but file contents only as you read them, and
only top-level files checked out. The PR's changed files are fetched in one request, so the diff
opens with full context. Later PRs from the same repository reuse the copy and open in seconds.

The copies live in the `repositories` folder inside Codophon's data folder (on Windows,
`%APPDATA%\codophon\repositories`). Delete any folder there to reclaim space, and Codophon
downloads it again next time. Downloads use your existing Git sign-in, the same one `git clone`
uses for that host. If one fails, Codophon says which host to sign in to.

Text search in **Ask** works differently on these copies, since searching file contents would mean
downloading the whole repository. Ask can still find any file by name, and it searches text inside a
folder it names or inside files whose names match.

## Choose a model

You don't need a model to view diffs or post review comments. **Ask** and **Walkthrough** send
review context to the provider you choose under **File > Agent** (**Codophon > Agent** on macOS).
For private repositories, check that you're allowed to send the code to that provider and model.

### GitHub Copilot

Install [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/install-copilot-cli)
and sign in once:

```powershell
winget install --id GitHub.Copilot --exact
```

In a new terminal, run `copilot`, then `/login`, following the
[official sign-in instructions](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli).
Then choose **File > Agent > GitHub Copilot**, and pick a model under **Choose Model…**; the list
comes from your Copilot account. Codophon uses the CLI only to reach Copilot's models: it starts
the CLI with every tool turned off, even if `COPILOT_ALLOW_ALL` is set, and refuses any tool it
still asks to use.

### Claude (Anthropic)

Open **Choose Model…** with **File > Agent > Claude** selected, then either:

- **Sign in with Anthropic CLI**, which runs `ant auth login` and opens your browser. Install the
  [Anthropic CLI](https://platform.claude.com/docs/en/manage-claude/authentication#sign-in-with-the-cli)
  first; on Windows it runs inside WSL, so paste an API key instead.
- Paste an **API key** from the [Claude Console](https://platform.claude.com/). Codophon stores it
  encrypted with your system keychain. `ANTHROPIC_API_KEY` works too.

Usage is billed to your Anthropic API organization. Anthropic doesn't allow other apps to sign in
with a Claude Pro or Max subscription, so Codophon can't use one.

## Command Line

```bash
codophon
```

Run it from any Git repository, or pass a path:

```bash
codophon /path/to/repository
```

Review a specific commit:

```bash
codophon a1b2c3d
```

Review the current branch against a target branch:

```bash
codophon main
```

Review a GitHub or Azure DevOps pull request using the current repository remote:

```bash
codophon pr 75
codophon pr owner:my-feature-branch
codophon ado 75
```

Branch lookup uses `gh` and selects an open GitHub pull request. Include `owner:` for pull
requests from forks. `codophon pr 75` also works against an Azure DevOps remote. `codophon ado 75`
forces Azure DevOps when a repository has more than one review host.

Full GitHub and Azure DevOps review URLs work too.
For Azure DevOps, see [Open an Azure DevOps PR](#open-an-azure-devops-pr). Codophon uses
the PR's source and target commits and their merge base, not your current branch or uncommitted
changes. Azure SSH remotes also work.

Start with an LLM-generated narrative walkthrough. When generating a walkthrough without an
explicit target, Codophon uses local changes when present and falls back to `HEAD` when the working
tree is clean:

```bash
codophon -w
codophon -w a1b2c3d
```

Show all available options:

```bash
codophon --help
```

Codophon prints its own shell completions for bash, fish and zsh. They complete every flag, the
values those flags accept, and Git refs for the ref argument:

```bash
# bash, in ~/.bashrc
source <(codophon --completions bash)

# fish, in ~/.config/fish/completions/codophon.fish
codophon --completions fish | source

# zsh, on the fpath
codophon --completions zsh > ~/.zsh/completions/_codophon
```

Launching Codophon in multiple repositories opens a separate native window for each repository.

## Command Palette

Click **Commands** in the top toolbar, or open the palette with
<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> on macOS, or
<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> on other platforms.
<kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>K</kbd> also works. Type to filter commands, use
<kbd>Up</kbd>/<kbd>Down</kbd> to move through results, press <kbd>Enter</kbd> to run the selected
command, and press <kbd>Esc</kbd> to close it.

The command palette includes actions for common review workflows:

- Increase, Decrease, and Reset Code Font Size
- Review Theme: Neutral Review or Blue/Amber
- Open PR, Branch, Commit, or Folder
- Focus File Filter
- Find in Diffs
- Show File Tree, Show History, and Show Walkthrough
- Copy Review Comments
- Copy Review Comments and Close
- Toggle Viewed for the currently selected file
- Toggle Diff Layout, with the target layout action shown as the hint
- Open the currently selected file in your editor
- Toggle Sidebar
- Refresh Changes, including remote PR state

Use **Edit selected file** in the palette, the pencil in the file header, or `Mod+E` for quick local edits. `Mod+S` saves the file and refreshes its diff.

## Review Themes

Both review presets keep code and line-number backgrounds neutral, including entirely new or
deleted files. Gutter bars and file status show additions and deletions. Small in-place edits
receive precise word highlights with a faint tint, thin rounded outline, and underline,
without replacing syntax colors or highlighting unchanged punctuation between edited words.
Syntax colors are contrast-tuned for both presets in light and dark appearance.

Open **Commands**, search for **review theme**, and choose **Neutral Review** (the default,
green/red markers) or **Blue/Amber**. The selection is saved as `settings.reviewTheme`
(`"neutral"` or `"blue-amber"`) and applies immediately without reloading the PR.
Light/dark appearance remains controlled separately by `settings.theme`.

## Ask About a Review

**Ask** uses your selection as a starting point, not a boundary. It receives the
changed-file list and changes across the review. For pull requests, it can read
related files from the exact before/after commits without using your checkout. It
can also search every file name and line of text at those commits, ignoring case, to
find code the PR doesn't touch, like a service you ask whether the change is
consistent with. That search covers this repository only, so a service that lives
in another repository or package won't be found. Large reviews are read in smaller
pieces, with additional file and text lookups when needed.

Each answer includes an expandable context summary with the saved version and any
missing or shortened material. If the review or question changes while an answer
is being prepared, ask again rather than relying on an outdated answer.

The default Ask prompt asks for a direct answer with file and line references, not a rewritten
review comment. To change that guidance, open **Agent Settings > Prompts > Ask response**.

Use **Ask a follow-up** below an answer to continue the conversation. Earlier
questions and answers stay visible and are included with the next question.
Click **Send**, or press <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Enter</kbd> or your
usual **Ask** shortcut (by default <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>Enter</kbd>); plain
<kbd>Enter</kbd> adds a new line. Failed follow-ups keep the conversation and your
draft so you can retry. **Ask** on the original note starts a fresh conversation.
After the reviewed code or original question changes, start fresh rather than
mixing answers from different versions. Conversations that exceed the input
limit report an explicit error instead of silently dropping earlier exchanges.

You can send questions in different Ask threads without waiting for earlier
answers. Each reply or failure gets a small in-app notification with the file
and question. Click it to jump to the line in the diff, or to the file for a
file-level question.

On a pull request, Codophon saves Ask conversations and follow-up drafts locally
as they change. Reopening the same PR restores threads for the same diff version.
An interrupted request is ready to retry, not sent again automatically. Use
**Ask History** in the command palette to read saved conversations after a
comment is posted or the diff changes. Switching the same review window to
another PR clears the previous PR's cache; closing the app or refreshing the
same PR does not. Windows in the same profile share this cache. If Codophon exits
during a post, check the PR before posting again; the note remains in **Ask
History**, not in the queue of comments to post.

On a pull request, use **Copy Re-review Brief** in the command palette to preview
and copy an **Areas to investigate** checklist. It groups Ask questions and
follow-ups by code location and merges identical notes. For Azure DevOps it also
reads the signed-in user's posted inline comments, general comments, and replies,
including closed threads. Ask questions are saved locally for this feature.
Previously discarded Ask history cannot be recovered. The brief is assembled
locally; Codophon does not send it to an agent or post it to the PR.

## Commit from Walkthrough

For local changes, Walkthrough can propose a commit message and run `git commit`. The commit view streams Git and pre-commit hook output as plain text while they run; if a hook fails, its output stays visible and the commit is not created.

## Configuration

Open **File > Open Config File…** on Windows or **Codophon > Open Config File…** on macOS.
The config lives at `~/.codophon/codophon.jsonc`. It supports comments and trailing commas, and
Codophon picks up edits while it's running. On first launch, Codophon imports settings and shortcuts from an existing `~/.codiff/codiff.jsonc` and leaves that file intact.

Set `settings.showWhitespace` to `true` to show whitespace-only changes in diffs and file line
counts; when it is `false`, Codophon hides those changes from the working-tree review state.

```jsonc
{
  "$schema": "https://raw.githubusercontent.com/raels0/codophon/main/core/config/codophon-config.schema.json",
  "settings": {
    "agentBackend": "anthropic",
    "agentPrompts": {},
    "agents": {
      "anthropic": { "model": "claude-opus-5-5" },
      "copilot": { "model": "" },
    },
    "codeFontFamily": "",
    "codeFontSize": 13,
    "copyCommentsOnClose": false,
    "diffStyle": "split",
    "editorCommand": "",
    "lastRepositoryPath": "",
    "sidebarPosition": "left",
    "reviewTheme": "neutral",
    "showWhitespace": false,
    "theme": "system",
    "wordWrap": false,
  },
  "keymap": {
    "commandBar": ["Mod+Shift+p", "Mod+k"],
    "diffSearch": "Mod+f",
    "fileFilter": "Mod+p",
    "nextSearchMatch": "Enter",
    "openFile": "Mod+Shift+o",
    "prevSearchMatch": "Shift+Enter",
    "closeSearch": "Escape",
    "submitComment": "Mod+Enter",
    "askAgent": "Mod+Alt+Enter",
    "discardComment": "Escape",
    "toggleSidebar": "Mod+Shift+b",
  },
}
```

Set `settings.editorCommand` to customize file opening. Use `{file}` for the selected file,
`{line}` for its line number when available, and `{repo}` for the repository root, for example
`"subl \"{repo}\" \"{file}\""`.
Set `settings.sidebarPosition` to `left` or `right` to choose which side of the desktop window shows
the file sidebar.

Choose `View > Diff > Split` or `View > Diff > Unified`, use Toggle Diff Layout in the command bar,
or set `settings.diffStyle` to `split` for side-by-side diffs or `unified` for unified diffs.
Choose `View > Diff > Word Wrap`, use Toggle Word Wrap in the command bar, or set
`settings.wordWrap` to `true` to wrap long diff lines.
Choose `View > Diff > Expand Unchanged Lines` or set `settings.expandUnchanged` to `true` to show
full files instead of collapsing unchanged lines between hunks. Otherwise, click the arrows beside a
collapsed "unmodified lines" separator to reveal about one screenful of context at a time, kept in
view as it appears; shift-click an arrow to reveal the whole gap.
Set `settings.renderMarkdownAs` to `source` to open Markdown files as text diffs by default instead
of rendered previews.
Choose `View > Diff > Font Size`, use the code font size commands in the command bar, or use
<kbd>Cmd/Ctrl</kbd>+<kbd>+</kbd>, <kbd>Cmd/Ctrl</kbd>+<kbd>-</kbd>, and
<kbd>Cmd/Ctrl</kbd>+<kbd>0</kbd> to change only diff and code rendering font size.
Set `settings.codeFontFamily` manually to an installed CSS font family name, for example
`"JetBrains Mono"` or `"SF Mono"`. Leave it empty to use Codophon's bundled mono stack.
Use `Mod` for <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on other platforms. Shortcut strings can
combine `Mod`, `Ctrl`, `Alt`, `Shift`, or `Meta` with a key, for example `Mod+k` or
`Alt+Enter`.

## Walkthroughs

For substantive pull requests, Walkthrough can start with a **Design overview**: a short background
on the components and concepts the change revolves around, the PR’s goal,
what changes from before to after, an optional diagram of the changed flow, and up to three
short explanations of how the change works. Use **View implementation** to jump to the cited diff hunk.
Codophon distinguishes inferred goals from stated intent and flags incomplete patch evidence. The
background uses only the description, code comments, and the diff, because the agent can't browse
the rest of the repository.

When a pull request defines new interfaces, such as shared types, data shapes, or settings that other
code depends on, the walkthrough puts them first and together, then follows the code that implements
or calls them, and leaves wiring and tests for last. Each chapter and stop says how it builds on the
one before it. Bug fixes and refactors follow the behavior instead. Codophon sees a bounded excerpt of
each file, so for a long file it keeps an outline of the declarations in the omitted part, and the
number of stops grows with the changed lines, not only the hunk count.

Walkthroughs and Ask run as a small agent loop in the style of
[mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent): one conversation in which the model
ends each turn with a single command or its final answer. Ask's only command reads more of the
review (files, changes, or either commit, including unchanged code); nothing runs in a shell and
nothing is written. An answer Codophon can't use goes back to the model with what was wrong. If a
walkthrough's second answer still has no stops that apply to the diff, the error explains why, and
the unusable replies are kept (the latest ten) in `~/.codophon/walkthrough-failures/`.

On first launch without a config file, Codophon chooses GitHub Copilot if its CLI is installed,
and Claude otherwise. Change it under **File > Agent**, with `settings.agentBackend`, or with
`--agent anthropic|copilot` for one launch. If Copilot CLI isn't on `PATH`, launch Codophon with
`CODOPHON_COPILOT_PATH=/absolute/path/to/copilot`.

To change how a walkthrough reads, go to **File > Agent Settings… > Prompts** on Windows
(**Codophon > Agent Settings…** on macOS). Start with **Walkthrough summary** if you want a different
opening. You can edit and reset the design overview, titles, stop explanations, regeneration
guidance, Ask replies, and commit messages separately. Saving changes the next generation, not
the walkthrough already on screen. The output format and diff evidence rules stay the same.
Set `settings.agentPrompts.walkthrough` to add guidance across the walkthrough. Existing config files using `settings.walkthroughPrompt` or top-level model settings are read automatically.

A coding agent can hand Codophon a walkthrough of its own changes. Run
`codophon --walkthrough-guide` for the authoring guide and schema, write the walkthrough JSON to a
file, and open it with `codophon -w --walkthrough-file <file>`.

## Development

Use Node.js 24.21.0 or later.

```bash
vp install
vpr build
vpr codophon
```

For live development:

```bash
vpr dev
ELECTRON_RENDERER_URL=http://127.0.0.1:5173 vpr electron
```

Useful checks:

```bash
vp check
vp test
vp run test:e2e
vp build
```

## Contributing

Found an issue, or want to improve something? See the
[contributing guide](CONTRIBUTING.md) for desktop development and testing.
