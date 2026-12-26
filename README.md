# even-usage-widget

Shows your AI coding agents' current usage (%) and time until the next reset on the Even Realities G2 Dashboard.

```
Claude  5h   42%  2h13m
        7d   18%  3d4h
Codex   7d    2%  6d0h
updated 3m ago
```

This repository is the **PC-side collector**. It reads usage from Claude Code and Codex on your PC and sends it to the AI Usage Meter, which shows it on your glasses.

> Status: beta.

## Requirements

- Even Realities G2 and the Even Realities app **2.5.0 or later** (Dashboard widgets).
- A PC (Linux or macOS) with **Node.js 18 or later**.
- At least one of:
  - **Claude Code** v2.1.80 or later, signed in with a claude.ai **Pro, Max or Ultra** plan.
  - **Codex CLI**, signed in with a ChatGPT account.

Windows: the Claude Code part should work but is untested; automatic Codex sync is not supported yet (run `even-usage-widget codex` by hand).

## Setup

### 1. Install the plugin and get your key

1. Install **AI Usage Meter** from Even Hub in the Even Realities app.
2. Open it and choose your language. The phone screen shows two ways to set up your PC, each with a Copy button. Both include your key (a UUID such as `3f2504e0-4f89-41d3-9a0c-0305e82c3301`):
   - **Run a command**: install and setup in one line. Paste it into a terminal on your PC and skip to step 4. (Windows PowerShell 5.1 does not support `&&`: run the two parts separately.)
   - **Ask your AI agent**: a message for Claude Code or Codex on your PC. The agent follows [docs/agent-setup.md](docs/agent-setup.md) and does steps 2–4 for you.

The steps below do the same by hand.

### 2. Install the collector on your PC

```sh
npm install -g github:takashicompany/even-usage-widget
```

This needs `git`. If you get a permission error (`EACCES`), see npm's guide: https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally

Check that it works:

```sh
even-usage-widget --version
```

### 3. Connect your PC

Replace `<your-key>` with the key from step 1 (or copy the whole command from the plugin screen):

```sh
even-usage-widget setup --key <your-key>
```

This:

- saves the key,
- registers the collector as Claude Code's status line (if Claude Code is installed) — **your existing status line keeps working**,
- reads and sends Codex usage once, and sets up a background job that sends it every 5 minutes (if Codex is installed).

If you use the background job (the default) on Linux, note that it is a systemd user timer, which runs only while you are logged in. To keep Codex usage updated while you are logged out, also run:

```sh
loginctl enable-linger
```

Options:

| Option | Effect |
|---|---|
| `--no-claude` | Do not touch Claude Code |
| `--no-codex` | Do not set up Codex |
| `--no-schedule` | Do not install the background job for Codex. Send manually with `even-usage-widget codex` |

You can run `setup` again at any time (for example with a new key).

### 4. Check

```sh
even-usage-widget status
```

It shows when each agent last sent data and what the widget shows.

- Claude Code sends its usage only after Claude Code receives a response from Claude. Right after setup it shows `last sent: never`: send one message in Claude Code, wait a few seconds, and run `status` again.
- With `--no-schedule`, Codex is sent by `setup` once and then only when you run `even-usage-widget codex`. That command prints `sent` when values were sent, and `unchanged since the last send, nothing to send` when nothing changed — this is not an error.

### 5. Add the widget to your Dashboard

Add **AI Usage Meter** to your Dashboard in the Even Realities app. The widget refreshes every 5 minutes.

## What it sends

For each rate-limit window of each agent, only:

- used percentage
- reset time
- window length

These values are sent together with your key. Credentials, prompts, code and conversation content are never read or sent.

The server keeps the values of the last 8 days (one entry each time they change) so the plugin can draw a usage graph. Data not updated for 30 days is deleted.

To avoid unnecessary traffic, values are sent only when they change (whole percent, reset time or window length), at most once every 5 minutes. Nothing is sent while they stay the same.

When several Claude Code sessions are open, each one reports the values it received last, so an idle session may report older values. For each window the collector keeps the newer value: the one with the later reset time, or with the same reset time the higher percent (usage only goes up within a period). A value whose reset time has passed counts as 0%.

