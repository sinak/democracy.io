#!/usr/bin/env bash
# Step 1 of 2 for the district maps on House members' pages (see README.md here).
# Downloads Census boundaries and population points, and writes small inputs for build.mjs.
#
# Usage: prepare.sh OUT_DIR CONGRESS=PATH_OR_URL [CONGRESS=PATH_OR_URL ...]
#   e.g. prepare.sh /tmp/district-data 119=https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_cd119_500k.zip
# Each file is a shapefile (.zip) or GeoJSON with a GEOID field: state FIPS + district,
# "00" at large, "98" delegates. A URL ending in "/" is a folder of per-state zips, which are merged:
#   120=https://www2.census.gov/geo/tiger/TIGER2026/CD/
# Needs curl, npx and about 1 GB of free disk.
set -euo pipefail
out=$1; shift
mkdir -p "$out/raw"
ms() { NODE_OPTIONS=--max-old-space-size=8192 npx --yes mapshaper@0.8.25 "$@"; }
get() { [ -s "$out/raw/$2" ] || curl -fsSL --retry 3 -o "$out/raw/$2" "$1"; }

tiger=https://www2.census.gov/geo/tiger
get $tiger/GENZ2024/shp/cb_2024_us_state_500k.zip state.zip
get $tiger/GENZ2024/shp/cb_2024_us_place_500k.zip place.zip
get $tiger/GENZ2024/shp/cb_2024_us_cousub_500k.zip cousub.zip
# 2020 counties, because the 2020 block groups use them (Connecticut has since switched to planning regions).
get $tiger/GENZ2020/shp/cb_2020_us_county_500k.zip county.zip
get https://www2.census.gov/geo/docs/reference/cenpop2020/blkgrp/CenPop2020_Mean_BG.txt bg.txt

ms -i "$out/raw/state.zip" -filter-fields GEOID,STUSPS -o "$out/states.topo.json" format=topojson quantization=1000000 force
ms -i "$out/raw/state.zip" -proj wgs84 -o "$out/raw/state.geojson" format=geojson force # -clip can't read a .zip

joins=()
for arg in "$@"; do
  congress=${arg%%=*}; src=${arg#*=}
  case $src in
    http*/)
      mkdir -p "$out/raw/cd$congress"
      files=$(curl -fsSL --retry 3 "$src" | grep -oE "tl_[0-9]{4}_[0-9]{2}_cd$congress\.zip" | sort -u)
      for f in $files; do get "$src$f" "cd$congress/$f"; done
      ms -i "$out/raw/cd$congress/"tl_*.zip combine-files -merge-layers -o "$out/raw/cd$congress.zip" format=shapefile force
      src=$out/raw/cd$congress.zip ;;
    http*) get "$src" "cd$congress.zip"; src=$out/raw/cd$congress.zip ;;
  esac
  # Clipped to the shoreline, so a coastal district looks like its land. The "ZZ" shapes are water.
  ms -i "$src" -filter '/^\d{4}$/.test(GEOID)' -proj wgs84 -clip "$out/raw/state.geojson" -filter-fields GEOID \
    -o "$out/cd$congress.topo.json" format=topojson quantization=1000000 force
  ms -i "$out/cd$congress.topo.json" -rename-fields CD$congress=GEOID -o "$out/raw/cd$congress.geojson" format=geojson force
  joins+=(-join "$out/raw/cd$congress.geojson" fields=CD$congress)
done

# One row per block group (about 1,400 people each): where its people live on average, and the
# districts, place, town and county that point is in. Good enough to rank a district's cities.
LC_ALL=C sed $'1s/^\xef\xbb\xbf//' "$out/raw/bg.txt" > "$out/raw/bg.csv"
for f in place cousub; do
  ms -i "$out/raw/$f.zip" -rename-fields ${f}_id=GEOID,${f}_name=NAME,${f}_lsad=LSAD,${f}_full=NAMELSAD -filter-fields ${f}_id,${f}_name,${f}_lsad,${f}_full -o "$out/raw/$f.geojson" format=geojson force
done
ms -i "$out/raw/bg.csv" string-fields=STATEFP,COUNTYFP,TRACTCE,BLKGRPCE \
  -points x=LONGITUDE y=LATITUDE "${joins[@]}" \
  -join "$out/raw/place.geojson" fields=place_id,place_name,place_lsad,place_full string-fields=place_id,place_lsad \
  -join "$out/raw/cousub.geojson" fields=cousub_id,cousub_name,cousub_lsad,cousub_full string-fields=cousub_id,cousub_lsad \
  -drop fields=TRACTCE,BLKGRPCE -o "$out/block-groups.csv" force
ms -i "$out/raw/county.zip" -each 'county_id=GEOID, county_name=NAMELSAD' -filter-fields county_id,county_name -o "$out/counties.csv" force
gzip -9 -f "$out/block-groups.csv"
ls -la "$out"
