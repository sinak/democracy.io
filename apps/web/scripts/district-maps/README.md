# District maps

The House members' pages show a small map of the district and its main cities. Both are
built ahead of time, one set per Congress, and committed:

- `public/district-maps/<congress>/<state>-<district>.svg` (at-large seats and delegates are `-0`)
- `app/data/districts-<congress>.json`: main cities and counties, biggest first. A trailing
  `*` means only part of it is in the district.

The page picks the set for `LegislatorIndex.congress`, so the maps change together with the
members and the address lookups, about a day after January 3 of an odd year.

## Adding a Congress

`test/district-map.test.ts` fails about four months before a Congress we have no maps for.

1. Get the Census data (needs curl, npx and about 1 GB of disk):

   ```
   scripts/district-maps/prepare.sh /tmp/district-data \
     119=https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_cd119_500k.zip \
     120=https://www2.census.gov/geo/tiger/TIGER2026/CD/
   ```

   Use the smaller `GENZ…/cb_…_cd…_500k.zip` file once Census has published it.
2. Check which states changed on Census's
   [congressional districts page](https://www.census.gov/programs-surveys/decennial-census/about/rdo/congressional-districts.html).
   Courts change maps late: for the 120th, Census first published a Missouri map that was
   then blocked (the committed maps use the corrected one).
3. Draw them: `node scripts/district-maps/build.mjs /tmp/district-data 120`
4. Add the new file to `DISTRICTS` in `app/lib/district-map.server.ts`.

Cities are ranked by 2020 Census population inside the district, counted by block group
(about 1,400 people each), so a "part" label can be off for a city that barely crosses a line.
