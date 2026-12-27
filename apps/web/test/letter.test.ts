// The greeting and signature every office gets (lib/letter.ts), and what public views keep of it.
import { describe, expect, it } from "vitest";
import { letterBody, letterPreview, placeLine, publicText, signed, storedBody, substantive, withoutGreeting } from "../app/lib/letter";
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
  it.each(["\u2028", "\u2029", "\u0085"])("never reads the line after a greeting as part of it (case %#)", (br) => {
    const text = "Dear Senator" + br + "Only if amended,\nplease vote yes.";
    expect(withoutGreeting(text)).toBe(text);
    const shown = publicText(storedBody("Dear Sen. Test,", "Dear Senator" + br + "Vote no,\n" + jo.firstName + " " + jo.lastName, jo));
    expect(shown).toContain("Vote no");
    expect(shown).not.toContain(jo.lastName);
  });

  it("still removes a signature split across two lines by a Unicode break", () => {
    const stored = storedBody("", "1\n" + jo.firstName + "\u2028" + jo.lastName, jo);
    expect(stored === "\n\n1").toBe(true);
  });

  it.each(["\u2028", "\u2029", "\u0085", "\r"])("removes a signature after a line break (case %#)", (br) => {
    const body = "1" + br + "2";
    const signature = jo.firstName + " " + jo.lastName;
    const stored = storedBody("", body + br + signature + br + place, jo);
    expect(stored === "\n\n" + body).toBe(true);
  });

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

describe("letter edge cases from review", () => {
  it("keeps prose that only looks like a greeting, and drops greetings with abbreviations", () => {
    expect(withoutGreeting("Senators should fund our clinics,\nnot close them.")).toBe("Senators should fund our clinics,\nnot close them.");
    expect(withoutGreeting("Dear Sen. Durbin,\n\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("Rep. Kim,\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("Members of Congress:\nDear Senator,\n\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("Dear Senator\n\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("Dear Senator, iPads for every school.")).toBe("iPads for every school.");
    expect(withoutGreeting("Please fund.\n\n[State funding for hospitals]")).toBe("Please fund.\n\n[State funding for hospitals]");
    expect(withoutGreeting("Please fund.\n\nSincerely,\n[Your name], [Your city]")).toBe("Please fund.\n\nSincerely,");
    expect(withoutGreeting("Please fund.\n\n[First Name] [Last Name]")).toBe("Please fund.");
  });

  it("signs a letter whose last sentence starts with their name, or with their first name as a word", () => {
    expect(signed("Jo Rivera Elementary needs funding.", jo, place)).toBe("Jo Rivera Elementary needs funding.\n\nSincerely,\nJo Rivera\nChicago, IL");
    const will = { firstName: "Will", lastName: "Green" };
    expect(signed("Thank you for your time.\nWill you vote yes?", will, place)).toMatch(/\n\nSincerely,\nWill Green\nChicago, IL$/);
    expect(signed("Please act.\n\nSincerely,\n\nJo", jo, place)).toBe("Please act.\n\nSincerely,\n\nJo\nChicago, IL");
    expect(signed("Please act.\n\nSincerely,\nJo Rivera\nChicago, Illinois", jo, place)).toBe("Please act.\n\nSincerely,\nJo Rivera\nChicago, Illinois");
  });

  it("treats a message of placeholders as empty", () => {
    expect(substantive("[Your full name]")).toBe("");
    expect(substantive("Dear Senator,\n\nSincerely,\n[Your full name]")).toBe("");
    expect(substantive("Please act.")).toBe("Please act.");
  });

  it("keeps a signature they typed out of what we store, but sends it to the office", () => {
    const text = "Please act.\n\nSincerely,\nJo M. Rivera";
    expect(storedBody("Dear Senator Durbin,", text, jo)).toBe("Dear Senator Durbin,\n\nPlease act.\n\nSincerely,");
    expect(publicText(storedBody("Dear Senator Durbin,", text, jo))).toBe("Please act.");
    expect(letterBody("Dear Senator Durbin,", text, jo, place)).toContain("Jo M. Rivera\nChicago, IL");
    expect(storedBody("Dear Senator Durbin,", "Please act.\n\nJo Rivera\nChicago, IL", jo)).toBe("Dear Senator Durbin,\n\nPlease act.");
    // A mention of a name in the letter stays.
    expect(storedBody("Dear Senator Durbin,", "Please act. My neighbor Jo and I hike there.", jo)).toBe("Dear Senator Durbin,\n\nPlease act. My neighbor Jo and I hike there.");
    expect(storedBody("Dear Senator Durbin,", "Please act.\n\nThanks,\nP.S. Visit the park this week.", jo)).toContain("P.S. Visit");
  });
});

describe("letter edge cases from the third review", () => {
  it("never drops letter text under a closing that isn't a signature, and keeps a P.S.", () => {
    expect(storedBody("Dear S,", "Please act.\n\nThank you.\nPlease vote yes.", jo)).toBe("Dear S,\n\nPlease act.\n\nThank you.\nPlease vote yes.");
    expect(storedBody("Dear S,", "Please act.\n\nSincerely,\nJo Rivera\nP.S. Please vote yes.", jo)).toBe("Dear S,\n\nPlease act.\n\nSincerely,\nP.S. Please vote yes.");
    expect(storedBody("Dear S,", "We need:\nGreen energy\nClean water", { firstName: "Will", lastName: "Green" })).toBe("Dear S,\n\nWe need:\nGreen energy\nClean water");
  });

  it("drops longer sign-offs, one-line ones and names written without a space", () => {
    expect(storedBody("Dear S,", "Please act.\n\nSincerely,\nJo M. Rivera\n123 Main St\nChicago, IL 60601\n(312) 555-0199", jo)).toBe("Dear S,\n\nPlease act.\n\nSincerely,");
    expect(storedBody("Dear S,", "Please act.\n\nJo M. Rivera\n123 Main St\nChicago, IL 60601", jo)).toBe("Dear S,\n\nPlease act.");
    expect(storedBody("Dear S,", "Please act.\n\nSincerely, Jo M. Rivera", jo)).toBe("Dear S,\n\nPlease act.\n\nSincerely,");
    expect(storedBody("Dear S,", "Please act.\n\n王明", { firstName: "明", lastName: "王" })).toBe("Dear S,\n\nPlease act.");
  });

  it("doesn't sign twice, and refuses a greeting or sign-off with no message", () => {
    expect(signed("Please act.\n\nSincerely,\n王明", { firstName: "明", lastName: "王" }, place)).toBe("Please act.\n\nSincerely,\n王明\nChicago, IL");
    expect(signed("Please act.\n\nSincerely,\nJo M. Rivera\nChicago, IL", jo, place)).toBe("Please act.\n\nSincerely,\nJo M. Rivera\nChicago, IL");
    expect(signed("Please act.\n\nSincerely, Jo M. Rivera", jo, place)).toBe("Please act.\n\nSincerely, Jo M. Rivera\nChicago, IL");
    expect(substantive("Dear Senator,")).toBe("");
    expect(substantive("Dear Senator,\n\nSincerely,\nJo Rivera\nChicago, IL", jo)).toBe("");
    expect(withoutGreeting("Dear Del. Norton,\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("Dear Sen. Durbin\n\nPlease act.")).toBe("Please act.");
    expect(withoutGreeting("Please act.\n\n[City, State ZIP]")).toBe("Please act.");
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
