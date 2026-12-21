// Pure helpers for the public legislator pages: titles, descriptions and question copy.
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

/** Heading of the district section: "California's 40th district", or "Wyoming's only House seat". */
export function districtTitle(l: Legislator): string {
  if (l.district) return seatLabel(l);
  // DC and the territories have a delegate, not a House seat.
  return state(l)?.delegateOnly ? stateName(l) : `${stateName(l)}'s only House seat`;
}

/** Label of the county list: Louisiana has parishes, Alaska boroughs, and Virginia's cities stand alone. */
export function countyLabel(state: string, count: number, all: boolean): string {
  const one = count === 1;
  const word =
    state === "LA" ? (one ? "parish" : "parishes") : state === "AK" ? "boroughs and census areas" : state === "VA" && !one ? "counties and cities" : one ? "county" : "counties";
  return all ? word[0].toUpperCase() + word.slice(1) : `Main ${word}`;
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
  return `${l.phone ? `Call ${l.phone} or write` : "Write"} to ${who} (${seatLabel(l)}) in two minutes. Democracy.io fills in the official contact form for you. Free and nonpartisan. Office addresses and phone numbers included.`;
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

/**
 * The questions people have before writing. The phone number and the email answer are at
 * the top of the page instead. Empty for an office we can't deliver to.
 */
export function faqFor(l: Legislator): Faq[] {
  if (noFormOffice(l.bioguideId)) return [];
  return [
    {
      q: `Do I have to live in ${l.chamber === "senate" ? stateName(l) : seatLabel(l).replace(/ at large$/, "")}?`,
      a:
        l.chamber === "senate"
          ? `To write through Democracy.io, yes. Senate offices answer mail from their own state, and Senate.gov notes that many senators acknowledge but don't respond to other senators' constituents. If you live elsewhere, write to your own senators: their votes count the same on every bill.`
          : `Yes. We deliver House messages through the House's official system for constituent mail, which is matched to the sender's district. Enter your address and we'll find your representative.`,
    },
    {
      q: `Will ${honorific(l)} ${l.lastName}'s office read my message?`,
      a: "Offices log and tally constituent messages by topic, and staff read them. Personal stories in your own words tend to get more attention than form letters.",
    },
  ];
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
