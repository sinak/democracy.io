// The greeting and signature every office gets (lib/letter.ts), and what public views keep of it.
import { describe, expect, it } from "vitest";
import { letterBody, letterPreview, placeLine, publicText, signed, storedBody, withoutGreeting } from "../app/lib/letter";
import { officeErrors } from "../app/lib/potc.server";

const jo = { firstName: "Jo", lastName: "Rivera" };
const place = "Chicago, IL";

describe("letterBody", () => {
  it("adds the greeting and a signed closing", () => {
    expect(letterBody("Dear Senator Durbin,", "Please protect public lands.", jo, place)).toBe(
      "Dear Senator Durbin,\n\nPlease protect public lands.\n\nSincerely,\nJo Rivera\nChicago, IL",
    );
  });

  it("finishes a closing the letter already has, instead of adding a second", () => {
    expect(signed("Please act.\n\nSincerely,", jo, place)).toBe("Please act.\n\nSincerely,\nJo Rivera\nChicago, IL");
    expect(signed("Please act.\n\nRespectfully,", jo, place)).toBe("Please act.\n\nRespectfully,\nJo Rivera\nChicago, IL");
    expect(signed("Please act.\n\nThank you for your consideration.", jo, place)).toBe("Please act.\n\nThank you for your consideration.\nJo Rivera\nChicago, IL");
  });

  it("fills in a name placeholder", () => {
    expect(signed("Please act.\n\nSincerely,\n[Your Name]", jo, place)).toBe("Please act.\n\nSincerely,\nJo Rivera\nChicago, IL");
    expect(signed("Please act.\n\nSincerely,\nYour name", jo, place)).toBe("Please act.\n\nSincerely,\nJo Rivera\nChicago, IL");
  });

  it("leaves a letter they already signed, adding only the city", () => {
    expect(signed("Please act.\n\nSincerely,\nJo Rivera", jo, place)).toBe("Please act.\n\nSincerely,\nJo Rivera\nChicago, IL");
    expect(signed("Please act.\n\nSincerely,\nJo Rivera\nChicago, IL", jo, place)).toBe("Please act.\n\nSincerely,\nJo Rivera\nChicago, IL");
    expect(signed("Please act.\n\nBest,\nJo", jo, place)).toBe("Please act.\n\nBest,\nJo\nChicago, IL");
    expect(signed("Please act.\n\nThanks,\n— Jo", jo, place)).toBe("Please act.\n\nThanks,\n— Jo\nChicago, IL");
  });

  it("replaces a greeting line of their own with the office's", () => {
    expect(withoutGreeting("Dear Senator,\n\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("Dear [your legislator],\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("To the Honorable Member of Congress:\n\nPlease act.")).toBe("Please act.");
    // A first sentence that only starts with "Dear" is kept.
    expect(withoutGreeting("Dear friends of mine and I care a lot about this bill, and here is why. Please act.")).toBe(
      "Dear friends of mine and I care a lot about this bill, and here is why. Please act.",
    );
    expect(letterBody("Dear Representative Krishnamoorthi,", "Dear Senator Durbin,\n\nPlease act.\n\nSincerely,", jo, place)).toBe(
      "Dear Representative Krishnamoorthi,\n\nPlease act.\n\nSincerely,\nJo Rivera\nChicago, IL",
    );
  });

  it("builds the place line from the address", () => {
    expect(placeLine({ cityName: "Chicago", stateAbbreviation: "IL" })).toBe("Chicago, IL");
    expect(placeLine({}, "IL")).toBe("IL");
  });
});

describe("publicText", () => {
  it("stores letters without the signature, so public views never hold the sender's name", () => {
    const stored = storedBody("Dear Senator Durbin,", "Please protect public lands.\n\nMy family hikes there.");
    expect(stored).toBe("Dear Senator Durbin,\n\nPlease protect public lands.\n\nMy family hikes there.");
    expect(publicText(stored)).toBe("Please protect public lands.\n\nMy family hikes there.");
  });

  it("keeps text that only looks like a signature", () => {
    const text = "Please act.\n\nSincerely,\nYour constituents in Chicago, IL";
    expect(publicText(storedBody("Dear Senator Durbin,", text))).toBe(text);
  });

  it("leaves letters sent before greetings were stored alone", () => {
    expect(publicText("Please act.")).toBe("Please act.");
  });
});

describe("officeErrors length check", () => {
  const form = (max: number) => ({
    bioguideId: "D000563",
    supported: true,
    elements: [{ value: "$MESSAGE", maxLength: max }],
  });
  it("counts the greeting and signature toward an office's limit", () => {
    const office = { bioguideId: "D000563", name: "Sen. Dick Durbin", greeting: "Dear Senator Durbin," };
    const text = "x".repeat(100);
    const full = letterBody(office.greeting, text, jo, place).length;
    expect(officeErrors([form(full) as never], [office], text, { ...jo }, { place })).toEqual([]);
    expect(officeErrors([form(full - 1) as never], [office], text, { ...jo }, { place })[0]).toMatch(/accepts at most 99 characters/);
  });
});

describe("letterPreview", () => {
  it("shows the signature we add, with placeholders", () => {
    expect(letterPreview("Dear Senator,\n\nPlease act.\n\nSincerely,")).toEqual({ body: "Please act.\n\nSincerely,", tail: "[Your name]\n[Your city, state]", attached: true });
    expect(letterPreview("Please act.")).toEqual({ body: "Please act.", tail: "Sincerely,\n[Your name]\n[Your city, state]", attached: false });
    expect(letterPreview("Please act.\n\nSincerely,\n[Your Name]")).toEqual({ body: "Please act.\n\nSincerely,", tail: "[Your name]\n[Your city, state]", attached: true });
  });
});
