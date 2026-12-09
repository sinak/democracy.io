// Tries "Find your words" on short, sparse notes: the edits and the fuller version.
// Usage (from apps/web): npx tsx scripts/try-fuller.ts [model-id]
// Reads OPENROUTER_API_KEY from .dev.vars or the environment; never prints it.
import { readFileSync } from "node:fs";
import { DEFAULT_QUESTIONS, assembleOwnWords, canOfferFuller, fullerDraft, tightenSuggestions, wordCount } from "../app/lib/socratic.server";

function key(): string {
  try {
    const m = readFileSync(".dev.vars", "utf8").match(/^OPENROUTER_API_KEY\s*=\s*"?([^"\n]+)"?/m);
    if (m) return m[1].trim();
  } catch {}
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  throw new Error("No OPENROUTER_API_KEY in .dev.vars or the environment.");
}

const llm = { apiKey: key(), model: process.argv[2] ?? "openai/gpt-6-luna" };
const CASES = [
  { place: "San Francisco, CA", to: ["Senator Padilla", "Senator Schiff", "Representative Pelosi"], vent: "poker flats", answers: ["", "protect it", ""] },
  { place: "San Francisco, CA", to: ["Senator Padilla", "Senator Schiff"], vent: "I care about Poker Flat and want it kept the way it is", answers: [] },
  { place: "Columbus, OH", to: ["Senator Moreno", "Representative Beatty"], vent: "insulin is too expensive", answers: ["", "cap the price", ""] },
  { place: "Austin, TX", to: ["Senator Cornyn"], vent: "stop cutting snap", answers: [] },
  {
    place: "Denver, CO",
    to: ["Senator Bennet"],
    vent: "school counselors",
    answers: ["my son waited 3 weeks to see one", "support the counselor bill", ""],
    news: { id: "edu", topic: "School counselor funding", summary: "The House Education and Workforce Committee scheduled a markup of H.R. 4821, the School Counselor Workforce Act, for December 10, 2026. The Senate has no companion bill yet." },
  },
  { place: "Fresno, CA", to: ["Representative Valadao"], vent: "I'm a nurse and we are so short staffed", answers: ["", "pass safe staffing ratios", ""] },
  { place: "Raleigh, NC", to: ["Senator Tillis", "Senator Budd", "Representative Ross"], vent: "school funding", answers: ["", "", "yes"] },
  { place: "Tucson, AZ", to: ["Senator Kelly"], vent: "what is going on with the border, I don't know what to think", answers: [] },
];

for (const c of CASES) {
  const answers = c.answers.map((answer, i) => ({ question: DEFAULT_QUESTIONS[i], answer }));
  const draft = assembleOwnWords(c.vent, answers);
  const t0 = Date.now();
  const [edits, fuller] = await Promise.all([
    tightenSuggestions(llm, { draft, recipients: c.to, maxLength: 3000, news: c.news ?? null }).catch((e) => `ERROR ${e.message}`),
    canOfferFuller(draft, 3000) ? fullerDraft(llm, { onReject: (why, text) => console.log(`\n[REJECTED: ${why}]\n${text}`), draft, answers, recipients: c.to, place: c.place, maxLength: 3000, news: c.news ?? null }).catch((e) => `ERROR ${e.message}`) : null,
  ]);
  console.log("=".repeat(80));
  console.log(`NOTE (${wordCount(draft)} words, ${c.place}):\n${draft}`);
  console.log(`\nEDITS: ${JSON.stringify(edits)}`);
  console.log(`\nFULLER (${typeof fuller === "string" ? wordCount(fuller) : 0} words, ${Date.now() - t0} ms):\n${fuller}`);
}
