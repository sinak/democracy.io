import { describe, expect, it } from "vitest";
import { fileIssues, marker, signatureOf } from "../src/file-issues.mjs";

function fakeClient(initial = []) {
  const issues = initial.map((i) => ({ comments: [], state: "open", ...i }));
  return {
    issues,
    isPrivate: async () => true,
    openIssues: async () => issues.filter((i) => i.state === "open"),
    comments: async (n) => issues.find((i) => i.number === n).comments.map((body) => ({ body })),
    create: async (i) => {
      issues.push({ ...i, number: issues.length + 1, comments: [], state: "open" });
      return { number: issues.length };
    },
    comment: async (n, body) => void issues.find((i) => i.number === n).comments.push(body),
    close: async (n) => void (issues.find((i) => i.number === n).state = "closed"),
  };
}

const broken = (problems) => ({ bioguide: "S001150", status: "broken", url: "https://x", problems, notes: [] });
const p1 = [{ severity: "broken", kind: "missing", selector: "#a", detail: "fill_in $NAME_FIRST (#a): no element matches." }];
const p2 = [{ severity: "broken", kind: "options_changed", selector: "#t", missing: ["Health: HEA"], detail: "select $TOPIC (#t): 1 option(s) in the YAML are no longer on the form." }];

describe("fileIssues", () => {
  it("opens one issue per office and only comments when the problems change", async () => {
    const c = fakeClient();
    let r = await fileIssues({ results: [broken(p1)] }, c, { names: { S001150: "Sen. Adam Schiff" } });
    expect(r.created).toEqual(["S001150"]);
    expect(c.issues[0].title).toBe("Broken form: Sen. Adam Schiff (S001150)");
    expect(c.issues[0].body).toContain(marker("S001150"));
    expect(c.issues[0].labels).toEqual(["broken-form"]);

    r = await fileIssues({ results: [broken(p1)] }, c);
    expect(r.unchanged).toEqual(["S001150"]);
    expect(c.issues[0].comments).toHaveLength(0);

    r = await fileIssues({ results: [broken(p2)] }, c);
    expect(r.updated).toEqual(["S001150"]);
    expect(c.issues[0].comments[0]).toContain("Health: HEA");
    expect(c.issues[0].comments[0]).toContain(signatureOf(p2));
  });

  it("closes the issue when the form passes again", async () => {
    const c = fakeClient([{ number: 1, title: "Broken form", body: `x\n${marker("S001150")}` }]);
    const r = await fileIssues({ results: [{ bioguide: "S001150", status: "ok", problems: [], notes: [] }] }, c);
    expect(r.closed).toEqual(["S001150"]);
    expect(c.issues[0].state).toBe("closed");
  });

  it("keeps issues opened from failed deliveries open", async () => {
    const c = fakeClient([{ number: 1, title: "Broken form", body: `4 of 5 messages failed in the last 7 days.\n${marker("S001150")}` }]);
    await fileIssues({ results: [{ bioguide: "S001150", status: "ok", problems: [], notes: [] }] }, c);
    await fileIssues({ results: [{ bioguide: "S001150", status: "ok", problems: [], notes: [] }] }, c);
    expect(c.issues[0].state).toBe("open");
    expect(c.issues[0].comments).toHaveLength(1);
  });

  it("keeps an issue open while the site reports failed deliveries in a comment", async () => {
    const c = fakeClient([{ number: 1, title: "Broken form", body: marker("S001150"), comments: ["Real deliveries are failing too. 3 of 4 messages failed."] }]);
    await fileIssues({ results: [{ bioguide: "S001150", status: "ok", problems: [], notes: [] }] }, c);
    expect(c.issues[0].state).toBe("open");
  });

  it("refuses to file into a public repo", async () => {
    const c = fakeClient();
    c.isPrivate = async () => false;
    await expect(fileIssues({ results: [broken(p1)] }, c)).rejects.toThrow(/isn't private/);
    expect(c.issues).toHaveLength(0);
  });

  it("gives different problems different signatures", () => {
    expect(signatureOf(p1)).not.toBe(signatureOf(p2));
    expect(signatureOf(p1)).toMatch(/^[0-9a-f]{12}$/);
  });

  it("ignores offices it couldn't check", async () => {
    const c = fakeClient([{ number: 1, title: "Broken form", body: marker("S001150") }]);
    for (const status of ["blocked", "incomplete", "skipped", "error"]) {
      await fileIssues({ results: [{ bioguide: "S001150", status, problems: [], notes: [] }] }, c);
    }
    expect(c.issues[0].state).toBe("open");
    expect(c.issues[0].comments).toHaveLength(0);
  });
});

describe("offices on the no-contact-form list", () => {
  it("files nothing while the form stays broken", async () => {
    const c = fakeClient();
    const r = await fileIssues({ results: [broken(p1)] }, c, { noForm: new Set(["S001150"]) });
    expect(r.listed).toEqual(["S001150"]);
    expect(c.issues).toHaveLength(0);
  });

  it("opens one 'Form is back' issue when the form passes again", async () => {
    const c = fakeClient();
    const ok = { bioguide: "S001150", status: "ok", problems: [], notes: [] };
    await fileIssues({ results: [ok] }, c, { noForm: new Set(["S001150"]), names: { S001150: "Sen. Adam Schiff" } });
    await fileIssues({ results: [ok] }, c, { noForm: new Set(["S001150"]) });
    expect(c.issues).toHaveLength(1);
    expect(c.issues[0].title).toBe("Form is back: Sen. Adam Schiff (S001150)");
    expect(c.issues[0].body).toContain("no-form-offices.json");
  });

  it("can read the list the site uses", async () => {
    const { readFile } = await import("node:fs/promises");
    const { NO_FORM_FILE } = await import("../src/file-issues.mjs");
    const list = JSON.parse(await readFile(NO_FORM_FILE, "utf8"));
    expect(Array.isArray(list)).toBe(true);
    for (const o of list) expect(o.bioguide).toMatch(/^[A-Z]\d{6}$/);
  });

  it("closes an old Broken form issue once the office is listed, whether or not the form passes", async () => {
    for (const result of [broken(p1), { bioguide: "S001150", status: "ok", problems: [], notes: [] }]) {
      const c = fakeClient([{ number: 1, title: "Broken form", body: `x\n${marker("S001150")}` }]);
      const r = await fileIssues({ results: [result] }, c, { noForm: new Set(["S001150"]) });
      expect(r.closed).toEqual(["S001150"]);
      expect(c.issues[0].state).toBe("closed");
    }
  });

  it("closes a Form is back issue when the form breaks again or the office leaves the list", async () => {
    const ok = { bioguide: "S001150", status: "ok", problems: [], notes: [] };
    let c = fakeClient();
    await fileIssues({ results: [ok] }, c, { noForm: new Set(["S001150"]) });
    await fileIssues({ results: [broken(p1)] }, c, { noForm: new Set(["S001150"]) });
    expect(c.issues[0].state).toBe("closed");

    c = fakeClient();
    await fileIssues({ results: [ok] }, c, { noForm: new Set(["S001150"]) });
    await fileIssues({ results: [ok] }, c);
    expect(c.issues[0].state).toBe("closed");
    expect(c.issues).toHaveLength(1);

    // Removed from the list and no longer checked at all (left office): still cleaned up.
    c = fakeClient();
    await fileIssues({ results: [ok] }, c, { noForm: new Set(["S001150"]) });
    await fileIssues({ results: [] }, c);
    expect(c.issues[0].state).toBe("closed");
  });
});
