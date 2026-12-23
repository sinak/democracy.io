import { describe, expect, it } from "vitest";
import { compareOptions, expectedOptions, looksBlocked, parseMember, recaptchaCandidate, problemSignature, sampleValue, severityForMissing, statusFor } from "@dio/form-filler/steps";

const YAML = `bioguide: X000001
contact_form:
  method: post
  action: ""
  steps:
    - visit: "https://example.senate.gov/contact"
    - fill_in:
        - name: first
          selector: "#first"
          value: $NAME_FIRST
          required: true
    - select:
        - name: topic
          selector: "#topic"
          value: $TOPIC
          options:
            Agriculture: AGR
            Health: HEA
        - name: state
          selector: "#state"
          value: $ADDRESS_STATE_POSTAL_ABBREV
          options: US_STATES
    - click_on:
        - selector: "#go"
`;

it("selects only Senate visits with a real reCAPTCHA step in the matching member file", () => {
  const form = YAML + "    - recaptcha: true\n";
  const file = "members/X000001.yaml";
  expect(recaptchaCandidate(file, form)).toBe("X000001");
  expect(recaptchaCandidate(file, form.replace("senate.gov", "house.gov"))).toBeNull();
  expect(recaptchaCandidate(file, YAML + "    - javascript: 'window.recaptcha()'\n")).toBeNull();
  expect(recaptchaCandidate(file, form.replace("https://", "bad url "))).toBeNull();
  expect(recaptchaCandidate("members/old-copy.yaml", form)).toBeNull();
  expect(recaptchaCandidate("members/X000002.yaml", form)).toBeNull();
});

describe("parseMember", () => {
  it("flattens steps", () => {
    const m = parseMember(YAML);
    expect(m.bioguide).toBe("X000001");
    expect(m.steps.map((s) => s.kind)).toEqual(["visit", "fill_in", "select", "click_on"]);
    expect(m.steps[0].url).toBe("https://example.senate.gov/contact");
  });
  it("rejects files without a contact form", () => {
    expect(() => parseMember("bioguide: X")).toThrow(/contact_form/);
  });
});

describe("options", () => {
  const m = parseMember(YAML);
  const [topic, state] = m.steps[2].items;
  it("reads hashes and skips constants", () => {
    expect(expectedOptions(topic)).toEqual([{ label: "Agriculture", value: "AGR" }, { label: "Health", value: "HEA" }]);
    expect(expectedOptions(state)).toBeNull();
  });
  it("finds options that disappeared and ones that were added", () => {
    const r = compareOptions(expectedOptions(topic), [
      { value: "", text: "- Select -" },
      { value: "AGR", text: "Agriculture" },
      { value: "ENV", text: "Environment" },
    ]);
    expect(r.missing.map((m) => m.value)).toEqual(["HEA"]);
    expect(r.added.map((a) => a.value)).toEqual(["ENV"]);
  });
  it("matches by visible text when values differ in case or spacing", () => {
    expect(compareOptions([{ label: "Mr.", value: "Mr." }], [{ value: "1", text: " Mr. " }]).missing).toEqual([]);
  });
  it("picks sample values", () => {
    expect(sampleValue(topic)).toBe("AGR");
    expect(sampleValue({ value: "$EMAIL" })).toBe("form-check@example.com");
    expect(sampleValue({ value: "N" })).toBe("N");
  });
});

describe("classification", () => {
  it("treats missing optional text fields as warnings", () => {
    expect(severityForMissing("fill_in", { value: "$ADDRESS_STREET_2" })).toBe("warning");
    expect(severityForMissing("fill_in", { value: "$MESSAGE" })).toBe("broken");
    expect(severityForMissing("select", { value: "$TOPIC" })).toBe("broken");
  });
  it("rolls problems up to a status", () => {
    expect(statusFor([])).toBe("ok");
    expect(statusFor([{ severity: "warning" }])).toBe("warning");
    expect(statusFor([{ severity: "warning" }, { severity: "broken" }])).toBe("broken");
    expect(statusFor([{ severity: "broken" }], { blocked: true })).toBe("blocked");
  });
  it("spots bot walls", () => {
    expect(looksBlocked(403, "")).toBe(true);
    expect(looksBlocked(200, "Just a moment...")).toBe(true);
    expect(looksBlocked(200, "Contact Senator Lee")).toBe(false);
  });
  it("signs only broken problems, order-independently", () => {
    const a = [{ severity: "broken", kind: "missing", selector: "#a" }, { severity: "broken", kind: "missing", selector: "#b" }, { severity: "warning", kind: "x" }];
    expect(problemSignature(a)).toBe(problemSignature([a[1], a[0]]));
  });
});
