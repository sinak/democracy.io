// People can type before the page's scripts start. These tests fill the server's HTML in first, then start React on it.
import { act, useLayoutEffect, type ComponentProps } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import Write from "../app/routes/write";

vi.mock("cloudflare:workers", () => ({ waitUntil: () => {}, env: {} }));
// A browser page, in place before React loads. (Vitest's own jsdom setting can't load the route's server code.)
await vi.hoisted(async () => {
  const { JSDOM } = await import("jsdom");
  const { window } = new JSDOM("<!doctype html><body></body>", { url: "https://democracy.io/write", pretendToBeVisual: true });
  vi.stubGlobal("window", window);
  for (const name of ["document", "navigator", "location", "requestAnimationFrame", "cancelAnimationFrame"] as const) vi.stubGlobal(name, window[name]);
});

type Data = ComponentProps<typeof Write>["loaderData"];
const office = {
  bioguideId: "Z000001", name: "Representative C", label: "Representative C (IL-4)", honorific: "Rep. C", supported: true, noForm: null,
  contactUrl: undefined, phone: null, website: null, checked: true, topics: [], maxLength: 2000, subjectLimit: 100,
  greeting: "Dear Representative C,", fields: undefined,
};
const data = {
  token: "token", place: "City, IL", address: { label: "test", state: "IL", unit: "none", units: false }, offices: [office],
  relayDown: false, membersChanging: false, houseUnknown: false, prefixes: ["Mr.", "Ms."], phoneRequired: false,
  toMissing: null, toBlocked: null, topicName: null, topicSlug: null, restrictedTo: null, signedIn: false, userEmail: null,
  saved: null, facts: [], campaign: null, mode: "as-written", start: {}, startHref: "/",
} as unknown as Data;
const campaign = {
  slug: "schools", title: "Schools", versionId: "v2", templateHash: "hash", subject: "New subject", letter: "The organizer's new letter.",
  allowStories: true, showPublicLetters: false, askForUpdates: false, closes: null,
};

let root: Root | undefined;
const errors: unknown[] = [];
beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  errors.length = 0;
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const subject = () => document.querySelector<HTMLInputElement>('input[name="subject"]')!;
const message = () => document.querySelector<HTMLTextAreaElement>("#message")!;
const vent = () => document.querySelector<HTMLTextAreaElement>("#vent")!;
const recipient = () => document.querySelector<HTMLInputElement>('input[name="to"]')!;

/** Shows the server's HTML, lets `early` act on it, then starts React. `atStart` runs as React takes over, before its other effects. */
async function open(loaderData: Data, early: () => void, atStart?: () => void) {
  function Page() {
    useLayoutEffect(() => atStart?.(), []);
    return <Write {...({ loaderData } as ComponentProps<typeof Write>)} />;
  }
  const page = () => <RouterProvider router={createMemoryRouter([{ path: "/", element: <Page /> }])} />;
  const box = document.body.appendChild(document.createElement("div"));
  box.innerHTML = renderToString(page());
  early();
  await act(async () => {
    root = hydrateRoot(box, page(), { onRecoverableError: (e) => errors.push(e) });
  });
  expect(errors).toEqual([]);
}

/** A change anywhere on the page redraws it, which is when early words used to disappear. */
async function untickRecipient() {
  await act(async () => recipient().click());
  expect(recipient().checked).toBe(false);
}

it("keeps a subject, message and note typed before the page starts", async () => {
  await open(data, () => {
    subject().value = "Early subject";
    message().value = "Early message";
    vent().value = "Early note";
  });
  await untickRecipient();
  expect(subject().value).toBe("Early subject");
  expect(message().value).toBe("Early message");
  expect(vent().value).toBe("Early note");
  expect(document.querySelector("#msg-count")!.textContent).toMatch(/^13 of /);
});

it("keeps a topic's subject when nothing was typed", async () => {
  await open({ ...data, topicName: "Schools" } as Data, () => {});
  await untickRecipient();
  expect(subject().value).toBe("Schools");
  expect(message().value).toBe("");
});

it("shows the organizer's new letter, not an older one the browser restored", async () => {
  await open({ ...data, campaign, mode: "own" } as unknown as Data, () => {
    subject().value = "Old subject";
    message().value = "The organizer's old letter.";
  });
  await untickRecipient();
  expect(subject().value).toBe("New subject");
  expect(message().value).toBe("The organizer's new letter.");
});

it("adds a saved fact tapped as the page starts to the early note", async () => {
  await open(
    { ...data, signedIn: true, facts: ["I teach third grade"] } as Data,
    () => {
      vent().value = "Early note";
    },
    () => [...document.querySelectorAll("button")].find((b) => b.textContent === "+ I teach third grade")!.click(),
  );
  expect(vent().value).toBe("Early note. I teach third grade");
});
