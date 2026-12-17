import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { CampaignCard } from "../app/components/campaign-card";
import { formatDay, useTimeZone } from "../app/lib/time-zone";
import { withForeignDefaults } from "./helpers/foreign-defaults";

// The server prints numbers and dates in US English and UTC. The browser's first
// render has to print the very same text, whatever the visitor's language, region
// or time zone, or React discards the server's page (error 418, triage #69 and #94).

function render(page: React.ReactNode) {
  const router = createMemoryRouter([{ path: "/", element: page }]);
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

it("prints a campaign card's count the same in a German browser", async () => {
  const card = { slug: "schools", title: "Schools", summary: null, topic: null, count: 1936, organizer: null };
  const html = await withForeignDefaults(() => render(<CampaignCard c={card} />));
  expect(html).toContain(">1,936</span>");
});

it("prints dates in UTC until the page has hydrated, then in the viewer's zone", async () => {
  const evening = "2026-12-16T03:00:00Z"; // still Dec 15 across the United States
  function Day() {
    return <p>{formatDay(evening, useTimeZone())}</p>;
  }
  // First render, on the server and in the browser alike: no effect has run yet.
  expect(await withForeignDefaults(() => renderToStaticMarkup(<Day />))).toBe("<p>Dec 16, 2026</p>");
  expect(formatDay(evening, "America/Los_Angeles")).toBe("Dec 15, 2026");
});

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/** The text between a call's parentheses, starting just after the opening one. */
function callArgs(code: string, from: number) {
  let depth = 1;
  let i = from;
  for (; i < code.length && depth > 0; i++) {
    if (code[i] === "(") depth++;
    else if (code[i] === ")") depth--;
  }
  return code.slice(from, i - 1);
}

it("never formats a number or date with the device's own locale or time zone", () => {
  const app = new URL("../app", import.meta.url).pathname;
  const problems: string[] = [];
  for (const file of sources(app)) {
    const code = readFileSync(file, "utf8");
    const at = (index: number) => `${relative(app, file)}:${code.slice(0, index).split("\n").length}`;
    for (const m of code.matchAll(/\.toLocale(Date|Time)?String\(/g)) {
      const args = callArgs(code, m.index + m[0].length);
      if (!args.trim()) problems.push(`${at(m.index)} names no locale: pass "en-US"`);
      else if (m[1] && !args.includes("timeZone")) problems.push(`${at(m.index)} names no timeZone: pass one (useTimeZone() in a page)`);
    }
    for (const m of code.matchAll(/Intl\.DateTimeFormat\(/g)) {
      const end = m.index + m[0].length;
      const args = callArgs(code, end);
      // Asking the browser which zone it is in (inside an effect) is the one fair use of the defaults.
      const asksZone = code.slice(end + args.length + 1).startsWith(".resolvedOptions()");
      if (!asksZone && !args.includes("timeZone")) problems.push(`${at(m.index)} names no timeZone`);
    }
  }
  expect(problems).toEqual([]);
});
