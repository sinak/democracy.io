import { afterEach, expect, it, vi } from "vitest";
import { requestTopics } from "../app/lib/topic-suggestions";
import { env } from "../app/lib/config.server";
import { action } from "../app/routes/api.topics";
import { freshDb } from "./helpers/d1";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const offices = [{ bioguideId: "S000001", options: [{ label: "Other", value: "GEN" }, { label: "Education", value: "ED" }] }];
const draft = "Please provide more funding for public education.";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["a lost connection", async () => { throw new TypeError("offline"); }],
  ["an HTTP failure", async () => Response.json({ perOffice: { S000001: "ED" } }, { status: 503 })],
  ["an unreadable response", async () => new Response("<html>")],
] as const)("returns no topic suggestions after %s", async (_, response) => {
  vi.stubGlobal("fetch", response);
  await expect(requestTopics(draft, offices, new AbortController().signal)).resolves.toBeUndefined();
});

it("discards suggestions for an outdated draft even if the response arrives after cancellation", async () => {
  const controller = new AbortController();
  vi.stubGlobal("fetch", async () => Response.json({ perOffice: { S000001: "ED" } }));
  const pending = requestTopics(draft, offices, controller.signal);
  controller.abort();
  expect(await pending).toBeUndefined();
});

it("uses the office option selected by the topics endpoint", async () => {
  const local = await freshDb();
  env.DB = local.db;
  try {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url !== "/api/topics" || init.method !== "POST") return new Response(null, { status: 404 });
      const request = new Request(new URL(url, "https://democracy.io"), init);
      return action({ request } as Parameters<typeof action>[0]);
    });
    expect(await requestTopics(draft, offices, new AbortController().signal)).toEqual({ S000001: "ED" });
  } finally {
    await local.dispose();
  }
});
