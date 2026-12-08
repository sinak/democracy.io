// Local stand-ins for the services the Worker calls, for development and UI tests:
//   - congress-legislators JSON (this folder's fixture files)
//   - Smarty US Street API (/street-address)
//   - the POTC relay (/retrieve-form-elements, /fill-out-form, /fill-out-captcha)
// Run: node dev-fixtures/mock-services.mjs   (listens on :8799)
// .dev.vars: LEGISLATOR_DATA_BASE=http://localhost:8799  SMARTY_BASE_URL=http://localhost:8799
//            SMARTY_AUTH_ID=dev SMARTY_AUTH_TOKEN=dev RELAY_URL=http://localhost:8799
//            RELAY_SECRET=<32+ chars> SESSION_SECRET=<32+ chars> EMAIL_MODE=log
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = import.meta.dirname;
const port = Number(process.env.PORT ?? 8799);

const ADDRESSES = {
  "92653": { line1: "24000 Alicia Pkwy", last: "Mission Viejo CA 92691-3900", state: "CA", district: "40", county: "Orange", city: "Mission Viejo" },
  "10467": { line1: "2000 Grand Concourse", last: "Bronx NY 10457-1504", state: "NY", district: "14", county: "Bronx", city: "Bronx" },
  "82001": { line1: "2001 Capitol Ave", last: "Cheyenne WY 82001-3602", state: "WY", district: "AL", county: "Laramie", city: "Cheyenne" },
};

const TOPICS = ["Agriculture", "Defense", "Economy", "Education", "Environment", "Foreign Affairs", "Health Care", "Immigration", "Other"];
const captchaSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><rect width="200" height="60" fill="#eee"/><text x="40" y="40" font-size="32" font-family="monospace" fill="#333">abc</text></svg>`;

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  let body = "";
  for await (const chunk of req) body += chunk;
  const p = url.pathname;

  if (p.endsWith(".json")) {
    try {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(readFileSync(join(dir, p.slice(1))));
    } catch {
      return json(res, 404, {});
    }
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
    if (msg.bio_id === "K000397") return json(res, 200, { status: "captcha_needed", url: `http://localhost:${port}/captcha.svg`, uid: "uid-" + Date.now() });
    return json(res, 200, { status: "success" });
  }
  if (p === "/fill-out-captcha") {
    const { answer } = JSON.parse(body);
    return answer === "abc"
      ? json(res, 200, { status: "success" })
      : json(res, 200, { status: "captcha_needed", url: `http://localhost:${port}/captcha.svg`, uid: "uid-" + Date.now() });
  }
  json(res, 404, { error: "not_found" });
}).listen(port, () => console.log(`mock services on :${port}`));
