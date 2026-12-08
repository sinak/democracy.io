// Health check for uptime monitoring. Extended in M1 to report relay and database reachability.
export function loader() {
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
