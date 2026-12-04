# even-usage-widget

PC-side collector for the **Even Usage Widget**: shows your AI coding agents' current usage (%) and time until the next reset on the Even Realities G2 Dashboard.

> Status: work in progress.

```
Claude  5h  42%  2h13m
        7d  18%  3d4h
Codex   7d   2%  6d0h
updated 3m ago
```

## What it sends

For each rate-limit window of each agent, only:

- used percentage
- reset time
- window length

These values are sent together with your widget key (shown in the Even Hub plugin). Credentials, prompts, code and conversation content are never read or sent.

To avoid unnecessary traffic, values are sent only when they change, and at most once every 5 minutes.

## Claude Code (statusline)

Usage is read from Claude Code's official [status line](https://code.claude.com/docs/en/statusline) feature.

- Claude Code runs the configured `statusLine` command and passes session data as JSON on stdin.
- For claude.ai subscribers, that JSON contains `rate_limits.five_hour` and `rate_limits.seven_day`, each with `used_percentage` (0–100) and `resets_at` (Unix epoch seconds).
- The collector is registered as the `statusLine` command in `~/.claude/settings.json`.
- **If you already use a status line, it keeps working**: the collector runs your existing command with the same input and prints its output unchanged.

Requirements and limitations:

- Claude Code v2.1.80 or later.
- claude.ai Pro, Max or Ultra plan. API-key usage has no `rate_limits`.
- Values are available after the first API response in a session, and are updated only while Claude Code is running.
- Usage from other places (e.g. claude.ai on the web) is reflected the next time Claude Code receives updated values.

## Codex (app-server)

Usage is read through the official [Codex app-server](https://learn.chatgpt.com/docs/app-server) JSON-RPC method `account/rateLimits/read`.

- Each window contains `usedPercent`, `windowDurationMins` and `resetsAt`.
- Authentication is handled by Codex itself; the collector does not read Codex credentials.
- The set of windows depends on your plan (for example, some plans have only a weekly window). Labels such as `5h` and `7d` are derived from the window length.

Requirements:

- Codex CLI signed in with a ChatGPT account.

## References

- Claude Code status line: https://code.claude.com/docs/en/statusline
- Codex app-server: https://learn.chatgpt.com/docs/app-server
- Even Hub widgets: https://github.com/even-realities/everything-evenhub/tree/main/plugins/everything-evenhub/skills/widgets
