#!/bin/bash
# THROWAWAY: the whole integration suite, timed. before = main's harness, serial.
set -u
MODE=$1
OUT=$GITHUB_WORKSPACE/suite-out; mkdir -p "$OUT"
cd "$GITHUB_WORKSPACE"
if [ "$MODE" = before ]; then
  git checkout 72f01f365c84e90ab21eb066835a415f794bdd48 -- \
    apps/api/test/global-setup-db.ts apps/api/test/test-env.ts apps/api/vitest.integration.config.mts
  rm apps/api/test/integration/test-workers.spec.ts
else
  export INTEGRATION_WORKERS=${MODE#after-}
fi
( while true; do
    PGPASSWORD=pmtp psql -h localhost -U pmtp -d postgres -Atc \
      "select to_char(now(),'HH24:MI:SS'), count(*) from pg_stat_activity where datname like 'pmtp%test'" >> "$OUT/connections.txt" 2>/dev/null
    sleep 1
  done ) &
sampler=$!
cd apps/api
start=$(date +%s)
npx vitest run -c vitest.integration.config.mts --reporter=default --reporter=json \
  --outputFile.json="$OUT/report.json" > "$OUT/vitest.log" 2>&1
code=$?
end=$(date +%s)
kill $sampler
python3 - "$OUT/report.json" "$MODE" "$code" "$((end - start))" "$OUT/connections.txt" > "$OUT/summary.txt" <<'PY'
import json, sys
report, mode, code, wall, conns = sys.argv[1:6]
d = json.load(open(report))
files = sorted(((f['endTime'] - f['startTime']) / 1000, f['name'].split('test/integration/')[-1], len(f['assertionResults'])) for f in d['testResults'])
files.reverse()
peak = max((int(l.split('|')[1]) for l in open(conns) if '|' in l), default=0)
first = min(f['startTime'] for f in d['testResults']) / 1000
last = max(f['endTime'] for f in d['testResults']) / 1000
print(f"{mode}: vitest exit {code}; wall clock {wall} s; tests {d['numPassedTests']} passed, {d['numFailedTests']} failed, {d['numPendingTests']} skipped, of {d['numTotalTests']}; files {d['numTotalTestSuites']}")
print(f"first file start to last file end: {last - first:.0f} s; so setup, teardown and start-up: {int(wall) - (last - first):.0f} s")
print(f"sum of file durations: {sum(f[0] for f in files):.0f} s; peak connections to test databases: {peak}")
print("slowest files (s, file, tests):")
for t, name, n in files[:15]:
    print(f"  {t:7.1f}  {name}  ({n})")
PY
cat "$OUT/summary.txt" | tee -a "$GITHUB_STEP_SUMMARY"
