// Regenerate after fetching contact-congress master. Read the Git tree, never local edits.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { BIOGUIDE, parseMember } from "./steps.mjs";

const repo = process.argv[2];
if (!repo) throw new Error("Usage: node apps/form-check/src/recaptcha-offices.mjs <contact-congress checkout>");
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const revision = git("rev-parse", "origin/master");
// Narrow the candidates before parsing. A mention in JavaScript or a comment doesn't count.
const files = git("grep", "--all-match", "-il", "-e", "recaptcha", "-e", "senate\\.gov", revision, "--", "members/*.yaml");
const ids = [];
for (const file of files.split("\n")) {
  const { bioguide, steps } = parseMember(git("show", file));
  if (!BIOGUIDE.test(bioguide) || file !== `${revision}:members/${bioguide}.yaml`) throw new Error(`Unexpected member file: ${file}`);
  const visit = steps.find((s) => s.kind === "visit");
  // House messages go through CWC, even where an old web form YAML still exists.
  if (visit && new URL(visit.url).hostname.endsWith(".senate.gov") && steps.some((s) => s.kind === "recaptcha")) ids.push(bioguide);
}
if (!ids.length) throw new Error("No Senate reCAPTCHA steps found. Check the upstream format.");
writeFileSync(new URL("../../../packages/core/src/recaptcha-offices.json", import.meta.url), JSON.stringify(ids.sort(), null, 2) + "\n");
console.log(`Wrote ${ids.length} Senate reCAPTCHA offices from ${revision}`);
