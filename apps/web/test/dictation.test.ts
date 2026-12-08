import { describe, expect, it } from "vitest";
import { dictationErrorMessage, newWords } from "../app/lib/dictation";

describe("newWords", () => {
  it("appends a normal new phrase whole", () => {
    expect(newWords("", "my son's school")).toBe("my son's school");
    expect(newWords("my son's school", "has one counselor")).toBe("has one counselor");
  });
  it("drops words Android repeats from the previous final", () => {
    expect(newWords("my son's school", "my son's school has one counselor")).toBe("has one counselor");
    expect(newWords("My son's school", "my son's school has one counselor")).toBe("has one counselor");
  });
  it("ignores an exact repeat", () => {
    expect(newWords("one counselor", "one counselor ")).toBe("");
  });
});

describe("dictationErrorMessage", () => {
  it("stays quiet when the person stopped it", () => {
    expect(dictationErrorMessage("aborted")).toBeNull();
  });
  it("explains blocked microphones and unknown errors", () => {
    expect(dictationErrorMessage("not-allowed")).toMatch(/blocked/);
    expect(dictationErrorMessage("service-not-allowed")).toMatch(/Dictation/);
    expect(dictationErrorMessage("something-new")).toMatch(/type instead/);
  });
});
