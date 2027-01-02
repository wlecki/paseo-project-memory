#!/usr/bin/env sh
# Runs every test suite with bun. Exits non-zero if any suite fails.
cd "$(dirname "$0")" || exit 1
status=0
for suite in main limits compaction boundaries refresh refresh-safety date-import fixes undo-record rollout provider-memory block hints secrets preview split group-store groups group-open group-access usage group-share group-block group-joined group-panel groups-screen group-e2e projectless host; do
  echo "== $suite"
  bun "$suite.ts" || status=1
done
if [ "$status" -ne 0 ]; then echo "Some suites failed."; fi
exit "$status"
