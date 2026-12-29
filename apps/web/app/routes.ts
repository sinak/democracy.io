import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("health", "routes/health.ts"),
  route("visits-frame", "routes/visits-frame.ts"),
  // Send flow
  route("write", "routes/write.tsx"),
  route("sent", "routes/sent.tsx"),
  route("resend", "routes/resend.ts"),
  route("copy", "routes/copy.tsx"),
  route("api/topics", "routes/api.topics.ts"),
  route("api/words", "routes/api.words.ts"),
  route("api/address-suggest", "routes/api.address-suggest.ts"),
  route("api/transcribe", "routes/api.transcribe.ts"),
  // Embeddable forms (docs/embed.md)
  route("embed", "routes/embed.tsx"),
  route("embed-code", "routes/embed-code.tsx"),
  // Campaigns
  route("campaigns", "routes/campaigns-index.tsx"),
  route("campaigns/new", "routes/campaigns-new.tsx"),
  route("c/:slug", "routes/campaign.tsx"),
  route("c/:slug/edit", "routes/campaign-edit.tsx"),
  route("c/:slug/stats", "routes/campaign-stats.tsx"),
  route("c/:slug/stats.csv", "routes/campaign-stats-csv.ts"),
  // Assistants (MCP)
  route("mcp", "routes/mcp.ts"),
  route("confirm", "routes/confirm.tsx"),
  route("assistants", "routes/assistants.tsx"),
  // Topics
  route("topics", "routes/topics-index.tsx"),
  route("topics/:slug", "routes/topic.tsx"),
  route("reports", "routes/reports.tsx"),
  route("reports/:month.csv", "routes/report-csv.ts"),
  route("reports/:month", "routes/report.tsx"),
  route("admin/reports", "routes/admin.reports.tsx"),
  route("admin/reports/:month", "routes/admin.report.tsx"),
  route("admin/issues", "routes/admin.issues.tsx"),
  route("admin/feedback", "routes/admin.feedback.tsx"),
  route("admin/sends", "routes/admin.sends.tsx"),
  // Accounts and profiles
  route("sign-in", "routes/sign-in.tsx"),
  route("auth/verify", "routes/auth.verify.tsx"),
  route("welcome", "routes/welcome.tsx"),
  route("account", "routes/account.tsx"),
  route("account/export", "routes/account.export.ts"),
  route("u/:handle", "routes/profile.tsx"),
  route("privacy", "routes/privacy.tsx"),
  route("about", "routes/about.tsx"),
  // Feedback and error tracking
  route("feedback", "routes/feedback.tsx"),
  route("api/feedback", "routes/api.feedback.ts"),
  route("api/site-survey", "routes/api.site-survey.ts"),
  route("api/errors", "routes/api.errors.ts"),
  route("api/diag", "routes/api.diag.ts"),
  route("api/csp-report", "routes/api.csp-report.ts"),
  route("terms", "routes/terms.tsx"),
  // SEO pages
  route("legislators", "routes/legislators-index.tsx"),
  route("legislators/:state", "routes/legislators-state.tsx"),
  route("senator/:slug", "routes/legislator.tsx", { id: "senator" }),
  route("representative/:slug", "routes/legislator.tsx", { id: "representative" }),
  route("l/:bioguideId", "routes/legislator-by-id.ts"),
  route("sitemap.xml", "routes/sitemap.ts"),
  route("robots.txt", "routes/robots.ts"),
  // Share images for link previews (lib/og/meta.ts)
  route("og/:kind/:file", "routes/og.ts"),
] satisfies RouteConfig;
