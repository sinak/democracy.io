import { Link } from "react-router";
import { ProsePage } from "~/components/prose";
import { HOLD_DAYS } from "~/lib/constants";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";
import type { Route } from "./+types/privacy";

export function meta({ matches }: Route.MetaArgs) {
  const description = "What Democracy.io collects, why, and how to export or delete it.";
  return [
    { title: "Privacy policy · Democracy.io" },
    { name: "description", content: description },
    ...siteSocialMeta("privacy", { origin: siteOrigin(matches), path: "/privacy", title: "Democracy.io privacy policy", description }),
  ];
}

export default function Privacy() {
  return (
    <ProsePage title="Privacy policy" updated="December 29, 2026">
      <p>Democracy.io helps you write to your members of Congress. We keep as little about you as we can. We never sell it, and we share it only as described below.</p>

      <h2>What happens when you send a message</h2>
      <ul>
        <li>
          As you type your street address, what you've typed so far is sent to HERE, an address search service, to suggest
          matching addresses. So that nearby addresses come first, we also send your rough area (to within about 10 km, estimated from
          your IP address), but never the IP address itself. HERE's own <a href="https://legal.here.com/privacy">privacy policy</a> covers what it receives.
        </li>
        <li>
          Your address is checked with Smarty, an address verification service, and then looked up in the U.S. Census Bureau's public geocoder
          to find your congressional district. Neither gets your name, email or message.
        </li>
        <li>
          Most letters go to the office's official form through Action Network's delivery service, Phantom. For Senate offices
          Phantom can't reach, our own sender may fill in the official form instead. Either way, the office gets the details
          it needs, including your name, address, email, phone number (if you give one) and message.
        </li>
        <li>
          To avoid sending a letter twice, our sender records only a random message ID, the office, the time and whether the
          letter was submitted. It keeps no name, contact details or message text. Each time the sender starts, it deletes
          records older than 90 days.
        </li>
        <li>
          So that pressing Send again doesn't deliver the same letter twice, we make a one-way fingerprint of each letter from
          the office, your name, email, street address, subject and message. It can't be turned back into those details. We keep
          the fingerprint and a random message ID for an hour, or longer if your message is still queued or on hold.
          We delete expired fingerprints hourly.
        </li>
        <li>
          Once an office has your message, its own privacy practices apply. Offices may reply to you, and some add people who write in to their
          newsletter. If you're added and don't want it, use the unsubscribe link in their email.
        </li>
        <li>We never add you to a Democracy.io mailing list. We only email you about your own messages and sign-in.</li>
        <li>
          If you ask for a copy of your message, we email it to you. When you're not signed in, the email holds a link to the copy instead
          of the text itself, because we can't check that the email address is yours. The link works for 30 days.
        </li>
        <li>We store a record of each message: who it went to, the subject and text, your state and district, and whether it was delivered. We don't store your street address, email or phone with it.</li>
        <li>
          If the delivery service is down, we try again for a few hours. If it still fails, or an office's form rejects your message,
          we may hold it for up to {HOLD_DAYS} days to try again. We encrypt the message and the details needed to send it
          (your name, address, email and phone number). You can cancel a waiting message on the page you see right after sending.
          That receipt lasts a few hours. Cancelling deletes the encrypted copy right away. Unless it goes into a batch, we delete it after we
          email you the outcome. If the email fails, we keep the copy for about three more days to retry the email.
        </li>
        <li>
          For some offices, we keep an encrypted copy of your message and contact details while you finish a CAPTCHA
          and until we confirm delivery. We delete it within 3 days of handing it to Action Network. If you choose to
          send it again, the 3 days start over at the next handoff. We may email you about delivery.
        </li>
        <li>
          We publish only totals, such as how many people wrote to an office or about a topic each week, by state or district.
          These never include names, message text or anything else that identifies you. They include messages sent through the
          earlier version of Democracy.io, counted the same way.
          We also publish a monthly report on what people are asking Congress for, made from the same kind of totals.
          We compare letters with each other on our own servers to tell organized campaigns from letters people write themselves.
        </li>
        <li>We store a one-way hash of your IP address to stop abuse. We can't turn it back into your IP address.</li>
      </ul>

      <h2>AI features</h2>
      <p>
        After you send a letter, an AI model reads it, through OpenRouter, to sort it by topic and by what it asks Congress
        to do, such as voting for or against a bill. We keep that label with our record of the letter and use it in totals.
        We also show the model labels it has used before, so similar letters get the same one. We ask providers not to store it or train on it.
      </p>
      <p>
        Topic suggestions, "Find your words" and moderation send text to an AI model through OpenRouter. What you write or dictate in "Find
        your words" (or your draft, if you ask for suggestions on it) is sent with the names of the legislators you're writing to. It is
        used only to answer you and is not stored by us. To write a fuller version of a short message, "Find your words" also sends your
        city and state (never your street). We ask providers not to train on this data.
      </p>
      <p>
        Voice notes are recorded in your browser and sent to us a phrase at a time while you talk. We pass the audio straight to a
        speech-to-text model (Whisper) on Cloudflare Workers AI, which doesn't store it or train on it, and send the words back to your
        notes box. We don't store or log the audio or the words. As with every feature that could be abused, we count requests against a
        one-way hash of your IP address to limit how often it can be used.
      </p>
      <p>
        To show what's happening in Congress on a topic, we research recent news with an AI model and a web search provider (Exa, through
        OpenRouter). These searches use only a topic's name, such as "School counselor funding". Nothing you write is ever sent to a search
        provider. The summaries are shared by everyone writing about that topic.
      </p>

      <h2>Accounts (optional)</h2>
      <ul>
        <li>An account stores your email, and, if you choose, your name, phone and short "about you" facts. These are private.</li>
        <li>
          We don't link guest messages to an account unless you choose to save them from the receipt in the same browser.
          A cookie keeps a random reference and the message IDs for each send. After saving, your account ID replaces the
          message IDs in the cookie. If we recognize a repeat send, the cookie also keeps a keyed
          fingerprint of the email address on it, so only an account with that address can save it. The cookie can last up to 7 hours after your last send. You have 6 hours to start saving,
          plus an hour to finish signing in. When you save a message this way, the sign-in email and our sign-in records
          carry only that random reference, not the message IDs.
        </li>
        <li>Your profile is private unless you choose otherwise. A public profile never shows your address, email or phone.</li>
        <li>Public letters show only your first name and state, and only when you tick the box for that letter.</li>
      </ul>

      <h2>Campaigns</h2>
      <p>
        Organizers never see supporters' names, addresses or emails. A campaign's organizer sees exact counts of the letters sent through it:
        how many each day, from each state and from each congressional district. We also record whether you sent the letter as written,
        added your own words or changed the campaign text. Organizers see totals for those categories. Your words stay private unless
        you choose to make your letter public. Counts aren't rounded, so in a district where only a few
        people wrote, the organizer can see that a few did.
      </p>

      <h2>Feedback and error reports</h2>
      <ul>
        <li>When you send feedback we store what you wrote, the page you were on, your browser type (like "Safari on iOS"), and your email only if you give it, so we can reply or, for a problem or idea, tell you when it's fixed. Once we've sent that "it's fixed" email, we delete your address. Feedback is deleted after a year.</li>
        <li>After you send a message we may ask whether you used the old Democracy.io and which you prefer. If you answer, we store your answers, anything you type there and your browser type. Nothing ties them to you or to your message, and they're deleted after a year.</li>
        <li>The Feedback button can also attach technical details, unless you untick that box: your screen size and browser settings, recent errors, and your last few steps on Democracy.io (which pages you opened, and which buttons and links you clicked, but not what they said). Never anything you typed or what a page showed you. Pages that name a person or a draft are recorded without the name. "See exactly what's sent" shows all of it before you send.</li>
        <li>An AI model, through OpenRouter (which doesn't store it or train on it), sorts feedback and rewrites it without personal details. We strip emails, phone numbers and addresses before it sees the text. The rewritten summary and the technical details are shared with the people and AI tools that fix the site, in a private issue tracker. What you wrote and your email are never shared.</li>
        <li>When a page breaks, your browser sends us the error message and the page address. We strip emails, phone numbers, addresses and anything after "?" in links before storing it.</li>
        <li>
          We also pass errors, from your browser and from our server, to Sentry, an error-tracking service, so we can see where in our code they
          happened. Your browser's reports go through our server first, so Sentry never gets your IP address. Sentry gets the kind of error and
          where in our code it happened, the error message only when it's one of a fixed list of common ones, the page address, your browser and
          its version, and the pages you opened and requests that failed just before. Never what you typed, what you clicked or what a page showed
          you, and pages that name a person or a draft are sent without the name. Sentry's own{" "}
          <a href="https://sentry.io/privacy/">privacy policy</a> covers what it receives.
        </li>
      </ul>

      <h2>Logs and visit counts</h2>
      <p>Our server logs don't contain names, emails, phone numbers, street addresses or message text.</p>
      <p>
        We count visits with Cloudflare Web Analytics, which sets no cookies and doesn't follow you to other sites. It sees which pages
        are opened and how fast they load.
      </p>
      <p>
        We also use Google Analytics to count visits to our public pages. It doesn't run on pages where you write, send or copy
        a letter, sign in or manage your account. It doesn't run in forms embedded on other sites.
      </p>
      <p>
        Google gets which public pages you opened, how long you stayed and which site or link sent you.
        If a campaign is published and we've approved it, we tell Google which campaign page you opened.
        We report other public campaigns only as "a campaign".
        Google also gets your browser and device details and your IP address. It uses your IP address to work out your rough location.
      </p>
      <p>
        Google Analytics sets cookies that last up to two years so it can tell a return visit from a new one.
        Its advertising features are off. We load it in a separate, empty frame and tell it only the things listed here,
        so what you type is never sent to it.{" "}
        <a href="https://policies.google.com/technologies/partner-sites">How Google uses this information</a>.
      </p>

      <h2>Your choices</h2>
      <ul>
        <li>Download everything tied to your account from <Link to="/account">your account</Link> (Export my data).</li>
        <li>Delete your account from the same page. Messages already delivered to Congress can't be recalled, but we remove your name from them in our records and take down any public letters.</li>
        <li>Questions: <a href="mailto:privacy@democracy.io">privacy@democracy.io</a>.</li>
      </ul>
    </ProsePage>
  );
}
