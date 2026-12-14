#!/usr/bin/env bash
# Sends every sample ticket to the workflow's webhook and prints the triage.
# Usage: ./scripts/send-samples.sh [webhook-url]
set -euo pipefail
URL="${1:-http://localhost:5678/webhook/ticket-triage}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
count=$(jq length "$DIR/samples/tickets.json")
for i in $(seq 0 $((count - 1))); do
  jq -c ".[$i]" "$DIR/samples/tickets.json" \
    | curl -sS -X POST "$URL" -H "Content-Type: application/json" --data-binary @- \
    | jq '{ticket_id, route, reason, priority: .triage.priority, category: .triage.category}'
done
