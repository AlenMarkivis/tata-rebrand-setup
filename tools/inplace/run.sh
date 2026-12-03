#!/usr/bin/env bash
# One PDF, in place: recolour -> wording edits (source capitals kept) -> designer fixes -> QA.
# Needs jobs/<slug>/02-inplace/colour-map.json and design.json (see tools/inplace/design.py `list`).
# Usage: bash tools/inplace/run.sh <slug> <version, e.g. v3>
# Output: jobs/<slug>/02-inplace/<version>.pdf, QA in jobs/<slug>/02-inplace/qa/QA.md + sheet-pNN.png
set -euo pipefail
cd "$(dirname "$0")/../.."
S=$1; V=$2; J=jobs/$S; I=$J/02-inplace; PY="python -P -E"
t0=$(date +%s)
$PY tools/inplace/recolor.py "$J/00-source/source.pdf" "$I/$V-colours.pdf" "$I/colour-map.json" | tail -1
$PY tools/inplace/text_edit.py "$I/$V-colours.pdf" "$I/$V-text.pdf" "$J/approved-change-map.md"
$PY tools/inplace/design.py apply "$I/$V-text.pdf" "$I/$V.pdf" "$I/design.json"
t1=$(date +%s)
$PY tools/inplace/qa.py "$J" "$I/$V.pdf" || true
echo "build $((t1 - t0))s, QA $(( $(date +%s) - t1 ))s -> $I/$V.pdf"
