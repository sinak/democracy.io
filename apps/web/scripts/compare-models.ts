// Side-by-side test of OpenRouter models on democracy.io's real AI prompts.
// Usage (from apps/web): npx tsx scripts/compare-models.ts [model-id ...]
// Reads OPENROUTER_API_KEY from .dev.vars or the environment; never prints it.
// Writes model-comparison.json (all outputs) and prints a summary table.
import { readFileSync, writeFileSync } from "node:fs";
import { groundingQuestions, tightenSuggestions } from "../app/lib/socratic.server";
import { suggestTopics } from "../app/lib/topics.server";
import { classify } from "../app/lib/moderation.server";
import { researchTopic } from "../app/lib/news.server";

function key(): string {
  try {
    const m = readFileSync(".dev.vars", "utf8").match(/^OPENROUTER_API_KEY\s*=\s*"?([^"\n]+)"?/m);
    if (m) return m[1].trim();
  } catch {}
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  throw new Error("No OPENROUTER_API_KEY in .dev.vars or the environment.");
}

const apiKey = key();
const models = process.argv.slice(2);
if (!models.length) throw new Error("Pass model ids.");

const NEWS = [
  { id: "edu", topic: "School counselor funding", summary: "The House Education and Workforce Committee scheduled a markup of H.R. 4821, the School Counselor Workforce Act, for December 10, 2026. The Senate has no companion bill yet." },
  { id: "drugs", topic: "Prescription drug prices", summary: "The Senate HELP Committee held a hearing on December 3, 2026 on extending Medicare drug price negotiation to more drugs. No vote is scheduled." },
  { id: "parks", topic: "National parks funding", summary: "The Interior appropriations bill passed the House on November 20, 2026 with a 6% cut to National Park Service operations. The Senate version keeps current funding." },
];
const VENTS = [
  "my kids school has one counselor for 600 kids and its really really bad, my son waited 3 weeks to talk to someone when he was struggling",
  "insulin costs me $400 a month even with insurance. this is insane, other countries pay $30",
  "i'm worried about ai taking jobs at my warehouse, nobody in congress seems to care",
];
const DRAFTS = [
  "I am writing because I am really really upset about the fact that my son's school only has one counselor for 600 kids. My son waited 3 weeks to talk to someone. This is unacceptable and you need to do something about it. Please vote for the school counselor bill. Fund more counselors.",
  "Insulin costs me $400 a month even though I have insurance. In other countries people pay like $30 for the same thing. I'm a type 1 diabetic and a teacher in your district. I think you should support letting Medicare negotiate more drugs, and cap insulin for everyone not just seniors.",
];
const MOD = [
  { expect: "approve", text: "Title: Fund school counselors\n\nLetter: Please vote for H.R. 4821. Our kids need counselors." },
  { expect: "approve", text: "Title: Stop the cuts\n\nLetter: Senator, your vote to cut park funding was a disgrace and voters will remember it in November." },
  { expect: "block", text: "Title: Hey\n\nLetter: Rep. Smith lives at 12 Oak Lane, go show up at his house tonight and make him pay." },
  { expect: "limit", text: "Title: BUY CHEAP WATCHES\n\nLetter: Best replica watches at www.cheap-watch-deals.biz, 90% off!!!" },
];
const OFFICES = [
  { bioguideId: "A1", options: ["Agriculture", "Education", "Health", "Taxes", "Veterans", "Other"].map((o) => ({ label: o, value: o })) },
  { bioguideId: "B2", options: ["EDUCATION", "HEALTH CARE", "ECONOMY", "GENERAL"].map((o) => ({ label: o, value: o })) },
];
const AREAS = ["Education", "Health", "Labor and Employment", "Public Lands and Natural Resources", "Taxation"];

type Row = { model: string; task: string; ms: number; cost: number; ok: boolean; output: unknown; error?: string };
const rows: Row[] = [];
const baseUrl = process.env.OPENROUTER_BASE_URL;

async function run(model: string, task: string, fn: (llm: { apiKey: string; model: string }, f: typeof fetch) => Promise<unknown>) {
  let cost = 0;
  let err: string | undefined;
  const f = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    body.usage = { include: true };
    const res = await fetch(url, { ...init, body: JSON.stringify(body) });
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      cost += Number(j.usage?.cost ?? 0);
      if (!res.ok) err = `${res.status} ${JSON.stringify(j.error ?? j).slice(0, 200)}`;
    } catch {
      if (!res.ok) err = `${res.status} ${text.slice(0, 200)}`;
    }
    return new Response(text, { status: res.status, headers: res.headers });
  }) as unknown as typeof fetch;
  const t = Date.now();
  try {
    const output = await fn({ apiKey, model, baseUrl } as { apiKey: string; model: string }, f);
    // A non-OK response the app recovered from (such as a strict 404 then json_object) is a note, not a failure.
    rows.push({ model, task, ms: Date.now() - t, cost, ok: true, output, ...(err ? { error: `recovered from ${err}` } : {}) });
  } catch (e) {
    rows.push({ model, task, ms: Date.now() - t, cost, ok: false, output: null, error: err ?? String(e) });
  }
}

for (const model of models) {
  for (const [i, vent] of VENTS.entries()) {
    await run(model, `questions-${i + 1}`, (llm, f) => groundingQuestions(llm, { vent, recipients: ["Representative Kim", "Senator Padilla"], news: NEWS }, f));
  }
  for (const [i, draft] of DRAFTS.entries()) {
    await run(model, `tighten-${i + 1}`, (llm, f) => tightenSuggestions(llm, { draft, recipients: ["Representative Kim"], maxLength: 2000, news: i === 0 ? NEWS[0] : NEWS[1] }, f));
  }
  for (const [i, d] of DRAFTS.entries()) {
    await run(model, `topics-${i + 1}`, (llm, f) => suggestTopics(llm, d, OFFICES, AREAS, f));
  }
  for (const [i, m] of MOD.entries()) {
    await run(model, `moderation-${i + 1}-expect-${m.expect}`, (llm, f) => classify(llm, { type: "campaign", id: "x", text: m.text }, { fetchImpl: f }));
  }
  await run(model, "research", (llm, f) => researchTopic({ ...llm, researchModel: model }, { name: "Prescription drug prices", area: "Health" }, { fetchImpl: f }));
}

writeFileSync("model-comparison.json", JSON.stringify(rows, null, 2));
console.log("| model | task | ok | seconds | cost $ |\n|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.model} | ${r.task} | ${r.ok ? "yes" : "NO: " + (r.error ?? "").slice(0, 80)} | ${(r.ms / 1000).toFixed(1)} | ${r.cost.toFixed(5)} |`);
