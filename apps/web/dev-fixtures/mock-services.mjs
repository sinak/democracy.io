// Local stand-ins for the services the Worker calls, for development and UI tests:
//   - congress-legislators JSON (this folder's fixture files)
//   - Congress.gov API sponsored bills (/v3/member/<id>/sponsored-legislation), made up
//   - Smarty US Street API (/street-address)
//   - Census geocoder districts (/geocoder/geographies/address and /coordinates)
//   - HERE address autocomplete (/v1/autocomplete)
//   - the POTC relay (/retrieve-form-elements, /fill-out-form, /fill-out-captcha)
// Run: node dev-fixtures/mock-services.mjs   (listens on :8799)
// .dev.vars: LEGISLATOR_DATA_BASE=http://localhost:8799  SMARTY_BASE_URL=http://localhost:8799
//            SMARTY_AUTH_ID=dev SMARTY_AUTH_TOKEN=dev RELAY_URL=http://localhost:8799
//            CENSUS_GEOCODER_URL=http://localhost:8799
//            CONGRESS_API_BASE=http://localhost:8799/v3 CONGRESS_API_KEY=dev
//            HERE_BASE_URL=http://localhost:8799 HERE_API_KEY=dev
//            RELAY_SECRET=<32+ chars> SESSION_SECRET=<32+ chars> EMAIL_MODE=log
import { reportReply } from "./report-replies.mjs";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// DATA_DIR serves other copies of the congress-legislators files, e.g. the full ones.
const dir = process.env.DATA_DIR ?? import.meta.dirname;
const port = Number(process.env.PORT ?? 8799);

const ADDRESSES = {
  "92653": { line1: "24000 Alicia Pkwy", last: "Mission Viejo CA 92691-3900", state: "CA", district: "40", county: "Orange", city: "Mission Viejo" },
  "10467": { line1: "2000 Grand Concourse", last: "Bronx NY 10457-1504", state: "NY", district: "14", county: "Bronx", city: "Bronx" },
  "82001": { line1: "2001 Capitol Ave", last: "Cheyenne WY 82001-3602", state: "WY", district: "AL", county: "Laramie", city: "Cheyenne" },
  // Smarty still gives the old map's district here (triage #116); the Census mock gives the current one.
  "49401": { line1: "6676 Lake Michigan Dr", last: "Allendale MI 49401-9257", state: "MI", district: "02", census: "03", county: "Ottawa", city: "Allendale" },
  // Sen. Durbin is on the no-contact-form list (packages/core/src/no-form-offices.json).
  "60607": { line1: "433 W Van Buren St", last: "Chicago IL 60607-9998", state: "IL", district: "7", county: "Cook", city: "Chicago" },
};

const FIPS = { CA: "06", NY: "36", WY: "56", IL: "17", MI: "26" };

/** A Census geocoder geographies block for a mock address, for every Congress the app may ask about. */
function censusGeographies(a) {
  const cd = a.census ?? (a.district === "AL" ? "00" : a.district.padStart(2, "0"));
  const out = {};
  for (const n of [119, 120]) out[`${n}th Congressional Districts`] = [{ GEOID: `${FIPS[a.state]}${cd}`, STATE: FIPS[a.state], [`CD${n}`]: cd, BASENAME: String(Number(cd)) }];
  return out;
}

/** Made-up bills, in the Congress.gov API's format, newest first, with an amendment and a resolution mixed in. */
function sponsored(id) {
  const type = /^[SPCD]/.test(id) ? "S" : "HR";
  const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const congress = (d) => Math.floor((Number(d.slice(0, 4)) - 1789) / 2) + 1;
  const bill = (n, title, area, ago, action = "Referred to the committee.") => ({
    congress: congress(day(ago)), introducedDate: day(ago), latestAction: { actionDate: day(ago), text: action }, number: String(n), policyArea: { name: area }, title, type, url: "",
  });
  return [
    bill(5120, "Sample Wildfire Smoke Research Act", "Environmental Protection", 9),
    { amendmentNumber: "2137", congress: congress(day(12)), introducedDate: day(12), latestAction: null, type: null, url: "" },
    bill(5044, "Sample Small Business Export Assistance Act", "Commerce", 30),
    { ...bill(301, "A resolution honoring the sample.", "Congress", 34), type: type + "RES" },
    bill(4821, "A bill to amend the Sample Code to extend the authority of the Secretary to make grants to States for the improvement of rural hospitals, and for other purposes.", "Health", 61),
    bill(4410, "Sample Hospital Staffing Act", "Health", 120, "Became Public Law No: 119-41."),
    bill(3999, "Sample Veterans Travel Act", "Armed Forces and National Security", 180),
    bill(3500, "Sample Clinic Access Act", "Health", 240),
    bill(2210, "Sample Port Security Act", "Transportation and Public Works", 400, "Became Public Law No: 119-12."),
    bill(1200, "Sample Coastal Cleanup Act", "Environmental Protection", 520),
    bill(77, "Sample Act From Long Ago", "Taxation", 1200),
  ];
}

