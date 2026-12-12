import { describe, expect, it } from "vitest";
import { crossSiteBlocked } from "../app/lib/cross-site.server";
import { officeErrors, prefixOptions, type LegislatorForm } from "../app/lib/potc.server";

describe("crossSiteBlocked", () => {
  const post = (headers: Record<string, string>, path = "/write") =>
    new Request(`https://democracy.io${path}`, { method: "POST", headers });

  it("lets same-origin posts and reads through", () => {
    expect(crossSiteBlocked(post({ "Sec-Fetch-Site": "same-origin", Origin: "https://democracy.io" }))).toBe(false);
    expect(crossSiteBlocked(post({}))).toBe(false);
    expect(crossSiteBlocked(new Request("https://democracy.io/write", { headers: { "Sec-Fetch-Site": "cross-site" } }))).toBe(false);
  });

  it("blocks posts from other sites, including sibling subdomains", () => {
    expect(crossSiteBlocked(post({ "Sec-Fetch-Site": "cross-site" }))).toBe(true);
    expect(crossSiteBlocked(post({ "Sec-Fetch-Site": "same-site" }))).toBe(true);
    expect(crossSiteBlocked(post({ Origin: "https://evil.example" }))).toBe(true);
  });

  it("leaves the MCP endpoint open to servers", () => {
    expect(crossSiteBlocked(post({ Origin: "https://evil.example" }, "/mcp"))).toBe(false);
  });
});

describe("officeErrors", () => {
  const form = (bioguideId: string, opts: { max?: number; prefixes?: string[]; phone?: boolean; supported?: boolean } = {}): LegislatorForm => ({
    bioguideId,
    supported: opts.supported ?? true,
    defunct: false,
    elements: [
      { value: "$MESSAGE", maxLength: opts.max },
      ...(opts.prefixes ? [{ value: "$NAME_PREFIX", optionsHash: opts.prefixes }] : []),
      ...(opts.phone ? [{ value: "$PHONE" }] : []),
    ] as LegislatorForm["elements"],
  });
  const office = (bioguideId: string) => ({ bioguideId, name: `Rep ${bioguideId}`, greeting: "Dear Rep," });

  it("counts the greeting against each office's length limit", () => {
    const forms = [form("A", { max: 100 })];
    expect(officeErrors(forms, [office("A")], "x".repeat(89), {})).toEqual([]);
    expect(officeErrors(forms, [office("A")], "x".repeat(90), {})[0]).toMatch(/at most 89 characters/);
  });

  it("requires an accepted title and a phone where the office asks for them", () => {
    const forms = [form("A", { prefixes: ["Mr.", "Ms."], phone: true })];
    const errors = officeErrors(forms, [office("A")], "hi", { namePrefix: "Mx." });
    expect(errors.join(" ")).toMatch(/titles: Mr\., Ms\./);
    expect(errors.join(" ")).toMatch(/requires a phone/);
    expect(officeErrors(forms, [office("A")], "hi", { namePrefix: "Ms.", phone: "5555550100" })).toEqual([]);
    expect(officeErrors(forms, [office("A")], "hi", { phone: "5555550100" }, { checkPrefix: false })).toEqual([]);
  });

  it("refuses offices that can't take messages yet", () => {
    expect(officeErrors([form("A", { supported: false })], [office("A")], "hi", {})[0]).toMatch(/can't receive messages/);
  });

  it("refuses offices on the no-contact-form list with a reason", () => {
    const listed = { ...form("A", { supported: false }), noForm: "retiring" as const };
    expect(officeErrors([listed], [office("A")], "hi", {})[0]).toMatch(/doesn't have a web contact form/);
    expect(officeErrors([{ ...listed, noForm: "unavailable" as const }], [office("A")], "hi", {})[0]).toMatch(/changed its contact form/);
  });

  it("offers only titles every office accepts", () => {
    expect(prefixOptions([form("A", { prefixes: ["Mr.", "Ms.", "Dr."] }), form("B", { prefixes: ["Ms.", "Dr."] })])).toEqual(["Ms.", "Dr."]);
  });
});
