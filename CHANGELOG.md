# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-12-18

A full rewrite.

### Added

- Claude support next to Codex, each with session (5-hour) and weekly usage.
- Usage is read from the locally installed `codex` (app-server JSON-RPC) and `claude` (`/usage` in print mode) CLIs.
- Discord delivery through a webhook with Components V2; no bot needed.
- Automatic update every `UPDATE_INTERVAL_MINUTES` (default 5).
- A clear status per provider (not installed, not logged in, timeout, rate limited, output changed and more); the last good reading stays visible, marked stale.
- `install.sh` with `--dry-run`, `--repair`, `--uninstall` and `--non-interactive`.
- Commands: `check`, `preview`, `verify-webhook`, `post`, `update-once`, `delete-message`, `run`.
- systemd user service with hardening and no restart loop on permanent errors.
- Test suite (unit, fake CLIs, fake Discord server, installer) with a 90% line coverage gate, ESLint, ShellCheck and CI on Node 22 and 24.

### Removed

- Hermes Agent dependency, the Discord bot, the Refresh and History buttons, and SQLite history. Nothing is stored.
- Runtime dependencies (`discord.js`, `dotenv`).
