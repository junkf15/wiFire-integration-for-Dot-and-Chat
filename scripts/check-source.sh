#!/usr/bin/env bash
# Targeted grep gates for this read-only release. Not a general-purpose secret scanner.
# Input: optional fixture root, otherwise repo root. Output: pass/fail labels and exit code.
# Does not echo matched strings; this minimizes exposure of possible credentials.
set -euo pipefail
root=${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
cd "$root"
test -s worker/index.js
test -s worker/chat-widget.js
test -s .openai/hosting.json

# Input: label, extended regular expression, one or more filenames.
# Output: 0 only when no match is found; distinguishes a grep error from a clean scan.
reject_matches() {
  local label=$1 pattern=$2
  shift 2
  local status=0
  # Suppress matching text: a potential secret should not be echoed in CI logs.
  grep -EIq -- "$pattern" "$@" || status=$?
  case "$status" in
    0) echo "FAIL: $label" >&2; return 1 ;;
    1) echo "PASS: $label" ;;
    *) echo "FAIL: grep could not perform $label (exit $status)" >&2; return "$status" ;;
  esac
}

reject_matches "No device-command endpoint or control method" '(/commands([/"?]|$)|send_command|shutdown_grill|set_temperature|set_probe_temperature|remote_ignit)' worker/index.js worker/chat-widget.js
reject_matches "No TLS verification bypass" 'rejectUnauthorized[[:space:]]*:[[:space:]]*false|CERT_NONE|check_hostname[[:space:]]*=[[:space:]]*False|NODE_TLS_REJECT_UNAUTHORIZED' worker/index.js worker/chat-widget.js
reject_matches "No fixed private deployment identifier" 'appgprj_[a-zA-Z0-9]+|[a-zA-Z0-9-]+\.[a-zA-Z0-9-]+\.chatgpt\.site' worker/index.js worker/chat-widget.js .openai/hosting.json
reject_matches "No hard-coded key, raw JWT, or password literal" "-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}|AUTH_ENCRYPTION_KEY[[:space:]]*[:=][[:space:]]*['\"][A-Za-z0-9+/]{40,}|PASSWORD[[:space:]]*:[[:space:]]*['\"][^'\"]{4,}" worker/index.js worker/chat-widget.js .openai/hosting.json
# Keep the official upstream hostname and literal read-only subscription topic visible.
grep -Fq 'https://mobile-iot-api.iot.traegergrills.io' worker/index.js
grep -Fq 'prod/thing/update/' worker/index.js
grep -Fq 'REPLACE_WITH_YOUR_PRIVATE_SITE_PROJECT_ID' .openai/hosting.json
echo "PASS: upstream endpoint, telemetry topic and template Site ID"
