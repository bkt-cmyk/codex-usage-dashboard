# AI Usage Dashboard (Claude + Codex)

**English** | [ภาษาไทย](README.th.md)

One Discord message that shows how much of your **Claude** and **OpenAI Codex** plan you have used, for the current **session** (5 hours) and the current **week**. It updates itself every 5 minutes.

- Reads usage from the `claude` and `codex` CLIs already logged in on your machine. No browser cookies, no scraping, no Hermes.
- Sends to Discord through a **webhook**. No bot, no token with server permissions.
- Stores nothing. The only state is the message ID in `.env`; the last good reading lives in memory.
- No runtime dependencies. Node.js 22.13+ only.

## What it looks like

```
📊 AI Usage
──────────────
✅ Codex · Pro
Session (5h) 🟢 ████░░░░░░░░░░░ 23.5% used
  Resets in 52 minutes · 18 December 2026 15:38
Weekly 🟢 █████████░░░░░░ 61% used
  Resets in 3 days · 21 December 2026 14:38
──────────────
⚠️ Claude
Session (5h) 🟢 █░░░░░░░░░░░░░░ 8% used
Weekly 🟡 █████████████░░ 85% used
  ⚠️ claude /usage did not finish in time. Showing values from 5 minutes ago.
──────────────
Updated 1 minute ago · every 5 minutes · v2.0.0
```

Reset times use Discord timestamps, so every reader sees their own time zone. The colour bar on the side turns yellow at 70% and red at 90%.

When something breaks, only that provider's section changes, and it says what to do:

| Status | Shown as | What to do |
| --- | --- | --- |
| `not_installed` | ❌ claude was not found | Install the CLI, or set `CLAUDE_BIN` / `CODEX_BIN` |
| `not_logged_in` | ❌ Codex is not logged in | Run `codex login` or `claude auth login` as the service user |
| `unavailable` | ❌ Plan limits need a subscription login | API-key logins have no session/weekly plan limits |
| `timeout` | ⚠️ did not finish in time | Raise `CLI_TIMEOUT_SECONDS`; older numbers stay on screen |
| `rate_limited` | ⚠️ rate limited until … | Wait; Claude Code limits how often usage can be refreshed |
| `parse_failed` / `schema_changed` | ⚠️ output changed | Update the dashboard; the CLI changed its output |
| `cli_error` | ⚠️ CLI error | See `journalctl --user -u ai-usage-dashboard` |

## Requirements

- Linux with systemd (other systems work, but you run the process yourself)
- Node.js 22.13 or newer
- At least one of:
  - [Codex CLI](https://github.com/openai/codex) logged in with ChatGPT (`codex login`)
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code) logged in with a Pro, Max, Team or Enterprise plan (`claude auth login`)
- A Discord webhook: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL

Check that usage can be read before installing:

```bash
node src/cli.js check
```

## Install

Run as the user whose `codex` and `claude` are logged in. No root needed.

```bash
git clone https://github.com/bkt-cmyk/codex-usage-dashboard.git
cd codex-usage-dashboard
./install.sh
```

The installer:

1. checks Node.js and both CLIs,
2. asks for the webhook URL (hidden input) and verifies it with a read-only request,
3. asks before posting the dashboard message, then saves its ID,
4. writes `.env` with mode `600`,
5. installs and starts a systemd **user** service, `ai-usage-dashboard`.

Try it first without changing anything: `./install.sh --dry-run`.

Other options:

| Command | Does |
| --- | --- |
| `./install.sh --repair` | Posts a new dashboard message (if the old one was deleted) and asks for a new webhook if the saved one stopped working |
| `./install.sh --uninstall` | Stops and removes the service; asks before deleting the message or `.env` |
| `./install.sh --non-interactive --yes` | For automation: reads `DISCORD_WEBHOOK_URL` from the environment and allows posting |
| `./install.sh --no-service` | Sets up `.env` and the message only |

To keep the service running after you log out: `sudo loginctl enable-linger $USER`.

## Settings

All settings live in `.env` (see [`.env.example`](.env.example)). Restart after a change: `systemctl --user restart ai-usage-dashboard`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DISCORD_WEBHOOK_URL` | required | Webhook to post with. Treat it like a password. |
| `DISCORD_MESSAGE_ID` | set by installer | The message that gets edited |
| `DISCORD_THREAD_ID` | empty | Set when the webhook posts into a thread or forum post |
| `PROVIDERS` | `codex,claude` | Which CLIs to read |
| `UPDATE_INTERVAL_MINUTES` | `5` | Minutes between updates (1 to 60) |
| `CLI_TIMEOUT_SECONDS` | `30` | Time limit per CLI call (5 to 300) |
| `CODEX_BIN`, `CLAUDE_BIN` | `codex`, `claude` | Full paths if the CLIs are not on the service's `PATH` |
| `DASHBOARD_TITLE` | `AI Usage` | Heading of the message |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |

## Commands

```bash
node src/cli.js check [--json]     # read usage once and print it; sends nothing
node src/cli.js preview            # print the Discord payload; sends nothing
node src/cli.js verify-webhook     # check the webhook with a GET request
node src/cli.js update-once        # read usage and edit the message once
node src/cli.js run                # what the service runs: update every N minutes
node src/cli.js --help
```

Use `--config PATH` to read settings from a file other than `./.env`.

Exit codes follow sysexits: `0` ok, `1` a provider failed (`check`), `64` bad usage, `69` Discord refused the webhook or message, `70` internal error, `78` bad configuration. The systemd unit does not restart on `69` or `78`, because restarting cannot fix them.

## How usage is read

**Codex**: starts `codex app-server` and asks it over JSON-RPC (`initialize`, `account/read`, `account/rateLimits/read`). The answer has typed `primary` and `secondary` windows with `usedPercent`, `windowDurationMins` and `resetsAt`, so nothing is parsed from text. The account email is never read out or shown.

**Claude**: runs `claude auth status` (JSON), then `claude -p "/usage" --output-format json --no-session-persistence --strict-mcp-config` in an empty temporary folder. Claude Code has no machine-readable usage output yet, so the `result` text is parsed leniently: it looks for "session" and "week" labels, a percentage and a reset time. If the format changes, the Claude section says so and Codex keeps working. Run `node src/cli.js check` to see what it reads.

Both CLIs run in their own process group with a time limit, and get the environment without any `DISCORD_*` variable, so the webhook URL never reaches them.

## Security

- The webhook URL is only in `.env` (mode `600`). It is never logged or put in command-line arguments; every log line passes through a redactor that removes webhook URLs, tokens, keys and email addresses.
- Messages are sent with `allowed_mentions: { parse: [] }` and all CLI text is Markdown-escaped, so nothing can ping anyone.
- The service runs with systemd hardening (`NoNewPrivileges`, `ProtectSystem=strict`, `PrivateTmp`, `UMask=0077`). The home folder stays writable because both CLIs refresh their own logins there.
- On `401`, `403` or `404` from Discord the process stops instead of retrying, so a deleted webhook does not pile up invalid requests (Discord bans IPs that send too many).

## Development

```bash
npm ci
npm test            # node --test
npm run coverage    # fails under 90% lines
npm run lint        # ESLint
npm run lint:sh     # ShellCheck on install.sh
```

Tests use fake `codex` and `claude` executables (`test/fixtures/bin`) and a local fake Discord server, so they need no accounts and send nothing anywhere.

## License

[MIT](LICENSE)
