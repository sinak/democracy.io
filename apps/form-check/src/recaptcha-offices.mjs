// Print candidates only. Verify Phantom's batch history before editing the list (docs/ai-fixer.md).
import { execFileSync } from "node:child_process";
import { recaptchaCandidate } from "@dio/form-filler/steps";

const repo = process.argv[2];
if (!repo) throw new Error("Usage: node apps/form-check/src/recaptcha-offices.mjs <contact-congress checkout>");
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const revision = git("rev-parse", "origin/master");
// Narrow the candidates before parsing. An empty grep result is a valid empty list.
let files;
try {
  files = git("grep", "--all-match", "-ilz", "-e", "recaptcha", "-e", "senate\\.gov", revision, "--", "members/*.yaml");
} catch (err) {
  if (err.status !== 1) throw err;
  files = "";
}
const ids = [];
for (const file of files.split("\0").filter(Boolean)) {
  const path = file.slice(revision.length + 1);
  const id = recaptchaCandidate(path, git("show", file));
  if (id) ids.push(id);
}
console.error(`Found ${ids.length} Senate reCAPTCHA candidates at ${revision}. Verify Phantom batch successes before listing.`);
console.log(JSON.stringify(ids.sort(), null, 2));
