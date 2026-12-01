#!/bin/bash
# End-to-end smoke test against the mock LLM (no external keys, no cost).
# Usage: bash scripts/smoke.sh [base_url]  (default http://127.0.0.1:3100)
# Note: written without command substitution on purpose (tooling quirk).
set -e
B=${1:-http://127.0.0.1:3100}
TMPD=/tmp/openscribe-smoke.$$
mkdir -p "$TMPD"
REQ="curl"

"$REQ" -s -c "$TMPD/jar" "$B/app" > "$TMPD/app.html"
grep -oE 'name="csrf-token" content="[^"]+"' "$TMPD/app.html" \
  | sed 's/.*content="//;s/"//' > "$TMPD/token"
read -r TOKEN < "$TMPD/token"
if [ -z "$TOKEN" ]; then echo "FAIL: no csrf token on /app"; exit 1; fi
H=(-H "Content-Type: application/json" -H "X-CSRF-Token: $TOKEN" -b "$TMPD/jar")

echo "== configure mock provider"
"$REQ" -s -X PUT "$B/api/settings" "${H[@]}" \
  -d '{"settings":{"provider":"openai_compatible","base_url":"http://127.0.0.1:3299/v1","model":"mock-note-1","api_key":"***"}}' > "$TMPD/settings.json"
grep -q '"api_key_set":true' "$TMPD/settings.json" || { echo "FAIL: settings not saved"; cat "$TMPD/settings.json"; exit 1; }

echo "== generate (SSE) for visit 3"
"$REQ" -s -N -X POST "$B/api/visits/3/generate" "${H[@]}" --max-time 30 > "$TMPD/sse.txt"
head -8 "$TMPD/sse.txt"
for ev in section_start delta done; do
  grep -q "event: $ev" "$TMPD/sse.txt" || { echo "FAIL: missing event $ev"; exit 1; }
done

echo "== saved note"
"$REQ" -s "$B/api/visits/3" > "$TMPD/visit.json"
python3 - "$TMPD/visit.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
assert d["status"] == "in_review", d["status"]
assert d["model_used"] == "mock-note-1"
keys = [s["key"] for s in d["note"]["sections"]]
assert keys == ["subjective", "objective", "assessment", "plan"], keys
print("sections OK:", keys)
PY
rm -rf "$TMPD"
echo "SMOKE_OK"
