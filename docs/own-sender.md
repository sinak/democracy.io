# Own sender

The sender runs at `https://sender.democracy.io`. Its first office is Lisa Murkowski
(M001153). Adding a YAML alone does not change where a letter goes.

Most letters go through our fixed-IP relay to Action Network's Phantom. For the
few Senate websites Phantom can't fill, `apps/sender` uses Playwright and a
local copy of the office's contact-congress YAML to fill the official form.
It shares the form steps in `packages/form-filler` with the local checker.

## Which service gets a letter

The Worker reads [own-sender-offices.json](../packages/core/src/own-sender-offices.json).
Each listed bioguide ID uses our sender for both lookups and fills. Every other
office uses the relay. The no-form list still blocks delivery. Only Phantom's
reCAPTCHA offices can get the assumed Action Network handoff (`queued_an`).

There is no fallback between services. Each POST uses the relay signing scheme
(`signRelayRequest`, `x-dio-timestamp`, `x-dio-signature`) with the destination's
own secret. Without both `SENDER_URL` and `SENDER_SECRET` a listed office gets
`Sender is not configured.` Waiting won't fix it. Staging gets neither setting
and cannot send to Congress through our sender.

- `POST /retrieve-form-elements` takes `bio_ids` and returns a map of offices
  to `required_actions`. An omitted office has no YAML and is unavailable.
  For a mixed selection, the Worker asks both services in parallel. Each can
  get a second try for a temporary failure or a bad form. A failure on one
  side leaves the other side's forms intact. A recent D1 copy can fill a gap
  only for the same service. In `office_forms`, `"source":"sender"` marks our
  forms and unmarked forms belong to Phantom.
- `POST /fill-out-form` takes `bio_id`, `fields`, `campaign_tag` and
  `submission_id`. The last field is the UUID of the office's
  `message_submissions` row. Only our sender gets it. The Worker waits up to
  95 seconds for a fill.
- Our sender has no CAPTCHA endpoint. If an office switches while someone
  has a pending CAPTCHA, the Worker ends that attempt without sending an answer.

## Outcomes

A fill returns HTTP 200 with `status: success` or `status: error` and a message.
Only a confirmed success counts as delivered.

| Answer | What the Worker does |
| --- | --- |
| `success` | Records success. A successful held probe also releases the office's other letters. |
| `An error has occurred while filling out the remote form` | Nothing was submitted. Keep the encrypted letter for another try when holds are enabled. TEST letters are never held. |
| `submitted_unconfirmed` | A submit happened or may have happened. Record `delivery_status = 'error'` and `delivery_error = 'submitted_unconfirmed'`. Never retry, hold or count it as delivered. The receipt and copy explain how to call and check. A held resend ends immediately and schedules one outcome email. Other letters stay put. |
| `captcha_required` | Stopped before submit. End the send. A held resend ends with the existing CAPTCHA email. |
| `bot_wall` | Stopped before submit. Record a final error on the first send. |
| `Missing parameters ($TOPIC, $PHONE).` | Nothing was touched. If the topic was missing, look up the form and try once with a topic and the same ID. A temporary lookup failure can wait in the queue. Other missing fields leave an error. |
| `over_limit ($MESSAGE)` | Nothing was submitted. Record an error. Never shorten a letter to fit. |
| `no_form_definition` | Record an error. Check that the deployed sender has the YAML for this ID. |
| HTTP 503 `{"error":"busy"}` | The queue is full, the wait would be too long, or shutdown has started. No form was touched. Retry through the delivery queue, as for a network timeout or other 5xx. |
| HTTP 401, 400, 413 or 404 | Bad signature, malformed request, oversized body or unknown route. No automatic delivery queue retry. Check the secret, request and URL. |
| `GET /health` | HTTP 200 with `{"status":"ok"}`, or 503 during shutdown. The site's health page reports sender availability separately. |

A letter already on hold keeps its retry schedule after an ordinary form
failure. If our sender is unavailable, the hold waits an hour without using
a form attempt. If an outcome email fails, only the email is retried.

