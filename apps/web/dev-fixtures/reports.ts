// Run from apps/web with npx tsx --tsconfig tsconfig.cloudflare.json dev-fixtures/reports.ts, after local migrations.
import { registerHooks } from "node:module";
import { getPlatformProxy } from "wrangler";
import { reportReply } from "./report-replies.mjs";

// Only Workers can load this module, and the report code never uses it here.
registerHooks({
  resolve: (name, context, next) => name === "cloudflare:workers"
    ? { url: "data:text/javascript,export const env = {}; export function waitUntil() {}", shortCircuit: true }
    : next(name, context),
});
const { tagAsks } = await import("../app/lib/asks.server");
const { monthStart } = await import("../app/lib/report-stats.server");
const { draftReport, getReport } = await import("../app/lib/reports.server");

const month = process.argv[2] || monthStart(new Date().toISOString().slice(0,7), -1).slice(0,7);
if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Use YYYY-MM");
const now = new Date(monthStart(month, 1));
const cfg = { apiKey: "local-only", strongModel: "fixture", baseUrl: "http://localhost:8799" };
const fetchImpl: typeof fetch = async (_, opts) => {
  const req = JSON.parse(String(opts?.body));
  const answer = reportReply(req.response_format.json_schema.name, JSON.parse(req.messages[1].content));
  return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
};

const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: "wrangler.jsonc", remoteBindings: false,
  persist: process.env.REPORT_FIXTURE_DIR ? { path: process.env.REPORT_FIXTURE_DIR } : true });
const db = proxy.env.DB;
try {
  if (await db.prepare("SELECT 1 FROM message_submissions WHERE endpoint <> 'report-fixture' LIMIT 1").first())
    throw new Error("Use a fresh local D1 so the fake tagger only handles fixture letters.");
  const existing = await getReport(db, month, true);
  if (existing?.status === "approved") throw new Error("Unpublish the local edition first.");
  const first = new Date(monthStart(month));
  await tagAsks(db, {}, { now: first });
  if ((await db.prepare("SELECT value FROM report_meta WHERE key='asks_since'").first<string>("value"))! > first.toISOString())
    throw new Error("Choose a month after the local cutoff.");
  await db.prepare(`INSERT OR IGNORE INTO issues(id,slug,name,kind,status,policy_area_id) VALUES
    ('fixture-meals','school-meals','School meals','issue','active','pa-education'),
    ('fixture-clinics','rural-clinics','Rural clinics','issue','suggested','pa-health')`).run();
  await db.prepare(`INSERT OR REPLACE INTO topic_briefs(issue_id,summary,sources,generated_at)
    VALUES ('pa-health','A committee scheduled a vote on clinic funding.',?,?)`)
    .bind(JSON.stringify([{ title: "Sample committee calendar", url: "https://example.invalid/calendar" }]), now.toISOString()).run();
  const states = ["CA","CA","TX","TX","FL","WA","NY","PA","OH","IL","OR","MA"];
  const shared = "Please vote against the defense bill until a full review of the proposed budget is available to Congress and everyone who lives here.";
  const meals = "Please expand school meal funding so every student can start the day with breakfast and get a hot lunch at school.";
  await db.prepare(`INSERT OR IGNORE INTO campaigns(id,organizer_user_id,organizer_email,title,slug,status,moderation_status,issue_id,current_version_id)
    VALUES ('fixture-page','fixture','fixture@example.invalid','School meals for every student','fixture-meals','published','approved','pa-education','fixture-letter')`).run();
  await db.prepare(`INSERT OR IGNORE INTO campaign_letter_versions(id,campaign_id,version_number,subject,letter_text,cwc_campaign_uuid,change_kind)
    VALUES ('fixture-letter','fixture-page',1,'School meals',?,'fixture-version','initial')`).bind(meals).run();
  function letter(i: number, day: number, area: string, body: string, campaign: string | null = null) {
    const id = `fixture-${month}-${i}`;
    return db.prepare(`INSERT OR IGNORE INTO message_submissions(id,batch_id,submitted_at,endpoint,bioguide_id,
      subject,message_body,subject_length,message_length,state_abbreviation,delivery_status,issue_id,issue_checked,campaign_id)
      VALUES (?1,?1,?2,'report-fixture','TEST','Sample',?3,6,length(?3),?4,'success',?5,1,?6)`)
      .bind(id, new Date(first.getTime() + day * 86400_000).toISOString(), body, states[i % states.length], area, campaign);
  }
  const rows = Array.from({ length: 420 }, (_, i) => {
    const area = i < 250 ? "pa-armed-forces-and-national-security" : i < 325 ? "pa-health" : i < 360 ? "fixture-clinics" : "fixture-meals";
    const body = i < 225 ? (i % 3 ? shared : shared.replace("full", "thorough")) : i < 250 ? `Amend defense funding plan ${i}` :
      i < 325 ? `Restore Medicaid funding proposal ${i}` : i < 360 ? `Expand rural clinic grant ${i}` : meals;
    return letter(i, i < 225 ? 6 + i % 3 : i % 28, area, body, i >= 360 ? "fixture-page" : null);
  });
  for (let i = 0; i < 27; i++) rows.push(letter(420 + i, i, "pa-energy", `Fund grid repairs proposal ${i}`));
  rows.push(letter(447, 1, "pa-energy", ""));
  for (let i = 0; i < 20; i++) rows.push(letter(448 + i, -1, "pa-energy", "Fund grid repairs"));
  for (let i = 0; i < 80; i++) rows.push(letter(468 + i, -2, "pa-health", "Expand clinic grants"));
  for (let i = 0; i < rows.length; i += 50) await db.batch(rows.slice(i, i + 50));
  while (await tagAsks(db, cfg, { now, fetchImpl })) { /* drain the fixture queue */ }
  await draftReport(db, month, cfg, { now, fetchImpl, revision: existing?.updated_at });
  const result = await getReport(db, month, true);
  if (result?.model !== "fixture" || result.waiting !== 0 ||
    !result.stats.written.topics.some(t => t.slug === "energy" && t.letters === 25 &&
      t.previous === (month >= "2027-02" ? 20 : null) && t.change === null) ||
    !result.sections.some(s => s.group === "written" && s.topic === "health" && s.cite) ||
    !result.stats.written.states.length || !result.stats.hasUnknown ||
    result.stats.campaign.campaigns.length !== 2 ||
    !result.stats.campaign.campaigns.some(c => c.kind === "Copied letter" && c.letters === 225) ||
    !result.stats.campaign.campaigns.some(c => c.campaignId === "fixture-page" && c.letters === 60) ||
    !result.stats.campaign.topics.some(t => t.slug === "education" &&
      t.asks.some(a => a.label === "Expand school meal funding" && a.letters === 60))) throw new Error("Fixture failed validation");
  console.log(`Local draft ready at /admin/reports/${month}`);
} finally {
  await proxy.dispose();
}
