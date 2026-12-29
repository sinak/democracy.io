# democracy.io revamp: scope (draft for review, v2)

Status: draft, nothing built yet. Mockups (9 screens): https://claude.ai/artifact/UMq5h6orN6otRfAiGRXQ9D

## Principles

1. **Don't break what works.** The homepage stays dead simple: enter your address, write to your legislators. Everything else is an opt-in layer.
2. **Guests first.** Anyone can send without an account. Accounts only save time (stored details, history, profiles).
3. **A Socratic editor, not a ghostwriter.** No "generate my email" button. AI asks questions and helps people tighten their own words, so offices keep hearing real voices.
4. **Bridge, don't inflame.** Features nudge toward persuasion and common ground. The site itself takes no political side.
5. **Keep little data and hide most of it.** Profiles are private by default. Contact details are never public. Logs don't hold personal data.
6. **Look:** keep the current orange-to-pink gradient (`#f85628` → `#F93469`). Use a slightly deeper version (`#D23C17` → `#D61F55`) behind white button text so it passes contrast.

## Phase 1 (this build)

| Area | What ships |
|---|---|
| Core flow | Address → legislators → write → send, redesigned. Guest sending, with "save my details" as an optional checkbox. Topic suggested automatically; each office's required topic field filled in. |
| Socratic editor | "Find your words" panel: type a messy vent or record a voice note, answer 2–3 grounding questions ("How does this affect you locally?", "What exactly do you want them to do?", "What compromise would you accept?"), then the message is written straight into the Message box, which pulses and types it in so the eye goes there: their words with tightening edits made, and for a short note (not on campaigns) a fuller AI version that adds background but nothing about the person. No change list and no extra button (Sina, 2026-12-09/10: "just make the changes", "we should just write the fuller message"); one button switches back to their own words. Notes and voice notes aren't stored. Runs on OpenRouter. |
| Use your own AI | "Copy a prompt for my AI": a prompt holding the legislators, topic, length limits and an instruction to interview rather than ghostwrite. The person pastes the result back. |
| MCP server | A remote MCP server so Claude and other assistants can find legislators, read campaigns and prepare a message. Every send needs a human click on an emailed confirmation link, so assistants can't mass-send. Rate-limited per email and IP. |
| Campaigns | Create (title, topic, recipients, page text, letter). Join: "send as written" or "add my story" (Socratic, saved facts). Opt-in public letters, goal and counter, share card, opt-in organizer updates, review before Trending. **Versioned letters:** small edits (typos, a sentence) keep the version; bigger rewrites publish a new version with its own campaign ID sent to Congress. The page URL and totals carry across versions. |
| Accounts (optional) | Email sign-in link. Saved contact details, address and "about you" facts. Message history, my campaigns. |
| Profiles | Private by default. "Public with what I choose" or fully public: topics, campaigns, letters marked public. Never address, email or phone. |
| Topics & trending | Congress's ~32 policy areas plus specific issues (e.g. "Military involvement in Iran") suggested by AI and merged by an admin. Trending = most messages in 7 days, with a minimum count and moderation. |
| SEO pages | One page per legislator (~535), e.g. `/senator/adam-schiff`, server-rendered: contact form, offices and phones, what constituents write about (aggregate), active campaigns in the state, FAQ with schema.org markup, sitemap. |
| Privacy | Privacy policy and terms. Data export and account deletion. Stop logging emails and addresses (the current logs hold ~10k emails). |

## Phase 2

- **Reply tracker.** Opt-in private reply address per message. Replies are logged with the message, and AI labels each one "took a position", "generic reply" or "no reply". Optional sharing (anonymized) to a public, searchable archive of what legislators tell constituents.
- **Accountability ping-backs.** At most one follow-up per message, sent when a related bill gets a vote, comparing the vote to what the office told you. Needs bill matching via the Congress.gov API.
- **"About this legislator" sidebar.** Committees, recent related votes, and two optional tabs: "How to persuade this legislator" and "Steelman the other side". Sourced and neutral.
- **Phone calls.** A call script plus a patch-through to the office.
- **Organizer updates** by email, opt-in only.

## Phase 3

- **District consensus mapping (Pol.is-style).** After sending, people vote agree/disagree/pass on short statements about the topic. Clustering surfaces statements that groups agree on across divides, by district. No party sign-up: groups come from voting patterns. Needs enough participants per district, so start at state level. Show only aggregates above a minimum count.
- **Cross-partisan co-signed letters.** One letter per consensus statement, with the number of co-signers in the district. Constraint: office web forms take one constituent per submission. Delivery is either one message per co-signer with a shared text and count line, or one letter through CWC if Action Network supports that. To confirm with Jason.

## Hosting

The idea of "the server just forwards requests" works. Recommendation:

- **App on Cloudflare Workers:** pages, API, MCP server. Server rendering for the SEO pages, preview deploys, and almost no ops. React Router 7 (framework mode) runs well on Workers and lets us reuse the existing React components. Next.js through OpenNext also works, but is heavier.
- **A small relay on a fixed-IP droplet** for the one thing that needs it: Action Network only accepts allowlisted IPs, and Workers' outgoing IPs change.
  - The relay only forwards to Phantom (`52.1.30.228:8293`).
  - It accepts signed requests from our Worker only.
  - It can run on a $6 droplet, or stay on the current one.
- **Delivery through Cloudflare Queues**, so sends retry if Phantom is briefly down, which happens.
- **Database: Cloudflare D1** (decided 2026-12-04, replacing Supabase). The ~75k existing message records and campaigns are imported once at cutover; Supabase is then shut down.
- **Sign-in: Better Auth**, an open-source library running in the Worker with accounts stored in D1 (email sign-in links, sessions, account deletion).
- **Email: Cloudflare Email Sending** for sign-in links, message copies and digests (replaces Brevo).
- **Porting cost:** the Express backend is ~2k lines. Routes port to Hono or React Router loaders/actions. Most dependencies are fine on Workers.

