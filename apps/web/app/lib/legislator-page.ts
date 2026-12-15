// Pure helpers for the public legislator pages: titles, descriptions and FAQ copy.
import type { Legislator } from "@dio/core";
import { noFormOffice, noFormReasonText, stateByCode } from "@dio/core";

export function honorific(l: Pick<Legislator, "state" | "chamber">): string {
  if (l.chamber === "senate") return "Senator";
  const state = stateByCode(l.state);
  if (state?.delegateOnly) return l.state === "PR" ? "Resident Commissioner" : "Delegate";
  return "Representative";
}

export function shortTitle(l: Legislator): string {
  return `${l.chamber === "senate" ? "Sen." : state(l)?.delegateOnly ? "Del." : "Rep."} ${l.lastName}`;
}

function state(l: Pick<Legislator, "state">) {
  return stateByCode(l.state);
}

export function stateName(l: Pick<Legislator, "state">): string {
  return state(l)?.name ?? l.state;
}

/** "California's 40th district", "Wyoming at large" or "California" for senators. */
export function seatLabel(l: Legislator): string {
  const name = stateName(l);
  if (l.chamber === "senate") return name;
  if (!l.district) return `${name} at large`;
  return `${name}'s ${ordinal(l.district)} district`;
}

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function displayName(l: Legislator): string {
  return `${l.firstName} ${l.lastName}`;
}

export function pageTitle(l: Legislator): string {
  if (noFormOffice(l.bioguideId)) return `Contact ${honorific(l)} ${displayName(l)}: phone and offices`;
  return `Contact ${honorific(l)} ${displayName(l)}: email, phone and offices`;
}

/** Why we can't deliver to this office, if it's on the no-contact-form list. */
export function noFormNote(l: Legislator): string | null {
  const listed = noFormOffice(l.bioguideId);
  return listed ? noFormReasonText(listed.reason, shortTitle(l), l.termEnd) : null;
}

export function metaDescription(l: Legislator): string {
  const who = `${honorific(l)} ${displayName(l)}`;
  const note = noFormNote(l);
  if (note) return `${note} Phone numbers and office addresses for ${who} (${seatLabel(l)}).`;
  return `Write to ${who} (${seatLabel(l)}) in two minutes. Democracy.io fills in the official contact form for you. Free and nonpartisan, and we never sell your information. Office addresses and phone numbers included.`;
}

export function roleLine(l: Legislator): string {
  const role =
    l.chamber === "senate"
      ? `U.S. Senator for ${stateName(l)}`
      : `U.S. ${honorific(l)} for ${seatLabel(l)}`;
  const parts = [role];
  if (l.party) parts.push(l.party);
  parts.push(`In office since ${new Date(l.servingSince + "T00:00:00Z").getUTCFullYear()}`);
  return parts.join(" · ");
}

export interface Faq {
  q: string;
  a: string;
}

export function faqFor(l: Legislator): Faq[] {
  const who = `${honorific(l)} ${l.lastName}`;
  const site = l.website ? l.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") : null;
  const where = l.chamber === "senate" ? stateName(l) : seatLabel(l);
  const listed = Boolean(noFormOffice(l.bioguideId));
  const faq: Faq[] = [
    {
      q: `What is ${who}'s email address?`,
      a: noFormNote(l)
        ? `Members of Congress don't publish a plain email address. ${noFormNote(l)} ${
            noFormOffice(l.bioguideId)?.reason === "unavailable"
              ? `Use the office's own form${site ? ` on ${site}` : ""}, or call${l.phone ? ` ${l.phone}` : ""}.`
              : `Call the office instead${l.phone ? ` at ${l.phone}` : ""}${site ? `, or check ${site} for updates` : ""}.`
          }`
        : `Members of Congress don't publish a plain email address. Messages go through the official contact form${site ? ` on ${site}` : ""}, which is what Democracy.io fills in for you.`,
    },
    {
      q: l.chamber === "senate" ? `Do I have to live in ${stateName(l)}?` : `Do I have to live in ${where}?`,
      a:
        l.chamber === "senate"
          ? `To write through democracy.io, yes. Senate offices answer mail from their own state, and Senate.gov notes that many senators acknowledge but don't respond to other senators' constituents. If you live elsewhere, write to your own senators: their votes count the same on every bill.`
          : `Yes. We deliver House messages through the House's official system for constituent mail, which is matched to the sender's district. Enter your address and we'll find your representative.`,
    },
    {
      q: `Will ${who}'s office read my message?`,
      a: "Offices log and tally constituent messages by topic, and staff read them. Personal stories in your own words tend to get more attention than form letters.",
    },
  ];
  // We can't deliver to an office with no form, so questions about writing through Democracy.io don't apply.
  if (listed) faq.splice(1, 2);
  if (l.phone) {
    faq.push({
      q: `What is ${who}'s phone number?`,
      a: `The Washington, DC office number is ${l.phone}. Local office numbers are listed on this page.`,
    });
  }
  faq.push({
    q: "Is Democracy.io free?",
    a: "Yes. It's free and nonpartisan. We never sell your information or add you to a mailing list. Your message and contact details go to the office you write to, which may reply or add you to its own newsletter.",
  });
  return faq;
}

/** The text on a legislator's share image (lib/og/cards.tsx LegislatorCard), less the photo. */
export function legislatorCardText(l: Legislator) {
  const seat = l.chamber === "senate" ? stateName(l) : seatLabel(l);
  const since = new Date(l.servingSince + "T00:00:00Z").getUTCFullYear();
  return {
    name: displayName(l),
    role: `U.S. ${honorific(l)} · ${seat}`,
    detail: [l.party, Number.isFinite(since) ? `In office since ${since}` : ""].filter(Boolean).join(" · "),
    cta: noFormOffice(l.bioguideId) ? `Contact ${shortTitle(l)}` : `Write to ${shortTitle(l)}`,
    initials: `${l.firstName[0] ?? ""}${l.lastName[0] ?? ""}`,
  };
}
