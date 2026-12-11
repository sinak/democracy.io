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
| `/`, `/terms`, `/write`, `/sent`, `/embed` | `/og/site/home.png` |
| `/campaigns`, `/topics`, `/legislators`, `/about`, `/embed-code`, `/assistants`, `/privacy` | `/og/site/<key>.png` |
| `/c/<slug>` | `/og/campaign/<slug>.png`: title, summary, topic, organizer, count, goal |
| `/senator/…`, `/representative/…` | `/og/legislator/<bioguide>.png`: portrait, name, seat, party |
| `/topics/<slug>` | `/og/topic/<slug>.png`: name, people in the last 30 days |
| `/legislators/<state>` | `/og/state/<slug>.png` |
| `/u/<handle>` | `/og/site/campaigns.png` |

`/write`, `/sent` and `/embed` point `og:url` at `/`: their own URLs can carry signed state.

## Rules

- `/og/*` draws only things anyone can already see: a fixed `SITE_CARDS` key, a campaign
  whose page is public (not a draft, not disabled, not blocked), a sitting legislator, an
  active topic, a state. Nobody can make it draw text of their choosing.
- Counts on images are rounded down to two significant figures ("1,200+") and hidden
  under 10 (`roundedCount`), so they never show more than the page does.
- Each image URL carries `?v=<hash of what it shows>`. The Worker ignores `?v`, works out
  the current version itself, and keeps one rendered copy per version in Cloudflare's
  cache. The `?v` only tells Facebook, Slack and others that the picture changed. Bump
  `OG_DESIGN` in `meta.ts` after a design change to give every image a new URL.
- If drawing fails, `/og/*` reports to Sentry and redirects to `/og-default.png` (a copy
  of the home card in `public/`).
- Images are always light, whatever the device's theme.
- Fonts are the site's own (OFL), as WOFF files renamed `.woff.bin` so the Cloudflare
  Vite plugin imports them as bytes. Text in other scripts and emoji are fetched when
  needed (Google Fonts, Twemoji).
- Tags use the address the page was served from, so a PR preview's images come from
  the preview. `<link rel="canonical">` stays on https://democracy.io.

## Checking a design change

    cd apps/web
    PHOTO=portrait.jpg npx tsx --tsconfig tsconfig.cloudflare.json dev-fixtures/og-preview.tsx /tmp/og

writes every card with sample data. After deploying, check real previews with
https://www.opengraph.xyz and the Facebook Sharing Debugger (which also refreshes
Facebook's copy), or paste the link into a Bluesky, Slack or iMessage draft.
