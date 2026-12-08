// Pure helpers for scripts/import-legacy.ts, kept separate so they can be tested.

/**
 * RFC 4180 CSV as written by psql `\copy ... CSV HEADER`. Returns rows keyed by header.
 * psql writes NULL as an empty unquoted field and an empty string as "", so those differ here.
 */
export function parseCsv(text: string): Array<Record<string, string | null>> {
  const rows: Array<Array<string | null>> = [];
  let row: Array<string | null> = [];
  let field = "";
  let quoted = false;
  let wasQuoted = false;
  const endField = () => {
    row.push(field === "" && !wasQuoted ? null : field);
    field = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') {
      quoted = true;
      wasQuoted = true;
    } else if (c === ",") endField();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else field += c;
  }
  if (field !== "" || wasQuoted || row.length) endRow();
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, k) => [h ?? "", r[k] ?? null])));
}

// Words in office topic labels and subjects that point to one of Congress's policy areas.
const AREA_WORDS: Array<[string, RegExp]> = [
  ["pa-armed-forces-and-national-security", /\b(veteran|va\b|defen[cs]e|military|armed forces|national security|army|navy|air force|marines?)(?:s|es)?\b/],
  ["pa-health", /\b(health|medicare|medicaid|medical|hospital|drug|prescription|insulin|abortion|reproductive|mental health|opioid)(?:s|es)?\b/],
  ["pa-taxation", /\b(tax|taxes|taxation|irs)(?:s|es)?\b/],
  ["pa-environmental-protection", /\b(environment|environmental|climate|pollution|epa|clean air|clean water)(?:s|es)?\b/],
  ["pa-social-welfare", /\b(social security|welfare|snap|food stamps?|disability|ssi|seniors?)(?:s|es)?\b/],
  ["pa-crime-and-law-enforcement", /\b(crime|guns?|firearms?|second amendment|2nd amendment|police|law enforcement|criminal justice|prisons?)(?:s|es)?\b/],
  ["pa-law", /\b(judiciary|courts?|supreme court|judges?|legal)(?:s|es)?\b/],
  ["pa-economics-and-public-finance", /\b(budget|appropriations|economy|economic|deficit|debt|spending)(?:s|es)?\b/],
  ["pa-finance-and-financial-sector", /\b(bank|banking|financial services|finance|housing finance|insurance|crypto)(?:s|es)?\b/],
  ["pa-foreign-trade-and-international-finance", /\b(trade|tariffs?|imports?|exports?)(?:s|es)?\b/],
  ["pa-international-affairs", /\b(foreign affairs|foreign policy|international|israel|ukraine|russia|china|gaza|iran)(?:s|es)?\b/],
  ["pa-energy", /\b(energy|oil|gas prices|nuclear|renewable|solar|electric)(?:s|es)?\b/],
  ["pa-transportation-and-public-works", /\b(transportation|infrastructure|highways?|roads?|transit|aviation|rail)(?:s|es)?\b/],
  ["pa-housing-and-community-development", /\b(housing|homeless|rent|community development)(?:s|es)?\b/],
  ["pa-education", /\b(education|schools?|students?|teachers?|college|universit(y|ies))(?:s|es)?\b/],
  ["pa-labor-and-employment", /\b(labor|labour|jobs?|employment|workers?|unions?|wages?|minimum wage)(?:s|es)?\b/],
  ["pa-immigration", /\b(immigration|immigrants?|border|asylum|refugees?|daca|visas?)(?:s|es)?\b/],
  ["pa-emergency-management", /\b(homeland security|disasters?|fema|emergenc(y|ies))(?:s|es)?\b/],
  ["pa-civil-rights-and-liberties", /\b(civil rights|civil liberties|voting rights|discrimination|lgbt\w*|privacy|free speech|minorit(y|ies))(?:s|es)?\b/],
  ["pa-science-technology-communications", /\b(technology|tech|telecommunications?|internet|broadband|net neutrality|science|space|nasa|artificial intelligence|ai)(?:s|es)?\b/],
  ["pa-agriculture-and-food", /\b(agriculture|agricultural|farms?|farmers?|food)(?:s|es)?\b/],
  ["pa-animals", /\b(animals?|animal welfare|wildlife)(?:s|es)?\b/],
  ["pa-native-americans", /\b(native americans?|tribal|tribes?|indian affairs)(?:s|es)?\b/],
  ["pa-government-operations-and-politics", /\b(government|elections?|campaign finance|ethics|postal|usps|federal employees|government reform|oversight)(?:s|es)?\b/],
  ["pa-families", /\b(famil(y|ies)|children|child care|childcare|women)(?:s|es)?\b/],
  ["pa-commerce", /\b(commerce|small business|business|consumer protection)(?:s|es)?\b/],
  ["pa-public-lands-and-natural-resources", /\b(public lands|national parks?|parks|natural resources|forests?|mining)(?:s|es)?\b/],
  ["pa-water-resources-development", /\b(water resources|dams?|levees?)(?:s|es)?\b/],
  ["pa-sports-and-recreation", /\b(sports?|recreation)(?:s|es)?\b/],
  ["pa-arts-culture-religion", /\b(arts?|culture|religio\w*|humanities)(?:s|es)?\b/],
  ["pa-congress", /\b(congress|congressional)(?:s|es)?\b/],
];

