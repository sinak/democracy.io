#!/usr/bin/env node
// Files the form check's results as GitHub issues in the private triage repo:
// one "Broken form" issue per office (label broken-form), updated only when its
// problems change, and closed when the form passes again.
// Env: TRIAGE_GITHUB_TOKEN, TRIAGE_REPO ("owner/name"), RUN_URL (optional link to the run).
// Usage: node src/file-issues.mjs report.json
import { readFile, appendFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { problemSignature } from "@dio/form-filler/steps";

export const LABEL = "broken-form";
export const marker = (id) => `<!-- dio-form:${id} -->`;
export const backMarker = (id) => `<!-- dio-form-back:${id} -->`;
/** packages/core/src/no-form-offices.json: offices the site already treats as having no contact form. */
export const NO_FORM_FILE = new URL("../../../packages/core/src/no-form-offices.json", import.meta.url);
const sigMarker = (sig) => `<!-- form-check-sig:${sig} -->`;
export const signatureOf = (problems) => createHash("sha1").update(problemSignature(problems)).digest("hex").slice(0, 12);

export function describe(result, runUrl) {
  const broken = result.problems.filter((p) => p.severity === "broken");
  const warnings = result.problems.filter((p) => p.severity === "warning");
  const lines = [
    `The daily form check found ${broken.length} problem(s) with \`members/${result.bioguide}.yaml\`${result.url ? ` on ${result.url}` : ""}:`,
    "",
    ...broken.map((p) => {
      const extra = [p.missing?.length ? `  - No longer on the form: ${p.missing.map((m) => `\`${m}\``).join(", ")}` : null, p.added?.length ? `  - New on the form: ${p.added.map((m) => `\`${m}\``).join(", ")}` : null].filter(Boolean);
      return [`- ${p.detail}`, ...extra].join("\n");
    }),
  ];
  if (warnings.length) lines.push("", "Also:", ...warnings.map((p) => `- ${p.detail}`));
  if (result.notes?.length) lines.push("", ...result.notes.map((n) => `_${n}_`));
  if (runUrl) lines.push("", `Screenshot and the form's HTML: artifacts of [this run](${runUrl}) (\`form-check-artifacts/${result.bioguide}/\`).`);
  return lines.join("\n");
}

export function createClient({ token, repo, fetchImpl = fetch }) {
  const api = async (method, path, body) => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "democracy.io-form-check", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path.split("?")[0]} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.status === 204 ? null : res.json();
  };
  return {
    async openIssues() {
      const out = [];
      for (let page = 1; page <= 5; page++) {
        const batch = await api("GET", `/issues?state=open&labels=${LABEL}&per_page=100&page=${page}`);
        out.push(...batch.filter((i) => !i.pull_request));
        if (batch.length < 100) break;
      }
      return out;
    },
    async comments(n) {
      const out = [];
      for (let page = 1; page <= 10; page++) {
        const batch = await api("GET", `/issues/${n}/comments?per_page=100&page=${page}`);
        out.push(...batch);
        if (batch.length < 100) break;
      }
      return out;
    },
    isPrivate: async () => (await api("GET", "")).private === true,
    create: (issue) => api("POST", "/issues", issue),
    comment: (n, body) => api("POST", `/issues/${n}/comments`, { body }),
    close: (n) => api("PATCH", `/issues/${n}`, { state: "closed", state_reason: "completed" }),
  };
}

/** Applies a report to GitHub. Returns what it did, for the job summary. */
export async function fileIssues(report, client, { runUrl, names = {}, noForm = new Set() } = {}) {
  if (client.isPrivate && !(await client.isPrivate())) throw new Error("The triage repo isn't private; refusing to file issues there.");
  const open = await client.openIssues();
  const done = { created: [], updated: [], closed: [], unchanged: [], listed: [] };
  // "Form is back" issues for offices no longer on the list (including ones no longer checked at all).
  for (const i of open) {
    const id = i.body?.match(/<!-- dio-form-back:([A-Z0-9]+) -->/)?.[1];
    if (id && !noForm.has(id)) {
      await client.comment(i.number, "This office is no longer on the no-contact-form list. Closing.");
      await client.close(i.number);
      i.closed = true;
      done.closed.push(id);
    }
  }
  for (const r of report.results) {
    // Offices on the no-contact-form list: the site already skips them, so a broken form is
    // expected. Speak up only if the form works again, so the entry can come off the list.
    const back = open.find((i) => !i.closed && i.body?.includes(backMarker(r.bioguide)));
    if (noForm.has(r.bioguide)) {
      const passes = r.status === "ok" || r.status === "warning";
      // A "Broken form" issue from before the office was listed: the list now covers it.
      const stale = open.find((i) => i.body?.includes(marker(r.bioguide)));
      if (stale) {
        await client.comment(stale.number, "This office is now on the no-contact-form list (`packages/core/src/no-form-offices.json`), so the site no longer sends to it. Closing; the form check opens a \"Form is back\" issue if the form starts passing again.");
        await client.close(stale.number);
        done.closed.push(r.bioguide);
      }
      if (back && !passes && r.status === "broken") {
        await client.comment(back.number, "The form check fails again, so the office stays on the no-contact-form list. Closing.");
        await client.close(back.number);
        done.closed.push(r.bioguide);
        continue;
      }
      if (passes && !back) {
        const name = names[r.bioguide] ? `${names[r.bioguide]} (${r.bioguide})` : r.bioguide;
        await client.create({
          title: `Form is back: ${name}`,
          body: `The daily form check passes for \`members/${r.bioguide}.yaml\`${r.url ? ` on ${r.url}` : ""}${runUrl ? ` ([run](${runUrl}))` : ""}, but this office is on the no-contact-form list (\`packages/core/src/no-form-offices.json\`), so the site won't send to it. That check ran against contact-congress master, which live sends use. Send one real TEST message through it, and if it's delivered, remove the entry (docs/ai-fixer.md, \"Offices with no contact form\").\n\n${backMarker(r.bioguide)}`,
          labels: [LABEL],
        });
        done.created.push(r.bioguide);
      } else done.listed.push(r.bioguide);
      continue;
    }
    const issue = open.find((i) => i.body?.includes(marker(r.bioguide)));
    if (r.status === "broken") {
      const sig = signatureOf(r.problems);
      if (!issue) {
        const name = names[r.bioguide] ? `${names[r.bioguide]} (${r.bioguide})` : r.bioguide;
        await client.create({ title: `Broken form: ${name}`, body: `${describe(r, runUrl)}\n\n${marker(r.bioguide)}\n${sigMarker(sig)}`, labels: [LABEL] });
        done.created.push(r.bioguide);
        continue;
      }
      const comments = await client.comments(issue.number);
      const lastSig = [issue.body ?? "", ...comments.map((c) => c.body ?? "")].map((b) => b.match(/form-check-sig:([0-9a-f]+)/)?.[1]).filter(Boolean).at(-1);
      if (lastSig === sig) {
        done.unchanged.push(r.bioguide);
        continue;
      }
      await client.comment(issue.number, `${lastSig ? "The problems changed." : "The daily form check confirms this."}\n\n${describe(r, runUrl)}\n\n${sigMarker(sig)}`);
      done.updated.push(r.bioguide);
    } else if ((r.status === "ok" || r.status === "warning") && issue) {
      // Issues with evidence of failed deliveries stay open: the form looking right doesn't prove messages get through.
      const comments = await client.comments(issue.number);
      const texts = [issue.body ?? "", ...comments.map((c) => c.body ?? "")];
      const lastFailing = texts.findLastIndex((t) => /messages failed in the last|Real deliveries are failing too/.test(t));
      const lastRecovered = texts.findLastIndex((t) => /being delivered again/.test(t));
      if (lastFailing > lastRecovered) {
        if (!comments.some((c) => c.body?.includes("form-check-pass"))) {
          await client.comment(issue.number, `The daily form check now passes${runUrl ? ` ([run](${runUrl}))` : ""}, but this issue came from failed deliveries, so it stays open until messages get through. <!-- form-check-pass -->`);
        }
        done.unchanged.push(r.bioguide);
        continue;
      }
      await client.comment(issue.number, `The daily form check passes again${runUrl ? ` ([run](${runUrl}))` : ""}. Closing; it will reopen as a new issue if the form breaks again.`);
      await client.close(issue.number);
      done.closed.push(r.bioguide);
    }
  }
  return done;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = JSON.parse(await readFile(process.argv[2], "utf8"));
  const { TRIAGE_GITHUB_TOKEN: token, TRIAGE_REPO: repo, RUN_URL: runUrl, GITHUB_STEP_SUMMARY } = process.env;
  const names = {};
  try {
    const list = await (await fetch("https://unitedstates.github.io/congress-legislators/legislators-current.json")).json();
    for (const l of list) names[l.id.bioguide] = `${l.terms.at(-1).type === "sen" ? "Sen." : "Rep."} ${l.name.official_full ?? `${l.name.first} ${l.name.last}`}`;
  } catch {
    /* names are a nicety */
  }
  // Without the list we'd file issues for listed offices and close valid "Form is back" ones: stop instead.
  const noForm = new Set(JSON.parse(await readFile(NO_FORM_FILE, "utf8")).map((o) => o.bioguide));
  const summary = [
    "### Form check",
    "",
    `${report.results.length} forms: ${Object.entries(report.counts).map(([k, v]) => `${v} ${k}`).join(", ")}`,
    "",
    "| Office | Status | Problems |",
    "|---|---|---|",
    ...report.results.filter((r) => r.status !== "ok").map((r) => `| ${names[r.bioguide] ?? r.bioguide} (${r.bioguide}) | ${r.status}${noForm.has(r.bioguide) ? " (no-form list)" : ""} | ${r.problems.filter((p) => p.severity === "broken").map((p) => p.detail.replace(/\|/g, "\\|")).join("<br>") || r.notes.join(" ")} |`),
  ];
  if (!token || !repo) {
    summary.push("", "_TRIAGE_GITHUB_TOKEN or TRIAGE_REPO isn't set, so no issues were filed._");
  } else {
    const done = await fileIssues(report, createClient({ token, repo }), { runUrl, names, noForm });
    summary.push("", `Issues: ${done.created.length} opened, ${done.updated.length} updated, ${done.closed.length} closed, ${done.unchanged.length} unchanged, ${done.listed.length} skipped (no-form list).`);
    console.log(JSON.stringify(done));
  }
  if (GITHUB_STEP_SUMMARY) await appendFile(GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
  else console.log(summary.join("\n"));
}
