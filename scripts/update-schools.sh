#!/usr/bin/env bash
# Brings every school's database up to date with supabase/migrations, one after another.
# Stops at the first failure so the rest stay untouched; run it again once that is fixed.
#
# schools.private (never committed) has one line per school:  greenfield=postgresql://...
# The address is in the school's Supabase dashboard, under Connect.
# Usage: scripts/update-schools.sh [--dry-run]
set -euo pipefail
cd "$(dirname "$0")/.."
list=${SCHOOLS_FILE:-schools.private}
[[ -f $list ]] || { echo "No $list file. See docs/schools.md."; exit 1; }
while IFS= read -r line <&3 || [[ -n $line ]]; do
  [[ -z $line || $line == \#* ]] && continue
  echo "== ${line%%=*}"
  npx --yes supabase@3 db push --yes --remote="${line#*=}" "$@" || { echo "Stopped: ${line%%=*} was not updated, nor any school after it."; exit 1; }
done 3< "$list"
echo "Every school is up to date."
