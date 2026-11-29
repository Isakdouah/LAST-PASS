#!/usr/bin/env bash
# One command to check the whole build (the verify loop): npm run verify
# Runs every check in turn and prints one PASS / NOT YET line each, then a summary.
# The goals live in each bot and are fixed: do not loosen a goal to make this pass.
# QUICK=1 skips the slow picture and speed checks (browser).
cd "$(dirname "$0")/.." || exit 1
out=${VERIFY_OUT:-/tmp/last-pass-verify}
mkdir -p "$out"
declare -a names results
check() {
  local name=$1; shift
  local log="$out/${name// /_}.log"
  local t0=$SECONDS
  "$@" >"$log" 2>&1
  local code=$?
  local verdict
  if [ $code -ne 0 ]; then verdict="NOT YET (exit $code)";
  elif grep -qE "NOT YET|FAIL([^a-z]|$)" "$log"; then verdict="NOT YET";
  else verdict="PASS"; fi
  names+=("$name"); results+=("$verdict")
  printf '%-34s %-18s %4ss  %s\n' "$name" "$verdict" "$((SECONDS - t0))" "$log"
}
check "types" npx tsc --noEmit -p .
check "rules (unit tests)" npx vitest run
check "game bot (calls help)" npx vite-node tools/gamebot.ts
check "fire bot" npx vite-node tools/firebot.ts
check "preppers + runners bot" npx vite-node tools/prepbot.ts
if [ -z "$QUICK" ]; then
  check "build" npm run build
  check "street bot (walking)" npx vite-node tools/streetbot.ts
  check "speed (60 fps bench)" node tools/perfbot.cjs dist/index.html "$out/perf.json"
  check "pictures: fire" node tools/shotsFire.cjs dist/index.html "$out"
  check "pictures: holdouts" env STAGED=1 node tools/shotsHold.cjs dist/index.html "$out"
  check "pictures: preppers" node tools/shotsPreps.cjs dist/index.html "$out"
fi
echo
fails=0
for i in "${!names[@]}"; do [ "${results[$i]}" = PASS ] || fails=$((fails + 1)); done
if [ $fails -eq 0 ]; then echo "ALL PASS (${#names[@]} checks). Logs and pictures: $out"; else echo "$fails of ${#names[@]} checks NOT YET. Logs: $out"; fi
exit $fails
