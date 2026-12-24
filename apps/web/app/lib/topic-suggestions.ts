import type { TopicRequest } from "./topics.server";

// A failed router fetcher replaces the editor with its error boundary. Keep this
// optional lookup separate so a dropped connection can't unmount the draft.
export async function requestTopics(message: string, offices: TopicRequest[], signal: AbortSignal) {
  try {
    const response = await fetch("/api/topics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, offices }),
      signal,
    });
    if (!response.ok) return;
    const result = (await response.json()) as { perOffice?: Record<string, string> };
    if (!signal.aborted) return result.perOffice;
  } catch {
    // No suggestion. The person can still choose a topic or let Send pick it.
    return;
  }
}