const TOPICS = ["Agriculture", "Defense", "Economy", "Education", "Environment", "Foreign Affairs", "Health Care", "Immigration", "Other"];
const captchaSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><rect width="200" height="60" fill="#eee"/><text x="40" y="40" font-size="32" font-family="monospace" fill="#333">abc</text></svg>`;

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const body = raw.toString();
  const p = url.pathname;

  if (p.endsWith(".json")) {
    try {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(readFileSync(join(dir, p.slice(1))));
    } catch {
      return json(res, 404, {});
    }
  }
  const member = p.match(/^\/v3\/member\/(\w+)\/sponsored-legislation$/);
  if (member) return json(res, 200, { sponsoredLegislation: url.searchParams.get("offset") === "0" ? sponsored(member[1]) : [] });
  // The relay's health check (/health in app/routes/health.ts asks it).
  if (p === "/health") return json(res, 200, { status: "ok" });
  // Workers AI Whisper stand-in: canned words, so voice notes can be tested without a Cloudflare login.
  if (p === "/transcribe") {
    const seconds = Math.max(0, (raw.length - 44) / 32000);
    // About three words a second, like real speech, ending in a period like Whisper does.
    const words = Math.max(1, Math.round(seconds * 3));
    return json(res, 200, { text: `Heard ${seconds.toFixed(1)}s ${Array(words).fill("word").join(" ")}.` });
  }
  if (p === "/captcha.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    return res.end(captchaSvg);
  }
  if (p === "/street-address") {
    const zip = (url.searchParams.get("zipcode") ?? "").slice(0, 5);
    const a = ADDRESSES[zip];
    if (!a) return json(res, 200, []);
    return json(res, 200, [
      {
        delivery_line_1: a.line1,
        last_line: a.last,
        components: { primary_number: a.line1.split(" ")[0], street_name: a.line1.split(" ").slice(1, -1).join(" "), street_suffix: a.line1.split(" ").at(-1), city_name: a.city, state_abbreviation: a.state, zipcode: zip, plus4_code: "0001" },
        metadata: { county_name: a.county, congressional_district: a.district },
      },
    ]);
  }
  if (p === "/geocoder/geographies/address") {
    const zip = url.searchParams.get("zip") ?? "";
    const a = ADDRESSES[zip];
    const matches = a ? [{ matchedAddress: `${a.line1.toUpperCase()}, ${a.city.toUpperCase()}, ${a.state}, ${zip}`, addressComponents: { zip }, geographies: censusGeographies(a) }] : [];
    return json(res, 200, { result: { addressMatches: matches } });
  }
  if (p === "/geocoder/geographies/coordinates") {
    return json(res, 200, { result: { geographies: {} } });
  }
  if (p === "/v1/autocomplete") {
    // Each mock address whose street starts like what was typed after the
    // house number, with a few neighbouring numbers so the list has choices.
    const q = (url.searchParams.get("q") ?? "").toLowerCase().replace(/\s+/g, " ").trim();
    const typedStreet = q.replace(/^\d+\s*/, "");
    const results = Object.entries(ADDRESSES)
      .filter(([, a]) => typedStreet && a.line1.toLowerCase().replace(/^\d+ /, "").startsWith(typedStreet.slice(0, 20)))
      .flatMap(([zip, a]) => {
        const [num, ...rest] = a.line1.split(" ");
        return [0, 2, 4].map((d) => ({
          resultType: "houseNumber",
          address: { houseNumber: String(Number(num) + d), street: rest.join(" "), city: a.city, stateCode: a.state, postalCode: zip, countryCode: "USA" },
        }));
      });
    return json(res, 200, { items: results });
  }
  if (p === "/retrieve-form-elements") {
    const { bio_ids } = JSON.parse(body);
    const out = {};
    for (const id of bio_ids) {
      out[id] = {
        defunct: false,
        contact_url: `https://example.gov/contact/${id}`,
        required_actions: [
          { value: "$NAME_PREFIX", options_hash: ["Mr.", "Ms.", "Mrs.", "Mx.", "Dr."] },
          { value: "$NAME_FIRST" },
          { value: "$NAME_LAST" },
          { value: "$EMAIL" },
          { value: "$MESSAGE", maxlength: id === "S001150" ? 4000 : null },
          { value: "$TOPIC", options_hash: Object.fromEntries(TOPICS.map((t) => [t, t.toUpperCase().replace(/ /g, "_")])) },
        ],
      };
    }
    return json(res, 200, out);
  }
  if (p === "/fill-out-form") {
    const msg = JSON.parse(body);
    console.log(`[mock relay] fill-out-form ${msg.bio_id} topic=${msg.fields.$TOPIC ?? "-"} tag=${msg.campaign_tag} campaign=${msg.fields.$CAMPAIGN_UUID ?? "-"}`);
    // MOCK_FAIL=S001150,... makes those offices' forms fail, to see the partial-failure screens.
    if ((process.env.MOCK_FAIL ?? "").split(",").includes(msg.bio_id)) return json(res, 200, { status: "error", message: "An error has occurred while filling out the remote form." });
    if (msg.bio_id === "K000397") return json(res, 200, { status: "captcha_needed", url: `http://localhost:${port}/captcha.svg`, uid: "uid-" + Date.now() });
    return json(res, 200, { status: "success" });
  }
  if (p === "/fill-out-captcha") {
    const { answer } = JSON.parse(body);
    return answer === "abc"
      ? json(res, 200, { status: "success" })
      : json(res, 200, { status: "captcha_needed", url: `http://localhost:${port}/captcha.svg`, uid: "uid-" + Date.now() });
  }
  if (p === "/chat/completions") {
    // Canned AI answers, picked by what the system prompt asks for.
    const req = JSON.parse(body);
    const system = req.messages[0].content;
    const user = JSON.parse(req.messages[1].content);
    const report = reportReply(req.response_format?.json_schema?.name, user);
    if (report) return json(res, 200, { choices: [{ message: { content: JSON.stringify(report) } }] });
    let content;
    if (system.includes("ask 2 or 3")) {
      const match = (user.news ?? []).find((n) => /counsel|school/i.test(user.notes) && /educat|counsel/i.test(n.topic)) ?? null;
      content = {
        questions: ["How does this affect you or your family?", match ? "Do you want them to vote for or against the bill in the news?" : "What exactly do you want them to do?", "What compromise could you accept?"],
        topicId: match?.id ?? null,
      };
    } else if (system.includes("tighten")) {
      const first = String(user.message).split(/(?<=[.!?])\s/)[0];
      content = { edits: [{ original: first, replacement: first.replace(/really |very /gi, ""), reason: "Shorter and more direct" }] };
    } else if (system.includes("complete message")) {
      const where = user.place ? `I live in ${user.place}, and I'm writing to you as a constituent.` : "I'm writing to you as a constituent.";
      content = {
        message: `${where} ${user.note}\n\nThis matters to me and to the people who live here, and I want to know that my voice is heard on it.\n\nPlease tell me where you stand and what you plan to do about it. Thank you for reading my message and for your work for our state.`,
      };
    } else if (system.includes("moderate")) {
      content = /block-me/i.test(user.text) ? { verdict: "block", categories: ["spam"], reason: "This looks like spam." } : { verdict: "approve", categories: [], reason: "" };
    } else if (system.includes("classify")) {
      content = { topics: (user.offices ?? []).map((o) => ({ bioguideId: o.bioguideId, option: o.allowedOptions.find((x) => x === "Education") ?? o.allowedOptions[0] })), policyArea: "Education" };
    } else if (system.includes("specific issue")) {
      content = { name: "School counselor funding", policyArea: "Education" };
    } else {
      content = {};
    }
    return json(res, 200, { choices: [{ message: { content: JSON.stringify(content) } }] });
  }
  if (p === "/responses") {
    // Canned topic research with one cited source.
    const req = JSON.parse(body);
    const topic = JSON.parse(req.input).topic;
    const url = "https://www.congress.gov/bill/119th-congress/house-bill/1234";
    const text = JSON.stringify({ summary: `The House Education Committee scheduled a markup of H.R. 1234, a bill on ${topic.toLowerCase()}, for December 10. The Senate has not taken up a companion bill.`, sources: [{ title: "H.R. 1234 on congress.gov", url }] });
    return json(res, 200, { output: [{ type: "message", content: [{ type: "output_text", text, annotations: [{ type: "url_citation", url }] }] }] });
  }
  json(res, 404, { error: "not_found" });
}).listen(port, () => console.log(`mock services on :${port}`));
