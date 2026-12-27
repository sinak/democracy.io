import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, it, vi } from "vitest";
import { SiteCard } from "../app/lib/og/cards";
import Review from "../app/routes/admin.report";
import Reports from "../app/routes/admin.reports";
import { ReportArticle } from "../app/components/report";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const topic = { name: "Education", kind: "policy_area" as const, slug: "education", letters: 10, share: 100,
  change: null, previous: null, copyShare: null, states: [], asks: [{ label: "Expand school meal funding", letters: 10 }] };
const report = {
  month: "2027-01", headline: "Letters about school meals", dek: "People wrote about schools.",
  sections: [], briefs: [], status: "draft", updated_at: "revision",
  stats: { month: "2027-01", total: 10, previous: null, copyShare: null, states: [],
    areas: [topic], topics: [topic, { ...topic, kind: "issue" as const, name: "School meals", slug: "school-meals" }] },
};
function render(element: React.ReactElement) {
  const router = createMemoryRouter([{ path: "/", element }]);
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

it("shows a request once under its area and explains state counts", () => {
  const html = render(<ReportArticle report={report} />);
  expect(html.match(/Expand school meal funding/g)).toHaveLength(1);
  expect(html).toMatch(/states with more people usually send more letters/i);
  expect(html).toContain("School meals");
});

it("heads the review page with the edition, offers a copy button and shows private coverage", () => {
  const loaderData = { report, warnings: [], suggestions: [], preview: "https://example.invalid/link",
    coverage: { read: 8, none: 1, unusable: 2, waiting: 2, excluded: 0 } };
  const html = render(<Review {...{ loaderData } as React.ComponentProps<typeof Review>} />);
  expect(html.match(/<h1\b/g)).toHaveLength(1);
  expect(html).toMatch(/<h1[^>]*>January 2027 · Draft<\/h1>.*<h2[^>]*>Letters about school meals<\/h2>/);
  expect(html).toMatch(/>Copy( link)?<\/button>/);
  expect(html).toMatch(/start over later/i);
  const list = render(<Reports {...{ loaderData: { reports: [report] } } as React.ComponentProps<typeof Reports>} />);
  expect(list).toContain("January 2027 · Draft");
});

it("renders rejected edits in the open form and keeps approval disabled", () => {
  const loaderData = { report, warnings: [], suggestions: [], preview: "https://example.invalid/link" };
  const actionData = { error: true, message: "Education request 1. Remove quotation marks.",
    values: { headline: "Edited headline", "ask-education-0": "Protect 'schools'" } };
  const html = render(<Review {...{ loaderData, actionData } as React.ComponentProps<typeof Review>} />);
  expect(html).toMatch(/<details open/);
  expect(html).toContain('value="Edited headline"');
  expect(html).toContain('value="Protect &#x27;schools&#x27;"');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Publish now/);
  expect(html).toMatch(/<p role="alert"[^>]*>Education request 1/i);
});

it("prints independent shared-text lines at the lead and section thresholds", () => {
  const sections = [{ heading: "Defense", paragraphs: ["People wrote about funding."], topic: "defense", cite: false }];
  const defense = { ...topic, slug: "defense", name: "Armed Forces and National Security", letters: 100 };
  for (const [copyShare, lines] of [[90, 2], [50, 2], [40, 1], [30, 0]] as const) {
    const stats = { ...report.stats, total: 100, topics: [{ ...defense, copyShare }] };
    const html = render(<ReportArticle report={{ ...report, sections, stats }} />);
    expect(html.split(`About ${copyShare}% of Armed Forces and National Security letters used shared text.`).length - 1).toBe(lines);
  }
  const stats = { ...report.stats, copyShare: 100, topics: [{ ...topic, copyShare: 0 }] };
  const html = render(<ReportArticle report={{ ...report, stats }} />);
  expect(html).toMatch(/<header.*Nearly all.*shared text.*<\/header>/);
  expect(html).toContain("Few or no letters used shared text.");
  expect(html).not.toMatch(/under 5%/i);
  expect(html).not.toMatch(/About (0|100)%/i);
  expect(html).toContain("A person reviews every edition before it is published.");
  expect(html).toMatch(/<a[^>]*class="[^"]*underline[^"]*"[^>]*>Education/);
});

