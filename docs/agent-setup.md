# Setup instructions for AI coding agents

You are an AI coding agent (such as Claude Code or Codex) running on the user's PC. The user asked you to set up **even-usage-widget** with a key shown in the AI Usage Meter plugin on their phone. The key is a UUID such as `3f2504e0-4f89-41d3-9a0c-0305e82c3301`, and it was given to you together with the link to this page.

even-usage-widget sends the user's Claude Code and Codex usage (used percentage, reset time and window length only) to the AI Usage Meter server (`https://even-usage-widget.tksc.workers.dev`), which the AI Usage Meter on their Even Realities G2 glasses reads. Full documentation: https://github.com/takashicompany/even-usage-widget

Follow these steps in order. Explain to the user what you are doing, and reply in the language the user wrote in.

## Rules

- Do not use `sudo`, and do not change npm's global settings or the system Node.js without asking the user first.
- Do not edit `statusLine` in Claude Code's `settings.json` yourself. `even-usage-widget setup` handles it and keeps any existing status line working.
- Do not read or print credential files (for example `~/.claude/.credentials.json` or `~/.codex/auth.json`). The tool does not need them.
- If no key was given, or it is not a UUID, stop and ask the user to copy it again from the AI Usage Meter plugin.

## 1. Check the requirements

```sh
node --version
git --version
claude --version
codex --version
codex login status
```

- **Node.js** must be 18 or later. If it is missing or older, stop and tell the user to install Node.js 18 or later (https://nodejs.org/).
- **git** is needed to install from GitHub. If it is missing, stop and tell the user to install it.
- If `claude` or `codex` is not found (command not found), that agent is not installed. This is fine; continue.
- Compare versions numerically, part by part: `2.1.336` is newer than `2.1.80`.
- At least one of Claude Code and Codex is needed. Decide for each:

| Situation | What to do |
|---|---|
| Claude Code v2.1.80 or later | Set it up. Tell the user that usage is shown only for claude.ai **Pro, Max or Ultra** plans. Do not try to check the plan |
| Claude Code older than v2.1.80 | Tell the user to update Claude Code; add `--no-claude` to `setup` for now |
| Claude Code not installed | Nothing to do (`setup` skips it) |
| Codex installed, `codex login status` says logged in using ChatGPT | Set it up |
| Codex installed but not logged in with ChatGPT | Tell the user to run `codex login` and sign in with ChatGPT; add `--no-codex` to `setup` for now |
| Codex not installed | Nothing to do (`setup` skips it) |

If neither agent can be set up, stop and tell the user why.

## 2. Install the collector

```sh
npm install -g github:takashicompany/even-usage-widget
even-usage-widget --version
```

- If npm fails with `EACCES` (permission error), do not use `sudo`. Tell the user and point them to https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally
- If the install succeeded but `even-usage-widget` is not found, npm's global bin folder is not on PATH. Find it with `npm prefix -g` (the command is in its `bin` folder on Linux/macOS, and in that folder itself on Windows) and run it by its full path. Tell the user to add that folder to PATH.

## 3. Run setup with the key

```sh
even-usage-widget setup --key <KEY>
```

Replace `<KEY>` with the key the user gave you, and add `--no-claude` / `--no-codex` if step 1 said so. Setup:

- registers the collector as Claude Code's status line, keeping any existing status line (it prints `Your existing status line is kept: ...`),
- sends Codex usage once. It prints a line such as `Codex: 7d 3% (resets ...) (sent)`. Only the windows the user's plan has are shown (some plans have only `7d`). `no usage windows returned` means Codex is not signed in with ChatGPT; `could not read usage: ...` or `send failed: ...` means it did not work: show the message to the user,
- on Linux/macOS installs a background job that sends Codex usage every 5 minutes (it prints `Codex: sends every 5 minutes via ...`). On Windows this is not supported: tell the user that Codex usage is sent only when they run `even-usage-widget codex`.

The registered status line and the background job use the absolute paths of the current Node.js, of this package and of `codex`. If the user later switches or removes that Node.js version (for example with nvm) or moves `codex`, they stop working until `even-usage-widget setup --key <KEY>` is run again. Tell the user this.

## 4. Check

```sh
even-usage-widget status
```

Expected:

- `Codex: background job every 5 minutes` (on Windows: ``Codex: manual (`even-usage-widget codex`)``), with `last sent: just now` if Codex was set up.
- `Claude Code: status line in ...` with `last sent: never`. This is expected: Claude Code sends usage from its status line, which runs only in interactive Claude Code sessions after a response arrives. It is sent the next time the user uses Claude Code interactively. If it still says `never` after that, the user should restart Claude Code.
- `The widget shows:` followed by what the widget will display. Right after setup it contains only Codex (if set up).

If `status` shows `last error: ...`, check the network connection; details are in the log file in the folder shown as `Config:`.

## 5. Tell the user

Summarize briefly:

- which agents were connected, and the Codex values that were sent (from the `setup` output),
- that **AI Usage Meter** can now be added to the Dashboard in the Even Realities app, and that it refreshes every 5 minutes,
- that Claude Code usage appears after their next interactive Claude Code response (Pro, Max or Ultra plans only),
- that if they switch Node.js versions or move `codex`, they need to run `setup` again,
- on Linux only: the background job runs only while the user is logged in. To keep it running while logged out, the user can run `loginctl enable-linger` (do not run it without asking),
- how to undo: `even-usage-widget uninstall`, then `npm uninstall -g even-usage-widget` (in this order).
