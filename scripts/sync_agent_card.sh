#!/usr/bin/env bash
# Copy the live AgentTrust agent card to the two static paths this site serves.
#
#   scripts/sync_agent_card.sh
#
# Writes nothing and exits non-zero if the download fails, the JSON is invalid or "name" is not "AgentTrust".
# Run it again (and commit the result) whenever the "Agent card drift check" workflow fails. Do not edit the copies by hand.
# AGENT_CARD_URL overrides the source (used to test the failure path).
set -euo pipefail

URL="${AGENT_CARD_URL:-https://mcp.cryptovault.co.uk/.well-known/agent.json}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT=("$ROOT/.well-known/agent.json" "$ROOT/.well-known/agent-card.json")

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

curl --fail --silent --show-error --location --max-time 30 --output "$TMP" "$URL" \
  || { echo "sync_agent_card: download failed: $URL" >&2; exit 1; }

VERSION="$(python3 - "$TMP" <<'PY'
import json, sys
try:
    card = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception as e:
    sys.exit("sync_agent_card: not valid JSON: %s" % type(e).__name__)
if not isinstance(card, dict) or card.get("name") != "AgentTrust":
    sys.exit('sync_agent_card: "name" is not "AgentTrust"')
print(card.get("version", ""))
PY
)" || exit 1

mkdir -p "$ROOT/.well-known"
for f in "${OUT[@]}"; do
  cp "$TMP" "$f.new" && mv "$f.new" "$f"
done
echo "$VERSION"
