#!/usr/bin/env node
// Usage:
//   node src/cli.mjs --repo ../contact-congress                    # every current senator
//   node src/cli.mjs --repo ../contact-congress --members S001150,L000577
//   node src/cli.mjs --file ../contact-congress/members/S001150.yaml
// Options: --out report.json  --artifacts dir  --concurrency 4  --fail-on-broken
// Set FORM_CHECK_CHROMIUM to use an existing Chromium binary.
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { BIOGUIDE, parseMember } from "@dio/form-filler/steps";
import { checkMember } from "./check.mjs";

const LEGISLATORS_URL = "https://unitedstates.github.io/congress-legislators/legislators-current.json";

const { values } = parseArgs({
  options: {
    repo: { type: "string", default: "contact-congress" },
    members: { type: "string", default: "senate" },
    file: { type: "string", multiple: true },
    out: { type: "string" },
    artifacts: { type: "string" },
    concurrency: { type: "string", default: "4" },
    "fail-on-broken": { type: "boolean", default: false },
  },
});

async function currentSenators() {
  const res = await fetch(LEGISLATORS_URL);
  if (!res.ok) throw new Error(`Couldn't load current legislators: HTTP ${res.status}`);
  const list = await res.json();
  return list.filter((l) => l.terms.at(-1)?.type === "sen").map((l) => l.id.bioguide);
}

async function targets() {
  if (values.file?.length) return values.file.map((f) => resolve(f));
  const repo = resolve(values.repo);
  const ids = values.members === "senate" ? await currentSenators() : values.members.split(",").map((s) => s.trim()).filter(Boolean);
  const files = [];
  for (const id of ids) {
    const f = join(repo, "members", `${id}.yaml`);
    if (BIOGUIDE.test(id) && existsSync(f)) files.push(f);
    else missing.push(id);
  }
  return files;
}

const missing = [];
const files = await targets();
// The browser visits outside websites, so keep Chromium's sandbox on (FORM_CHECK_SANDBOX=0 turns it off).
const browser = await chromium.launch({ executablePath: process.env.FORM_CHECK_CHROMIUM || undefined, chromiumSandbox: process.env.FORM_CHECK_SANDBOX !== "0" });
const results = missing.map((id) => ({ bioguide: id, status: "error", problems: [], notes: ["No YAML file for this office in contact-congress."], checkedAt: new Date().toISOString() }));
const queue = [...files];
const workers = Array.from({ length: Math.max(1, Number(values.concurrency) || 4) }, async () => {
  for (let f = queue.shift(); f; f = queue.shift()) {
    let member;
    try {
      member = parseMember(await readFile(f, "utf8"));
    } catch (e) {
      results.push({ bioguide: f.split("/").pop().replace(/\.yaml$/, ""), status: "broken", problems: [{ severity: "broken", kind: "invalid_yaml", detail: e.message }], notes: [], checkedAt: new Date().toISOString() });
      continue;
    }
    const started = Date.now();
    const r = await checkMember(browser, member, { artifactsDir: values.artifacts }).catch((e) => ({
      bioguide: member.bioguide,
      status: "error",
      problems: [],
      notes: [`The checker itself failed: ${e.message.split("\n")[0]}`],
      checkedAt: new Date().toISOString(),
    }));
    results.push(r);
    console.log(`${r.status.padEnd(8)} ${member.bioguide}  ${((Date.now() - started) / 1000).toFixed(0)}s  ${r.problems.filter((p) => p.severity === "broken").map((p) => p.detail).join(" | ")}`);
  }
});
await Promise.all(workers);
await browser.close();

results.sort((a, b) => a.bioguide.localeCompare(b.bioguide));
const counts = results.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
console.log(`\n${results.length} forms: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`);
if (values.out) await writeFile(values.out, JSON.stringify({ checkedAt: new Date().toISOString(), counts, results }, null, 2));
if (values["fail-on-broken"] && counts.broken) process.exit(1);
