# Embeddable send forms

Other sites can put the write-to-Congress flow on their own pages. Embedders get
their code from `/embed-code`; the terms (`/terms#embedding`) ask them to keep the
"Powered by Democracy.io" line visible.

Campaign organizers get the code on their own campaign page: right after
publishing (the "Your campaign is live" box) and in a "Put this campaign on your
website" section at the bottom of the page (`#embed`, organizer only, linked from
the organizer bar, the edit page and the account's campaign list). It shows the
default snippet (`embedSnippet` in `app/lib/embed.ts`, shared with `/embed-code`)
and links to the builder for colors and fonts.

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
  `democracy-io:navigate` when the flow moves to its next step (height first), and
  `democracy-io:scroll` with an offset when an error needs to be seen (only the host
  page can scroll a frame that grows to fit). `public/embed.js` (optional, loaded
  async by the snippet) resizes the iframe and scrolls the host page; it sends
  `democracy-io:ping` on load, which the frame answers with its height, in case
  the first report came before the script. It checks each message against the
  origin of the iframe that sent it, so it also works when self-hosted. The
  messages never carry URLs: `/write` and `/sent` URLs hold tokens.
- The snippet sets `color-scheme:light` on the iframe and the frame declares it
  too: a mismatch makes browsers paint an opaque backdrop on dark-scheme sites.
- A form set up for a legislator who left office or a removed topic shows an
  "isn't available" state rather than quietly becoming a general form; merged
  topics follow the topic they joined.
- Links that leave the flow (privacy, a campaign page, writing help's links) open
  the full site in a new tab. They carry `target="_blank"` in the markup (works
  before the script loads), and `EmbedFrame` also catches every click on a link
  that isn't a frameable page, so React Router never navigates the frame to it.
- Sends from an embed are stored with endpoint `/embed` or `/embed?c`.

## Framing and clickjacking

- `frameHeaders` (`app/lib/embed.ts`, applied in `workers/app.ts`): only `/embed`,
  `/write` and `/sent` with `embed=1` send `frame-ancestors *`. Only our own pages
  may frame the [visit counter](analytics.md) at `/visits-frame`. Every other
  response sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`, so sign-in,
  account, the assistant confirm page, admin and campaign editing can't be framed.
- Embedded pages (the root loader, /write) ignore the sign-in cookie (the cookie is also `SameSite=Lax`, so
  browsers don't send it to a cross-site frame). A framing site can never show or
  send with someone's saved details. Every embedded send needs the visitor to type
  their own name, email and address.
- The cross-site POST check still applies: the frame posts to its own origin, so
  it passes; another site can't post into the flow.
- The Feedback button is hidden in embeds (it would float over the host page).
- The snippet delegates `microphone; clipboard-write; web-share`. Without the
  microphone, the voice-note button hides itself; if sharing and copying are both
  blocked, the receipt shows the link to copy by hand.
- Known limit: a hostile embedder could still cover or relabel the final Send
  button. Every send needs the visitor to type their own name, email and address
  first, and the same sends are already possible by posting to /write directly.
  If that ever matters more, the options are an allow-list of framing origins or
  a final confirmation step on a top-level Democracy.io page.

## Testing locally

`npm run build && npx vite preview --port 4173`, with the mock services, then
serve a host page from another origin (for example `python3 -m http.server 8080
--bind 127.0.0.1`) that contains the snippet from `/embed-code` pointing at
`http://localhost:4173`. `localhost` and `127.0.0.1` are different sites, so
this exercises the real cross-site behavior.

## After sending

The frame posts `{ type: "democracy-io:sent", slug: "your-campaign" }` after
all CAPTCHA steps finish and at least one letter is delivered, queued or held.
The slug is `null` outside campaigns. No sender details or receipt URLs leave
the frame. Reloading a receipt can repeat the event. It doesn't prove delivery.

To navigate your own page, give the iframe `id="dio-form"` and place this
script below it. Set your campaign slug and choose a fixed destination on your site.
Check both the sending window and its origin.

```html
<script>
window.addEventListener("message", (event) => {
  const frame = document.getElementById("dio-form");
  if (!frame || event.source !== frame.contentWindow ||
      event.origin !== new URL(frame.src).origin) return;
  if (event.data?.type === "democracy-io:sent" && event.data.slug === "your-campaign") {
    window.location.assign("/thank-you");
  }
});
</script>
```
