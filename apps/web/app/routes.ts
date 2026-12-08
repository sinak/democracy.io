import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("health", "routes/health.ts"),
  route("write", "routes/write.tsx"),
  route("sent", "routes/sent.tsx"),
  route("api/topics", "routes/api.topics.ts"),
  route("legislators", "routes/legislators-index.tsx"),
  route("legislators/:state", "routes/legislators-state.tsx"),
  route("senator/:slug", "routes/legislator.tsx", { id: "senator" }),
  route("representative/:slug", "routes/legislator.tsx", { id: "representative" }),
  route("l/:bioguideId", "routes/legislator-by-id.ts"),
  route("sitemap.xml", "routes/sitemap.ts"),
  route("robots.txt", "routes/robots.ts"),
] satisfies RouteConfig;
