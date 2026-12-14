#!/bin/sh
# Downloads the Inclement Emerald source files the data scripts read, into data-source/inclement/ (git-ignored).
# Pinned to BuffelSaft/pokeemerald master = v1.13 + a README commit.
set -eu
COMMIT=93e96730fb3c771f7f08f9623ae36f0643c52d3d
cd "$(dirname "$0")/.."
OUT=data-source/inclement
while read -r f; do
  [ -z "$f" ] && continue
  mkdir -p "$OUT/$(dirname "$f")"
  curl -sSfL "https://raw.githubusercontent.com/BuffelSaft/pokeemerald/$COMMIT/$f" -o "$OUT/$f"
done < scripts/inclement-source-files.txt
echo "$COMMIT" > "$OUT/COMMIT"