Success means the YAML's success text shows after the submit and wasn't on the page
before it. Some pages always show that text (Murkowski's says "Thank you for
sharing your views"). There, the YAML's last step must be a `find` for an element
that only exists once the form is accepted, and the text must be inside it.
Without such a step every letter to that office ends as `submitted_unconfirmed`.

## How the journal prevents duplicate letters

For both delivery services, the Worker checks a fingerprint in D1 before
contacting each office. It lasts an hour or until the letter leaves the
queue and any active hold, whichever is later. Pressing Send again reuses the first
submission ID and outcome unless delivery definitely failed. The Worker
keeps recording the result for up to 30 seconds after a disconnect.

A timeout can happen after the office receives a letter. A queue can also
deliver a job twice. The sender keeps a persistent journal keyed by
`submission_id`. It records the possible submit before taking that step.
A repeat can return a recorded success or an unconfirmed result without
submitting again. A pre-submit failure leaves room to try again with the
same ID, including after a missing topic or a held-letter form fix.

Keep the journal volume across upgrades and restarts. **Losing the volume
loses duplicate protection for letters in flight.** Stop retries and check
the affected submissions before resuming if the volume is lost. A changed
letter or a repeat after the hour gets a new ID and can still produce
a duplicate.

## Add or update an office

1. Copy the current contact-congress YAML for that bioguide ID into
   `apps/sender/members/`. Review the office URL, field names, topic values,
   length limits, submit step and confirmation check.
2. Dry run the form without submitting. Check the filled fields and where
   the run stops. Then use `apps/form-check/src/send-test.mjs` for **one**
   authorized TEST letter, clearly marked `TEST - please ignore`. Check the
   result. If confirmation is missing, investigate before doing anything else.
3. Deploy the **sender first**. Check its health and signed form lookup for
   this office. Confirm production has both sender settings.
4. Add the ID once, in sorted order, to `packages/core/src/own-sender-offices.json`.
   Remove any obsolete no-form or Phantom reCAPTCHA entry for it. Run the
   core and web tests and deploy the web app. Watch the office in `/admin/sends`.

The YAMLs are local copies. Compare them with contact-congress when upstream
changes or an office starts failing. Check for new topic values, shorter
limits, CAPTCHA steps and changes to the confirmation page. Repeat the dry
run and review before deploying a fix. Updating upstream alone won't change
the running sender.

## Deploy the service

The sender runs on its own droplet, `democracy-io-sender` ($24 a month). The relay
stays on its existing droplet. The deployment files live in `apps/sender/deploy/`.
For a code or YAML change, only step 4's `push.sh` is needed.

1. Create the sender droplet and install Docker, Compose and nftables. Use the supplied seccomp
   profile for Chromium. On Ubuntu 24.04 the deployment requires
   `kernel.apparmor_restrict_unprivileged_userns=0`. This changes a host-wide
   restriction. Review it on the droplet before persisting it in
   `/etc/sysctl.d/`. Keep Chromium's sandbox enabled.
2. Create `apps/sender/deploy/sender.env` with a fresh random `SENDER_SECRET` of at least 32 characters.
   Set the same value in the GitHub Actions secret `SENDER_SECRET_PRODUCTION`.
   Keep it separate from the relay key. Keep the environment file and tunnel
   credentials out of git.
3. Set up a Cloudflare Tunnel for `https://sender.democracy.io` to the sender
   on the droplet. Use a separate hostname and tunnel configuration from
   the relay. Keep the service port private. The `cloudflared` login on Sina's
   Mac belongs to another zone, so skip `tunnel route dns`. In the
   `democracy.io` zone, add a proxied CNAME from `sender` to
   `<tunnel id>.cfargotunnel.com` by hand or with the `cf` CLI.
4. From the repo root, run `apps/sender/deploy/push.sh root@<new droplet>`.
   Preserve the journal volume. Check the service logs, the tunnel and
   `https://sender.democracy.io/health`. Set the Actions variable `SENDER_URL`
   to `https://sender.democracy.io`. The [production workflow](production.md)
   runs from the copy of `.github/workflows/deploy-production.yml` on `master`.
   That copy needs the `SENDER_URL` and `SENDER_SECRET` lines too before
   either setting reaches the Worker. The workflow does not deploy the sender.
5. Monitor the sender endpoint directly. The site's `/health` checks the
   sender alongside D1 and the relay, but sender downtime alone leaves
   the site's status and HTTP code unchanged.

## Sender firewall

The sender and cloudflared share the IPv4 bridge `dio-sender0`. They can
reach each other and the public internet, including the public DNS servers.
The firewall blocks new connections from that bridge to the droplet on any
address, to private and link-local networks, and to the metadata service.

`push.sh` loads the rules on every deploy. A systemd drop-in loads them each
time Docker starts, and Docker won't start if they fail to load. Another puts
them back when `nftables.service` starts, reloads or stops, because Ubuntu's
default config flushes every rule. If you run `nft flush ruleset` yourself,
restart Docker straight after. Check with `nft list table inet dio_sender`.

The deploy starts the sender alone and checks its `/health`, public DNS and
HTTPS, and that metadata on port 80 and the bridge gateway on port 22 don't
answer. Only then does it start the tunnel. If a check fails, it stops both
containers and keeps the journal. Last, it checks `/health` through the
public address.

## Logs and privacy

Use the sender's Compose logs and `/admin/sends` to check office IDs, timings
and outcome codes. Never log names, email addresses, street addresses, phone
numbers, letter text, request bodies, filled pages or screenshots. Keep
secrets out of logs. Treat the journal as private operational data. The
Worker seals held letters with the session secret and removes our sender's
holds after the outcome email goes out. Phantom batch copies are checked
separately for up to three days. Our sender's deliveries cannot serve as
controls for those checks.

## Roll back an office

Remove the office from the list and redeploy the web app. New letters go
through Phantom. Queued retries and held letters that used our sender stay
with it, even for an office on Phantom's reCAPTCHA list. Only our sender
can check its journal for an earlier attempt.

Keep the sender running with its settings, the office's YAML and the journal
volume until those letters finish. Never replay them through Phantom.
Letters tried only through Phantom can still switch to our sender if you
add the office again.
