# Embeddable send forms

Other sites can put the write-to-Congress flow on their own pages. Embedders get
their code from `/embed-code`; the terms (`/terms#embedding`) ask them to keep the
"Powered by Democracy.io" line visible.

## How it works

- `/embed` is the first step: an address form, about anything, one campaign
  (`?c=slug`), one legislator (`?to=BIOGUIDE`) or one topic (`?topic=slug`).
  Its action is the same address step as the home page (`app/lib/address-step.server.ts`).
- The rest of the flow is the normal `/write` and `/sent`. A page is "embedded"
  when its URL has `embed=1`; it then renders inside `EmbedFrame`
  (`app/components/embed.tsx`) instead of the site header and footer.
- Style options ride along in the query string and every in-flow link and
  redirect keeps them (`withEmbed`, `embedStartHref` in `app/lib/embed.ts`):
  - `accent=RRGGBB`: button, progress and link color. `accentColors` keeps every
    text pair at WCAG AA (dark text on light colors, darker shades for links).
  - `font=site|system|sans|serif`
  - `bg=white|transparent` (transparent: the card gets its own border, and the
    Powered-by line sits on a white pill so it stays readable on dark pages)
  - `compact=1`: smaller heading, no intro or progress steps.
- `EmbedFrame` posts `democracy-io:height` to the parent as the content changes,
  and `democracy-io:navigate` when the flow moves to its next step. `public/embed.js`
  (optional, loaded by the snippet) resizes the iframe and scrolls it back into
  view. The messages never carry URLs: `/write` and `/sent` URLs hold tokens.
- Links that leave the flow (privacy, a campaign page, writing help's links) open
  the full site in a new tab: `EmbedFrame` catches clicks on any link that isn't
  a frameable page.
- Sends from an embed are stored with endpoint `/embed` or `/embed?c`.

## Framing and clickjacking

- `frameHeaders` (`app/lib/embed.ts`, applied in `workers/app.ts`): only `/embed`,
  `/write` and `/sent` with `embed=1` send `frame-ancestors *`. Every other
  response sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`, so sign-in,
  account, the assistant confirm page, admin and campaign editing can't be framed.
- Embedded pages ignore the sign-in cookie (the cookie is also `SameSite=Lax`, so
  browsers don't send it to a cross-site frame). A framing site can never show or
  send with someone's saved details. Every embedded send needs the visitor to type
  their own name, email and address.
- The cross-site POST check still applies: the frame posts to its own origin, so
  it passes; another site can't post into the flow.
- The Feedback button is hidden in embeds (it would float over the host page).
- The microphone needs `allow="microphone"` on the iframe (in the snippet). Without
  it, the voice-note button hides itself.

## Testing locally

`npm run build && npx vite preview --port 4173`, with the mock services, then
serve a host page from another origin (for example `python3 -m http.server 8080
--bind 127.0.0.1`) that contains the snippet from `/embed-code` pointing at
`http://localhost:4173`. `localhost` and `127.0.0.1` are different sites, so
this exercises the real cross-site behavior.
