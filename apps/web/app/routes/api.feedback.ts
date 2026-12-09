// The floating Feedback button posts here and reads JSON back, so a failure
// stays inside the panel (the page and anything typed into it are untouched)
// and a sent report doesn't make the page's own loaders run again.
import type { Route } from "./+types/api.feedback";
import { handleFeedbackPost } from "~/lib/feedback-post.server";

export async function action({ request }: Route.ActionArgs) {
  const r = await handleFeedbackPost(request);
  return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