/**
 * A policy area for an old message from the office's topic label, then its subject.
 * Returns null when nothing matches; the message still counts in totals, just not by topic.
 */
export function policyAreaFor(topic: string | null, subject: string | null): string | null {
  for (const text of [topic, subject]) {
    if (!text) continue;
    const t = text.toLowerCase();
    for (const [id, re] of AREA_WORDS) if (re.test(t)) return id;
  }
  return null;
}

export function sqlString(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  return `'${v.replace(/'/g, "''")}'`;
}

/** Postgres timestamptz text ("2026-12-04 23:59:59.123+00") to the ISO form D1 stores. */
export function isoTime(v: string | null): string | null {
  if (!v) return null;
  const d = new Date(v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export const IMPORT_COLUMNS = [
  "id", "batch_id", "submitted_at", "endpoint", "request_ip_hash", "bioguide_id", "recipient_name", "topic",
  "subject", "message_body", "subject_length", "message_length", "state_abbreviation", "district", "county",
  "campaign_tag", "campaign_uuid", "campaign_org_name", "campaign_org_url", "delivery_status", "delivery_url",
  "delivery_uid", "delivery_error", "issue_id", "issue_checked",
] as const;

/**
 * One old row as SQL values. By default the person's own words (subject, message text) and the
 * delivery error text (which can echo form fields) are left out; only counts, office, place,
 * campaign and delivery status carry over.
 */
export function rowValues(r: Record<string, string | null>, opts: { withText: boolean }): string | null {
  const submitted = isoTime(r.submitted_at);
  if (!r.id || !r.batch_id || !r.bioguide_id || !submitted || !r.delivery_status) return null;
  const num = (v: string | null) => (v && /^\d+$/.test(v) ? Number(v) : 0);
  const values: Array<string | number | null> = [
    r.id, r.batch_id, submitted, r.endpoint ?? "unknown", null, r.bioguide_id, r.recipient_name, r.topic,
    opts.withText ? (r.subject ?? "") : "", opts.withText ? (r.message_body ?? "") : "",
    num(r.subject_length), num(r.message_length), r.state_abbreviation, r.district, r.county,
    r.campaign_tag, r.campaign_uuid, r.campaign_org_name, r.campaign_org_url, r.delivery_status, r.delivery_url,
    r.delivery_uid, opts.withText ? r.delivery_error : null, policyAreaFor(r.topic, r.subject),
    // Mark as already looked at, so the hourly AI tagger never spends money on history.
    1,
  ];
  return `(${values.map(sqlString).join(", ")})`;
}

export function insertStatements(rows: Array<Record<string, string | null>>, opts: { withText: boolean; perStatement?: number }) {
  const per = opts.perStatement ?? 100;
  const statements: string[] = [];
  let skipped = 0;
  let batch: string[] = [];
  const flush = () => {
    if (!batch.length) return;
    statements.push(`INSERT OR IGNORE INTO message_submissions (${IMPORT_COLUMNS.join(", ")}) VALUES\n${batch.join(",\n")};`);
    batch = [];
  };
  for (const r of rows) {
    const v = rowValues(r, opts);
    if (!v) {
      skipped++;
      continue;
    }
    batch.push(v);
    if (batch.length >= per) flush();
  }
  flush();
  return { statements, skipped };
}
