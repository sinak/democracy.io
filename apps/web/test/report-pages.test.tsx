import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, it, vi } from "vitest";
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
    topics: [topic, { ...topic, kind: "issue" as const, name: "School meals", slug: "school-meals" }] },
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
  const actionData = { message: "Education request 1. Remove quotation marks.",
    values: { headline: "Edited headline", "ask-education-0": "Protect 'schools'" } };
  const html = render(<Review {...{ loaderData, actionData } as React.ComponentProps<typeof Review>} />);
  expect(html).toMatch(/<details open/);
  expect(html).toContain('value="Edited headline"');
  expect(html).toContain('value="Protect &#x27;schools&#x27;"');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Publish now/);
  expect(html).toMatch(/<p role="status" tabindex="-1">Education request 1/i);
});
