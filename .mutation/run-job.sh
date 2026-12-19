#!/bin/bash
# THROWAWAY: one mutation, in one mode, in one CI job. Never merged.
#   kind: source (a code mutation) or guard (INV-A's database guards dropped)
#   mode: before (main's harness, one database, serial)
#         after  (the split: four workers, the target beside heavy concurrency files)
set -u
KIND=$1; ID=$2; MODE=$3
M=$GITHUB_WORKSPACE/.mutation
OUT=$GITHUB_WORKSPACE/mutation-out; mkdir -p "$OUT"
cd "$GITHUB_WORKSPACE"
if [ "$MODE" = before ]; then
  git checkout 72f01f365c84e90ab21eb066835a415f794bdd48 -- \
    apps/api/test/global-setup-db.ts apps/api/test/test-env.ts apps/api/vitest.integration.config.mts
fi
cd apps/api
LOAD="test/integration/subscription-endings.spec.ts test/integration/listing-fee-chargebacks.spec.ts test/integration/stay-inventory.spec.ts"
without() { for f in $LOAD; do case " $* " in *" $f "*) ;; *) printf '%s ' "$f";; esac; done; }

if [ "$KIND" = guard ]; then
  SQL=$(awk -F'\t' -v id="$ID" '$1 == id { print $2 }' "$M/guards.tsv")
  cp "$M/drop-guards.ts" test/zz-mutation-drop-guards.ts
  cp "$M/vitest.mutation.config.mts" vitest.mutation.config.mts
  TARGETS="test/integration/reservation-inventory.spec.ts test/integration/stay-inventory.spec.ts"
  CONFIG=vitest.mutation.config.mts; FILTER=.; TARGET='(reservation|stay)-inventory'
  export PMTP_MUTATION_SQL="$SQL" PMTP_MUTATION_LOG="$OUT/guards-left.txt"
  if [ "$MODE" = before ]; then RUN="$TARGETS"; ARGS=(); else RUN="$TARGETS $(without $TARGETS)"; ARGS=(); fi
else
  LINE=$(awk -F'\t' -v id="$ID" '$1 == id' "$M/source.tsv" "$M/s00.tsv")
  IFS=$'\t' read -r _ FILE OLD NEW CONFIG SPEC FILTER <<< "$LINE"
  TARGET=$(echo "$SPEC" | sed -E 's#test/integration/([^ ]+)\.spec\.ts#\1#g; s/ /|/g')
  if [ "$ID" != S00-nothing ]; then
    python3 "$M/mutate.py" apply "$FILE" "$OLD" "$NEW" || { echo "NOT APPLIED" > "$OUT/summary.txt"; exit 0; }
    git diff --stat > "$OUT/mutation.diff"; git diff >> "$OUT/mutation.diff"
  fi
  if [ "$MODE" = before ]; then RUN="$SPEC"; ARGS=(-t "$FILTER"); else RUN="$SPEC $(without $SPEC)"; ARGS=(); fi
fi

export INTEGRATION_WORKERS=4
start=$(date +%s)
npx vitest run -c "$CONFIG" $RUN "${ARGS[@]}" --reporter=default --reporter=json \
  --outputFile.json="$OUT/report.json" > "$OUT/vitest.log" 2>&1
code=$?
end=$(date +%s)
{
  echo "$KIND $ID $MODE: vitest exit $code, $((end - start)) s"
  echo "files run: $RUN"
  [ -f "$OUT/guards-left.txt" ] && { echo "guards left in each database:"; cat "$OUT/guards-left.txt"; }
  python3 "$M/tally.py" "$OUT/report.json" "$TARGET" "$FILTER"
} > "$OUT/summary.txt"
cat "$OUT/summary.txt" >> "$GITHUB_STEP_SUMMARY"
cat "$OUT/summary.txt"
