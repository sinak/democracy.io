#!/usr/bin/env node
// Sends one real TEST message through an office's web form by running its
// contact-congress YAML the way Phantom does, including the final click_on.
// Use it to prove a YAML fix delivers before opening a contact-congress PR.
//
//   node src/send-test.mjs --file ../contact-congress/members/G000386.yaml --identity identity.json          # dry run: fills, stops before submit
//   node src/send-test.mjs --file ../contact-congress/members/G000386.yaml --identity identity.json --send   # really submits
//
// identity.json: { prefix, first, last, email, phone, street, street2, city, state, zip5, zip4, county, subject, message, topic }
// Use a USPS post office in the senator's state (or the representative's district) as the address,
// and a subject that starts with "TEST" (the tool refuses anything else). Options: --topic VALUE --artifacts DIR --headed
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { fillForm } from "@dio/form-filler";
import { parseMember } from "@dio/form-filler/steps";

const STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico",
};

/** The $VARIABLE values Phantom would get for this sender. */
export function variablesFor(id) {
  const digits = String(id.phone ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  const phone = digits.length === 10 ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : "";
  return {
    $NAME_PREFIX: id.prefix ?? "",
    $NAME_FIRST: id.first,
    $NAME_LAST: id.last,
    $NAME_FULL: `${id.first} ${id.last}`,
    $ADDRESS_STREET: id.street,
    $ADDRESS_STREET_2: id.street2 ?? "",
    $ADDRESS_CITY: id.city,
    $ADDRESS_STATE_POSTAL_ABBREV: id.state,
    $ADDRESS_STATE_FULL: STATES[id.state] ?? id.state,
    $ADDRESS_COUNTY: id.county ?? "",
    $ADDRESS_ZIP5: id.zip5,
    $ADDRESS_ZIP4: id.zip4 ?? "",
    $ADDRESS_ZIP_PLUS_4: id.zip4 ? `${id.zip5}-${id.zip4}` : id.zip5,
    $PHONE: phone,
    $PHONE_PARENTHESES: phone ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : "",
    $EMAIL: id.email,
    $SUBJECT: id.subject,
    $MESSAGE: id.message,
    $TOPIC: id.topic ?? "",
  };
}

/** Refuses anything that isn't plainly a test message. */
export function checkIdentity(id) {
  const errors = [];
  for (const k of ["first", "last", "email", "street", "city", "state", "zip5", "subject", "message"]) if (!id?.[k]) errors.push(`identity.${k} is missing`);
  if (id?.subject && !/^\s*test\b/i.test(id.subject)) errors.push('The subject must start with "TEST" so the office knows to ignore it.');
  if (id?.state && !STATES[id.state]) errors.push(`Unknown state ${id.state}`);
  return errors;
}

export async function sendTest(browser, member, vars, options) {
  const { report } = await fillForm(browser, member, vars, options);
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      identity: { type: "string" },
      topic: { type: "string" },
      send: { type: "boolean", default: false },
      artifacts: { type: "string", default: "send-test-artifacts" },
      headed: { type: "boolean", default: false },
    },
  });
  if (!values.file || !values.identity) {
    console.error("Usage: send-test.mjs --file members/X.yaml --identity identity.json [--topic VALUE] [--send]");
    process.exit(2);
  }
  const member = parseMember(await readFile(values.file, "utf8"));
  const id = JSON.parse(await readFile(values.identity, "utf8"));
  if (values.topic) id.topic = values.topic;
  const errors = checkIdentity(id);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(2);
  }
  const browser = await chromium.launch({ headless: !values.headed, executablePath: process.env.FORM_CHECK_CHROMIUM || undefined, chromiumSandbox: process.env.FORM_CHECK_SANDBOX !== "0" });
  const r = await sendTest(browser, member, variablesFor(id), { send: values.send, artifactsDir: values.artifacts });
  await browser.close();
  // No names, addresses or message text in the output.
  console.log(JSON.stringify(r, null, 2));
  await writeFile(join(values.artifacts, `${member.bioguide}.json`), JSON.stringify(r, null, 2)).catch(() => undefined);
  process.exit(["delivered", "dry_run_ok", "submitted"].includes(r.status) ? 0 : 1);
}