## Data model (sketch, D1/SQLite)

- `profiles`: user id, display name, visibility, show flags
- `saved_details`: private; row-level security
- `about_facts`
- `message_submissions` (existing): add nullable `user_id`, `campaign_id`, `letter_version_id`, `is_public`, `issue_id`, `delivered_at`. The Worker records `delivered_at` when the sending service answers with success. Earlier rows and batch confirmations have no known delivery time.
- `send_claims` keeps a keyed fingerprint of the office, sender, street without unit, ZIP, subject and signed letter alongside the submission ID and expiry. Repeat sends share the result for an hour and while the letter is queued or held for another try. Hourly cleanup deletes expired claims.
- `held_letters` keeps an encrypted copy of the letter and contact details for another try after a form rejection or an outage. We stop sending after 14 days. Cancellation deletes the copy immediately. For ordinary holds we delete it after the outcome email, allowing three days to retry a failed email.
- A batch handoff moves the copy to `watching` for up to three days. A batch office asking for a CAPTCHA can first keep a sealed copy for the six-hour receipt. The hourly job calls the signed relay endpoint `POST /letter-status` for up to 100 copies, starting with those checked least recently. Every letter has its own random tag, including campaign letters. A success for the office confirms delivery and deletes the copy.
- After 24 hours without a recorded success, the Worker checks the ten latest direct Senate deliveries through Phantom strictly before the first possible batch. At least two must still be on record before we offer a resend. A delivery after handoff can count because the letter has to wait for a batch. Batch windows start 45 minutes before each six-hour mark in UTC and end 75 minutes after it. The cutoff is the first try itself during a window, or the next window’s start otherwise. Every try of a held letter keeps its tag, so a later one doesn't move it. A resend the sender asked for has a new tag and counts from its own handoff. Only letters submitted within six days before the cutoff are eligible. The `offered` copy can be queued once by POST from the emailed link. Only a hash of its random token is stored. The new handoff starts three more days under a fresh tag. A second loss moves to `missing` for a final email with office contact details. Failed notices retry hourly within the same deadline. Cancellation and account deletion remove the copy immediately. Neither recalls a handoff.
- Expiry leaves unconfirmed submissions at `queued_an`. The previous Worker ignores batch states for retries and email, but its expiry backstop runs seven days late. Keep the hourly expiry sweep running if rolling back.
- On `/fill-out-form`, retry relay and Phantom 5xx errors through the queue, then hold. A failed connection (such as a relay 502 with `ECONNREFUSED` or a tunnel 530) allows hourly retries without counting a try. Other 5xx answers count toward the office's backoff. A relay `TIMEOUT` or Worker fetch timeout may follow submission. Record `submitted_unconfirmed` and never resend. TEST letters and offices without forms are excluded from holds.
- `campaigns`: page text, topic, recipients setting, goal, status
- `campaign_letter_versions`: campaign id, version number, letter text, `cwc_campaign_uuid`, created at, minor/major
- `issues`, linked to Congress policy areas
- `campaign_followers`: opt-in organizer updates
- Later: `reply_addresses`, `replies`, `bill_links`, `consensus_statements`, `consensus_votes`, `cosignatures`

## Sohail's `sohail/campaigns` branch

Reviewed 2026-12-04 (independent read of the code; tests not run). It was generated by Codex in an offline sandbox, which is why real libraries were replaced with hand-written stand-ins.

Verdict: start a fresh branch from `origin/master` with real npm packages, and carry over:

- **Backend sign-in check** (`auth.ts`): correct token verification. Remove the hard-coded admin emails.
- **App and campaign code:** the testable app setup (`createApp`) and the campaign service/repository structure. Its ownership checks are correct, and its backend API tests are real.
- **Frontend:** `AuthContext`, route guards, and the public campaign page layout.

Redesign:

- **Campaign rules:** editing is blocked entirely, and publishing archives the organizer's other campaigns.
- **URLs:** campaigns sit at the root (`/:slug`); move them to `/c/:slug`.
- **Moderation:** "disable" doesn't hide anything.
- **Campaign ID:** it comes from the browser; set it on the server.
- **Limits:** no server-side input limits or rate limits.
- **Sign-in:** the stand-in Supabase client has no token refresh.
- **Tests:** frontend tests run against fake libraries.

Live database: row-level security is on for all three tables, with no access policies, so they can't be read with the public keys.

## Decisions (Sina, 2026-12-04)

1. **Hosting:** Cloudflare Workers, plus a small fixed-IP relay for Action Network.
2. **Frontend:** React Router 7 on Workers.
3. **Starting point:** fresh branch from `origin/master`, reusing the good parts of Sohail's branch.
4. **Campaign versions:** the organizer chooses minor or major, with a suggestion based on how much text changed. Edits that change what the letter asks for are always major.
5. **MCP:** in phase 1.
6. **Moderation is done by AI, not by Sina.** The site should run as autonomously as possible:
   - On publish, a model checks each campaign, public letter and profile text against a written policy: spam, threats, harassment, doxxing, impersonation, scams, illegal content.
   - **Approve:** the item can reach Trending once it has a minimum number of senders.
   - **Limit:** it stays live but out of Trending and search.
   - **Block:** the author is told why and can appeal, which triggers a second, stronger model's review.
   - User reports trigger a re-review. Credible threats are taken down automatically.
   - Sina gets a weekly digest and no required review queue.
7. **Profile visibility is chosen at sign-up.** People pick private, "public with what I choose" or fully public as a required step, with no preselected option. They can change it later.