## How it works

### Claude Code (status line)

Usage is read from Claude Code's official [status line](https://code.claude.com/docs/en/statusline) feature.

- Claude Code runs the configured `statusLine` command and passes session data as JSON on stdin. For claude.ai subscribers, that JSON contains `rate_limits.five_hour` and `rate_limits.seven_day`, each with `used_percentage` and `resets_at`.
- `setup` registers the collector as the `statusLine` command in `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`). Before the first change, a copy of that file is saved as `settings.json.even-usage-widget.bak` (running `setup` again does not overwrite it).
- The registered command uses absolute paths to Node.js and to this package. If you switch or remove that Node.js version (e.g. with nvm), run `setup` again.
- If you already had a status line, the collector runs it with the same input and prints its output unchanged. Your other status line options (such as `padding`) are kept.

Limitations:

- Values are available after the first response in a session, and are updated only while Claude Code is running.
- Usage from other places (e.g. claude.ai on the web) is reflected the next time Claude Code receives updated values.
- If a project's `.claude/settings.json` or your organization's managed settings define their own `statusLine`, that one is used instead, and usage from those sessions is not sent.

### Codex (app-server)

Usage is read through the official [Codex app-server](https://learn.chatgpt.com/docs/app-server) method `account/rateLimits/read`.

- Authentication is handled by Codex itself; the collector does not read Codex credentials.
- The set of windows depends on your plan (some plans have only a weekly window). Labels such as `5h` and `7d` come from the window length.
- Background job: a systemd user timer on Linux (`even-usage-widget-codex.timer`), a launchd agent on macOS (`company.takashi.even-usage-widget.codex`).

## Commands

| Command | Description |
|---|---|
| `even-usage-widget setup --key <key> [--force]` | Connect this PC (`--force` also force-sends current Claude/Codex values) |
| `even-usage-widget status` | Show state and what the widget shows |
| `even-usage-widget codex [--force]` | Read Codex usage now and send it (`--force` overwrites stale higher values on the server) |
| `even-usage-widget refresh` | Read current Claude usage and force-send it (fixes stale values from old sessions) |
| `even-usage-widget uninstall` | Undo setup |
| `even-usage-widget --help` | Help |

`--force` overwrites the values stored on the server with the current ones, even when they are lower. Normally the server keeps the higher percent within a period (so an idle Claude Code session cannot overwrite newer values), which also means a stale higher value can stick; `--force` clears the stored windows first (history is kept and the other agent's values are restored) and then sends the current values. `refresh` always forces. The status line command also accepts `--force` if added to the registered command manually.

Files:

- Settings and state: `~/.config/even-usage-widget/` (`config.json`, `state.json`, `log.txt`)

## Uninstall

Run these **in this order** (if the package is removed first, Claude Code's status line points to a missing file):

```sh
even-usage-widget uninstall
npm uninstall -g even-usage-widget
```

`uninstall` restores your previous Claude Code status line, deletes `settings.json.even-usage-widget.bak`, removes the Codex background job and deletes `~/.config/even-usage-widget/`.

## Troubleshooting

| Symptom | Check |
|---|---|
| `status` shows `last error: ...` | Network connection; details are in `~/.config/even-usage-widget/log.txt` |
| Claude Code `last sent: never` | Send one message in Claude Code, wait a few seconds, run `status` again. API-key users have no usage limits to show |
| Codex shows no windows | Run `codex` and sign in with ChatGPT |
| Widget shows `Open the plugin to set up.` | Open the AI Usage Meter plugin once so it creates your key |
| Widget shows `No data yet.` | Run `setup` with the key shown in the plugin, then `status` |
| Claude Code's status line broke after changing Node.js | Run `even-usage-widget setup --key <your-key>` again |

## References

- Claude Code status line: https://code.claude.com/docs/en/statusline
- Codex app-server: https://learn.chatgpt.com/docs/app-server
- Even Hub widgets: https://github.com/even-realities/everything-evenhub/tree/main/plugins/everything-evenhub/skills/widgets
