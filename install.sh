#!/usr/bin/env bash
# Installer for the AI usage dashboard (Claude and Codex usage on Discord).
#
#   ./install.sh                 set up .env, post the dashboard message, start the service
#   ./install.sh --repair        post a new dashboard message (if the old one was deleted)
#   ./install.sh --uninstall     stop and remove the service (keeps .env unless asked)
#   ./install.sh --dry-run       show what would happen; changes nothing, sends nothing
#
# Run it as the user whose `codex` and `claude` CLIs are logged in.
# Nothing here needs root. Nothing is sent to Discord without asking first.
set -Eeuo pipefail

readonly SERVICE_NAME="ai-usage-dashboard"
readonly MIN_NODE="22.13.0"
APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
readonly APP_DIR
readonly CLI="${APP_DIR}/src/cli.js"
ENV_FILE="${ENV_FILE:-${APP_DIR}/.env}"
UNIT_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
readonly UNIT_FILE="${UNIT_DIR}/${SERVICE_NAME}.service"

DRY_RUN=0
REPAIR=0
UNINSTALL=0
INTERACTIVE=1
ASSUME_YES=0
WITH_SERVICE=1

# ---------- output ----------
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  C_RED=$'\e[31m' C_GRN=$'\e[32m' C_YEL=$'\e[33m' C_BLD=$'\e[1m' C_OFF=$'\e[0m'
else
  C_RED='' C_GRN='' C_YEL='' C_BLD='' C_OFF=''
fi
info() { printf '%s\n' "$*"; }
ok()   { printf '%s✓%s %s\n' "$C_GRN" "$C_OFF" "$*"; }
warn() { printf '%s!%s %s\n' "$C_YEL" "$C_OFF" "$*" >&2; }
die()  { local code="$1"; shift; printf '%s✗%s %s\n' "$C_RED" "$C_OFF" "$*" >&2; exit "$code"; }
step() { printf '\n%s%s%s\n' "$C_BLD" "$*" "$C_OFF"; }

on_error() {
  local code=$? line=$1
  printf '%s✗%s install.sh stopped at line %s (exit %s). Nothing after that step was changed.\n' "$C_RED" "$C_OFF" "$line" "$code" >&2
  exit "$code"
}
trap 'on_error $LINENO' ERR

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Options:
  --repair            Post a new dashboard message and save its ID (old one deleted or lost);
                      asks for a new webhook URL if the saved one stopped working
  --uninstall         Stop and remove the systemd service
  --dry-run           Show what would happen without changing or sending anything
  --non-interactive   Never prompt. Reads DISCORD_WEBHOOK_URL from the environment or .env
  --yes               With --non-interactive: allow posting the dashboard message
  --no-service        Set up .env and the message, but do not install the systemd service
  -h, --help          Show this help

Environment:
  ENV_FILE                Where to keep settings (default: <app>/.env)
  DISCORD_WEBHOOK_URL     Webhook URL for --non-interactive installs
  UPDATE_INTERVAL_MINUTES Minutes between updates (default 5)
  PROVIDERS               codex,claude (default both)
EOF
}

# ---------- arguments ----------
while (($#)); do
  case "$1" in
    --repair) REPAIR=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --non-interactive) INTERACTIVE=0 ;;
    --yes) ASSUME_YES=1 ;;
    --no-service) WITH_SERVICE=0 ;;
    -h | --help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n\n' "$1" >&2; usage >&2; exit 64 ;;
  esac
  shift
done

if ((INTERACTIVE)) && [[ ! -t 0 ]]; then
  die 64 "No terminal for questions. Use --non-interactive (and --yes to allow posting)."
fi

