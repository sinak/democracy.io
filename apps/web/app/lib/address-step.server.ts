// The first step of the send flow: find the legislators for an address, then go
// on to /write. Shared by the home page and the embedded form (/embed).
import { data, redirect } from "react-router";
import { env } from "./config.server";
import { AddressError } from "./address.server";
import { lookupAddress, signAddress, clientIp } from "./flow.server";
import { readAddressForm } from "./address-form.server";
import { hit } from "./rate-limit.server";
import { hashIp } from "./crypto.server";
import { getCampaignBySlug, isJoinable } from "./campaigns.server";

/** The parameters /write understands, from a "next" field like "c=slug" or "to=A000360". */
export function nextParams(raw: string): string {
  const passed = new URLSearchParams(raw);
  return new URLSearchParams([...passed].filter(([k, v]) => ["c", "to", "mode", "topic"].includes(k) && /^[\w-]{1,80}$/.test(v))).toString();
}

/**
 * Looks up the posted address. Redirects to /write when there's one match
 * (`writeHref` can add the embed options), and otherwise returns errors or a
 * list of addresses to choose from.
 */
export async function addressStep(request: Request, form: FormData, writeHref: (href: string) => string = (h) => h) {
  const { values, lookup } = readAddressForm(form);
  const next = nextParams(String(form.get("next") ?? ""));
  if (!lookup) {
    return data({ errors: ["Enter your street address and a 5-digit ZIP code."], values, choices: null, next }, { status: 400 });
  }
  // A campaign that closed while the page was open: say so before looking anything up.
  const slug = new URLSearchParams(next).get("c");
  if (slug) {
    const c = await getCampaignBySlug(env.DB, slug);
    if (!c || !isJoinable(c)) {
      return data({ errors: ["This campaign isn't taking new letters any more. Reload the page to see what you can do instead."], values, choices: null, next }, { status: 410 });
    }
  }
  const ipKey = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ipKey && !(await hit(env.DB, `addr:${ipKey}`, { limit: 30, windowSeconds: 3600 })).ok) {
    return data({ errors: ["Too many lookups from your connection. Please try again in an hour."], values, choices: null, next }, { status: 429 });
  }
  let found;
  try {
    found = await lookupAddress(lookup);
  } catch (err) {
    const msg = err instanceof AddressError ? "We couldn't check that address right now. Please try again in a minute." : "Something went wrong.";
    return data({ errors: [msg], values, choices: null, next }, { status: 502 });
  }
  if (found.length === 0) {
    return data(
      { errors: ["We couldn't find that address. Check the street number and ZIP, and include an apartment number if you have one."], values, choices: null, next },
      { status: 400 },
    );
  }
  const tokens = await Promise.all(found.map((a) => signAddress(a)));
  const target = (t: string) => writeHref(`/write?a=${encodeURIComponent(t)}${next ? `&${next}` : ""}`);
  if (found.length === 1) throw redirect(target(tokens[0]));
  return { errors: null, values, next, choices: found.map((a, i) => ({ label: a.address, href: target(tokens[i]) })) };
}
