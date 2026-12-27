# Link previews (OpenGraph and Twitter cards)

Every public page sends OpenGraph tags and a `summary_large_image` Twitter card, so a
link pasted into iMessage, Slack, Bluesky, X, Facebook, LinkedIn or Discord shows a
title, a description and a 1200×630 image.

## Where things live

- `apps/web/app/lib/og/meta.ts`: `socialMeta()` and `siteSocialMeta()` build the tags for a
  route's `meta()`; the image URL helpers (`campaignImagePath`, `topicImagePath`, …); the
  fixed cards for pages with no data of their own (`SITE_CARDS`).
- `apps/web/app/lib/og/cards.tsx`: the image designs, written for Satori (a subset of
  CSS: every element with more than one child needs `display: flex`, and no style may be
  `undefined`).
- `apps/web/app/lib/og/render.server.ts`: draws a card to PNG with `@cf-wasm/og`
  (Satori + resvg as WebAssembly compiled at deploy time). Newer `satori` releases
  compile WebAssembly at run time, which Workers forbid, so don't swap it in.
- `apps/web/app/routes/og.ts`: serves `/og/<kind>/<key>.png`.

| Page | Image |
| --- | --- |
| `/`, `/terms`, `/write`, `/sent`, `/embed`, `/feedback`, `/sign-in` | `/og/site/home.png` |
| `/campaigns`, `/topics`, `/legislators`, `/about`, `/embed-code`, `/assistants`, `/privacy` | `/og/site/<key>.png` |
| `/c/<slug>` | `/og/campaign/<slug>.png`: title, summary, topic, organizer, count, goal. Only once the review has approved it; until then the campaigns card |
| `/senator/…`, `/representative/…` | `/og/legislator/<bioguide>.png`: portrait, name, seat, party |
| `/reports`, `/reports/<month>` | `/og/site/reports.png` and `/og/report/<month>.png` with the approved headline and dek after release |
| `/topics/<slug>` | `/og/topic/<slug>.png`: name, people in the last 30 days |
| `/legislators/<state>` | `/og/state/<slug>.png` |
| `/u/<handle>`, `/campaigns/new` | `/og/site/campaigns.png` |

`/write`, `/sent` and `/embed` point `og:url` at `/`: their own URLs can carry signed state.

## Rules

- `/og/*` draws only things anyone can already see, and only text that has been reviewed:
  a fixed `SITE_CARDS` key, a published or closed campaign the review approved (its
  organizer only when that's the organization's name or an approved profile), a sitting
  legislator, an active topic, a state, a published report. Nobody can make it draw text of their choosing.
- Keys must be spelled exactly as our pages spell them (other spellings are 404s), so
  nobody can force fresh renders with variants of one URL.
- Counts on images are rounded down (tens under 100, then two significant figures:
  "50+", "1,200+") and hidden under 10 (`roundedCount`). The goal bar moves in 5% steps.
- Each image URL carries `?v=<hash of what it shows>`, and one rendered copy per version
  is kept in Cloudflare's cache under the canonical key. For everything but campaigns and reports, a
  stored copy for the `?v` asked for is served without a database lookup. Campaigns and reports are
  always looked up (one taken down stops showing at once) and are cached for an hour.
  Bump `OG_DESIGN` in `meta.ts` after a design change to give every image a new URL.
- A legislator card without a portrait (slow host, new member) is cached for an hour only.
- If anything fails, `/og/*` reports to Sentry (no message in the log) and redirects to
  `/og-default.png` (a copy of the home card in `public/`).
- `caches.default` stores nothing on `*.workers.dev`, so staging and PR previews draw
  every image afresh.
- Images are always light, whatever the device's theme.
- Fonts are the site's own (OFL), as WOFF files renamed `.woff.bin` so the Cloudflare
  Vite plugin imports them as bytes. Satori uses one font per name and weight, so the
  latin-ext files are registered as "Public Sans Ext" and "Source Serif 4 Ext" and listed
  second in each font stack. The fonts have no "→", so the button arrow is an SVG.
- Nothing is sent to Google Fonts: other scripts fall back to the bundled Noto Sans
  (`lib/og/assets.ts`). Up to 12 emoji per image come from Twemoji with a 3-second limit;
  one that fails is left blank instead of failing the image.
- Tags use the address the page was served from, so a PR preview's images come from
  the preview. `<link rel="canonical">` stays on https://democracy.io.

## Checking a design change

    cd apps/web
    PHOTO=portrait.jpg npx tsx --tsconfig tsconfig.cloudflare.json dev-fixtures/og-preview.tsx /tmp/og

writes every card with sample data. After deploying, check real previews with
https://www.opengraph.xyz and the Facebook Sharing Debugger (which also refreshes
Facebook's copy), or paste the link into a Bluesky, Slack or iMessage draft.