# ---------- helpers ----------
run() {
  if ((DRY_RUN)); then
    printf '  [dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

confirm() {
  local prompt="$1" answer
  if ((!INTERACTIVE)); then
    ((ASSUME_YES))
    return
  fi
  read -r -p "${prompt} [y/N] " answer
  [[ "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]
}

version_ge() {
  # version_ge A B: true when A >= B (dotted numbers)
  [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}

# Read one KEY from the env file without sourcing it (sourcing would run code).
env_get() {
  local key="$1"
  [[ -f "$ENV_FILE" ]] || return 0
  sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# Set KEY=value in the env file, keeping every other line. The file stays mode 600.
env_set() {
  local key="$1" value="$2" tmp
  if [[ "$value" == *$'\n'* ]]; then die 78 "${key} must be one line."; fi
  if ((DRY_RUN)); then
    if [[ "$key" == DISCORD_WEBHOOK_URL ]]; then value='[hidden]'; fi
    printf '  [dry-run] set %s=%s in %s\n' "$key" "$value" "$ENV_FILE"
    return
  fi
  umask 077
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  if [[ -f "$ENV_FILE" ]]; then
    grep -v "^${key}=" "$ENV_FILE" >"$tmp" || true
  fi
  printf '%s=%s\n' "$key" "$value" >>"$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$ENV_FILE"
}

cli() {
  # Every CLI call gets the settings from the env file (once it exists) plus
  # the current environment, which wins.
  if [[ -f "$ENV_FILE" ]]; then
    node "$CLI" "$@" --config "$ENV_FILE"
  else
    node "$CLI" "$@" --config /dev/null
  fi
}

have_systemd_user() {
  command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1
}

# ---------- uninstall ----------
uninstall() {
  step "Removing the ${SERVICE_NAME} service"
  if have_systemd_user && [[ -f "$UNIT_FILE" ]]; then
    run systemctl --user disable --now "${SERVICE_NAME}.service" || warn "Could not stop the service; it may already be stopped."
    run rm -f -- "$UNIT_FILE"
    run systemctl --user daemon-reload
    ok "Service removed."
  else
    info "No service installed for this user."
  fi
  if [[ -f "$ENV_FILE" && -n "$(env_get DISCORD_MESSAGE_ID)" ]] && confirm "Delete the dashboard message from Discord too?"; then
    if ((DRY_RUN)); then printf '  [dry-run] delete the dashboard message\n'; else cli delete-message || warn "Could not delete the message; delete it in Discord by hand."; fi
  fi
  if [[ -f "$ENV_FILE" ]] && confirm "Delete ${ENV_FILE} (holds the webhook URL)?"; then
    run rm -f -- "$ENV_FILE"
    ok "Settings deleted."
  fi
  ok "Uninstall finished."
}

# ---------- install ----------
check_node() {
  step "1. Checking Node.js"
  command -v node >/dev/null 2>&1 || die 69 "Node.js ${MIN_NODE} or newer is required: https://nodejs.org/en/download"
  local v
  v="$(node -p 'process.versions.node')"
  version_ge "$v" "$MIN_NODE" || die 69 "Node.js ${v} is too old; ${MIN_NODE} or newer is required."
  ok "Node.js ${v}"
}

check_clis() {
  step "2. Checking the Codex and Claude CLIs"
  local code=0
  cli check || code=$?
  case "$code" in
    0) ok "Usage can be read." ;;
    1) warn "Some providers are not ready (see above). The dashboard will show that until it is fixed." ;;
    *) die "$code" "The usage check failed; fix the error above and run ./install.sh again." ;;
  esac
}

prompt_url() {
  local url
  info "In Discord: channel settings > Integrations > Webhooks > New Webhook > Copy Webhook URL." >&2
  read -r -s -p "Paste the webhook URL (hidden): " url
  printf '\n' >&2
  printf '%s' "$url"
}

verify_webhook() {
  if ((DRY_RUN)); then
    printf '  [dry-run] check the webhook with a GET request\n'
    return 0
  fi
  DISCORD_WEBHOOK_URL="$1" cli verify-webhook
}

setup_webhook() {
  step "3. Discord webhook"
  local url="${DISCORD_WEBHOOK_URL:-}" code=0
  if [[ -z "$url" ]]; then url="$(env_get DISCORD_WEBHOOK_URL)"; fi
  if [[ -n "$url" ]]; then
    info "Using the webhook URL already set."
  elif ((INTERACTIVE)); then
    url="$(prompt_url)"
  fi
  [[ -n "$url" ]] || die 78 "No webhook URL. Set DISCORD_WEBHOOK_URL or run without --non-interactive."
  verify_webhook "$url" || code=$?
  if ((code != 0)); then
    ((INTERACTIVE)) || die "$code" "Discord did not accept this webhook URL."
    warn "Discord did not accept this webhook URL. Paste a new one."
    url="$(prompt_url)"
    [[ -n "$url" ]] || die 78 "No webhook URL given."
    code=0
    verify_webhook "$url" || code=$?
    ((code == 0)) || die "$code" "Discord did not accept this webhook URL either."
  fi
  export DISCORD_WEBHOOK_URL="$url"
  env_set DISCORD_WEBHOOK_URL "$url"
  for key in PROVIDERS UPDATE_INTERVAL_MINUTES; do
    if [[ -n "${!key:-}" ]]; then env_set "$key" "${!key}"; fi
  done
  ok "Webhook saved to ${ENV_FILE} (readable only by you)."
}

setup_message() {
  step "4. Dashboard message"
  local id
  id="$(env_get DISCORD_MESSAGE_ID)"
  if [[ -n "$id" && $REPAIR -eq 0 ]]; then
    info "Using dashboard message ${id}."
    return
  fi
  if ! confirm "Post a new dashboard message to the webhook's channel now?"; then
    die 78 "No dashboard message. Run ./install.sh again when you are ready to post it."
  fi
  if ((DRY_RUN)); then
    printf '  [dry-run] post the dashboard message and save its ID\n'
    return
  fi
  id="$(cli post)" || die $? "Could not post the dashboard message."
  [[ "$id" =~ ^[0-9]{17,20}$ ]] || die 70 "Discord returned an unexpected message ID."
  env_set DISCORD_MESSAGE_ID "$id"
  ok "Posted message ${id}."
  cli update-once || warn "First update failed; the service will retry."
}

setup_service() {
  step "5. Background service"
  if ((!WITH_SERVICE)); then
    info "Skipped (--no-service). Start it yourself with: node ${CLI} run --config ${ENV_FILE}"
    return
  fi
  if ! have_systemd_user; then
    warn "systemd user services are not available here."
    info "Run it under your own process manager: node ${CLI} run --config ${ENV_FILE}"
    return
  fi
  local node_bin path_value
  node_bin="$(command -v node)"
  path_value="$(dirname -- "$node_bin"):${PATH}"
  run mkdir -p -- "$UNIT_DIR"
  if ((DRY_RUN)); then
    printf '  [dry-run] write %s\n' "$UNIT_FILE"
  else
    sed -e "s|@NODE@|${node_bin}|g" -e "s|@APP_DIR@|${APP_DIR}|g" -e "s|@PATH@|${path_value}|g" \
      "${APP_DIR}/deploy/${SERVICE_NAME}.service.in" >"$UNIT_FILE"
    if [[ "$ENV_FILE" != "${APP_DIR}/.env" ]]; then
      sed -i "s|--config ${APP_DIR}/.env|--config ${ENV_FILE}|" "$UNIT_FILE"
    fi
  fi
  run systemctl --user daemon-reload
  run systemctl --user enable --now "${SERVICE_NAME}.service"
  if ((REPAIR)); then run systemctl --user restart "${SERVICE_NAME}.service"; fi
  ok "Service ${SERVICE_NAME} is running. Logs: journalctl --user -u ${SERVICE_NAME} -f"

  local linger
  linger="$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || true)"
  if [[ "$linger" != "yes" ]]; then
    warn "The service stops when you log out. To keep it running, an admin can run:"
    info "  sudo loginctl enable-linger ${USER}"
  fi
}

main() {
  if ((DRY_RUN)); then info "${C_YEL}Dry run: nothing will be changed or sent.${C_OFF}"; fi
  if ((UNINSTALL)); then uninstall; return; fi
  if ((EUID == 0)); then
    warn "Running as root. The service will read root's codex and claude logins."
  fi
  check_node
  check_clis
  setup_webhook
  setup_message
  setup_service
  step "Done"
  info "Change settings in ${ENV_FILE}, then: systemctl --user restart ${SERVICE_NAME}"
}

main