it("distinguishes live coverage from the private waiting count and explains preview revocation", () => {
  const loaderData = { report: { ...report, waiting: 7 }, warnings: [], suggestions: [], preview: "https://example.invalid/link",
    coverage: { read: 10, none: 0, unusable: 0, waiting: 0, excluded: 0 } };
  const html = render(<Review {...{ loaderData } as React.ComponentProps<typeof Review>} />);
  expect(html).toContain("7 letters were waiting when this draft was made. Start over to include them.");
  expect(html).toMatch(/Start over.*Unpublish/);
  expect(html.match(/id="content"/g)).toHaveLength(1);
  const approved = { ...loaderData, report: { ...report, status: "approved" }, published: true };
  const publicReview = render(<Review {...{ loaderData: approved } as React.ComponentProps<typeof Review>} />);
  expect(publicReview).toMatch(/15 minutes.*up to an hour/);
});

it("omits empty topic lists and lets editors discard changes and remove news links", () => {
  const empty = { ...report, stats: { ...report.stats, topics: [], areas: [] } };
  expect(render(<ReportArticle report={empty} />)).not.toContain("<ol");
  const loaderData = { report: { ...report, sections: [
    { heading: "Schools", topic: "education", paragraphs: ["Funding."], cite: true },
    { heading: "Total", topic: "", paragraphs: ["Letters."], cite: false }],
    briefs: [{ slug: "education", sources: [{ title: "Calendar", url: "https://example.invalid/calendar" }] }] },
    warnings: [], suggestions: [], preview: "" };
  const show = (values?: Record<string, string>) => render(<Review {...{ loaderData,
    actionData: values && { message: "Invalid headline", error: true, values } } as React.ComponentProps<typeof Review>} />);
  expect(show().match(/<input[^>]*name="cite-0"[^>]*>/)?.[0]).toContain("checked");
  const error = show({ headline: "" });
  expect(error).toContain("Discard changes");
  expect(error.match(/<input[^>]*name="cite-0"[^>]*>/)?.[0]).not.toContain("checked");
  expect(error).not.toContain('name="cite-1"');
  expect(error).toMatch(/role="alert"[^>]*text-danger/);
});


it("softens seat dots for a report without changing regular site cards", () => {
  const props = { eyebrow: "Monthly report", headline: "Letters about school funding and the proposed changes to school meals", sub: "School meals" };
  expect(renderToStaticMarkup(<SiteCard {...props} report />)).toContain("opacity:0.22");
  expect(renderToStaticMarkup(<SiteCard {...props} />)).toContain("opacity:0.9");
});

it("gives manual copy instructions a full row below the link", () => {
  const loaderData = { report, warnings: [], suggestions: [], preview: "https://example.invalid/link" };
  const html = render(<Review {...{ loaderData } as React.ComponentProps<typeof Review>} />);
  expect(html).not.toContain("7.5rem");
});

it("gives one lead line and adds a section note only when the section leaves the share out", () => {
  const defense = { ...topic, slug: "defense", name: "Defense", letters: 100, copyShare: 90 };
  const stats = { ...report.stats, total: 200, copyShare: 50, topics: [defense] };
  const note = "About 90% of Defense letters used shared text.";
  const page = (paragraph: string) => render(<ReportArticle report={{ ...report, stats,
    sections: [{ heading: "Defense bill", paragraphs: [paragraph], topic: "defense", cite: false }] }} />);
  const header = (html: string) => html.slice(0, html.indexOf("</header>"));
  const stated = page("Defense led the month. About 90% used shared text.");
  expect(header(stated).match(/used shared text/g)).toHaveLength(1);
  expect(header(stated)).toContain(note);
  expect(stated.split(note)).toHaveLength(2);
  for (const text of ["Defense made up 90% of letters.", "About 40% used shared text."])
    expect(page(text).split(note), text).toHaveLength(3);
  const overall = render(<ReportArticle report={{ ...report, stats: { ...stats, topics: [{ ...defense, copyShare: 10 }] } }} />);
  expect(header(overall)).toContain("About 50% of letters used shared text.");
});
