#!/bin/sh
# Downloads the Inclement Emerald source files the data scripts read, into data-source/inclement/ (git-ignored).
# Pinned to BuffelSaft/pokeemerald master = v1.13 + a README commit.
set -eu
COMMIT=93e96730fb3c771f7f08f9623ae36f0643c52d3d
BASE="https://raw.githubusercontent.com/BuffelSaft/pokeemerald/$COMMIT"
cd "$(dirname "$0")/.."
OUT=data-source/inclement
fetch() { mkdir -p "$OUT/$(dirname "$1")" && curl -sSfL --retry 3 "$BASE/$1" -o "$OUT/$1"; }
while read -r f; do
  [ -z "$f" ] && continue
  fetch "$f"
done < scripts/inclement-source-files.txt

# Maps (about 6 MB of text): every map's events and scripts, and each layout's block grid, for the trainers' walking order.
fetch data/maps/map_groups.json
fetch data/layouts/layouts.json
node -e '
const fs = require("fs"), out = process.argv[1];
const g = JSON.parse(fs.readFileSync(out + "/data/maps/map_groups.json", "utf8"));
const l = JSON.parse(fs.readFileSync(out + "/data/layouts/layouts.json", "utf8"));
const files = [];
for (const grp of g.group_order) for (const m of g[grp]) files.push(`data/maps/${m}/map.json`, `data/maps/${m}/scripts.inc`);
for (const x of l.layouts) if (x.blockdata_filepath) files.push(x.blockdata_filepath);
console.log(files.join("\n"));
' "$OUT" > "$OUT/map-files.txt"
export OUT BASE
# Some maps (secret bases) have no scripts.inc of their own: a missing one is skipped.
xargs -P 16 -n 1 sh -c 'mkdir -p "$OUT/$(dirname "$0")" && { curl -sfL --retry 3 "$BASE/$0" -o "$OUT/$0" || case "$0" in */scripts.inc) ;; *) echo "failed: $0" >&2; exit 1;; esac; }' < "$OUT/map-files.txt"
echo "$COMMIT" > "$OUT/COMMIT"
