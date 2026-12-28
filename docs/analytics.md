# Visit counts

Google Analytics gets the public page path and title, time in the foreground, and the referring
site, including its safe path only if the first counted view is the landing page.
The first view can include short, filtered `utm_source`, `utm_medium`,
`utm_campaign`, `utm_term` and `utm_content` values. Later views refer to the last counted page
without those tags.

Published, approved campaigns use the stored slug and page title, even after their end date.
They follow the same rules for tags and referrers as other public pages.

Pending, limited and archived campaigns appear as `/c/campaign` with the title “Campaign”,
as does the slug `campaign` itself. We send only the origin of an external referrer and discard
all UTM tags. We skip drafts, disabled campaigns and campaigns blocked by moderation, even for
the organizer.

Google also receives browser and device information and the IP address, and sets analytics cookies.
Advertising features are off.

We never send form contents, addresses, letters, account details, signed links, fragments or
other query parameters. We skip errors, private pages, report previews and embedded forms.

## How it works

After a public page opens, the browser waits for idle time and loads `/visits-frame` without
a referrer. Only this empty document's CSP allows the Google tag. Its automatic measurements
run there, away from the app's forms and navigation. The frame is same-origin, so this separation
depends on how the code behaves. The browser doesn't prevent Google's code from reading the parent.

The app sends cleaned events to the ready frame synchronously so the last interval can reach it
before removal. The frame sets the clean page details before configuring the tag and on every
view. Leaving for an uncounted page removes the frame. A blocked tag stops counting for that load.

The campaign loader decides whether to name, group or skip the page. If a campaign stops
being named, we drop its unsent events and replace its URL in referrers with `/c/campaign`.

To add a page, review its path and title for private data, update the allowlist in
`apps/web/app/lib/visits.ts` and test both allowed and rejected examples in `apps/web/test/visits.test.tsx`.
A parameterized page must return loader data. Check that its error page is skipped.

## Turning it off and testing

Remove `GA_MEASUREMENT_ID` from the production vars in `apps/web/wrangler.jsonc` and redeploy.
Staging omits it. The request origin must always match the origin of `SITE_URL`.
Any origin other than `https://democracy.io` also requires `GA_DEV=1`.

Run `npm run test --workspace apps/web -- visits` for an offline check, including the served script.
Leave `GA_DEV` unset for ordinary development. For a browser check, first intercept requests in
a fresh browser context before navigation. Fulfill the tag script with empty JavaScript and
block all other off-origin requests. Set `GA_DEV=1` in `apps/web/.dev.vars`, match `SITE_URL` to
the dev origin and run `npm run dev`. Inspect the frame's `dataLayer` on public pages and check
that the iframe disappears on `/write`. Remove the opt-in afterwards.
