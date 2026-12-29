import { expect, it } from "vitest";
import { typedText } from "../app/components/early-text";

it.each([
  ["words typed into an empty box", "", "My words", "My words", "My words"],
  ["edits to a campaign letter that React put back", "The letter", "The letter, edited", "The letter", "The letter, edited"],
  ["words added just after React started", "", "My wor", "My words", "My words"],
  ["a letter the person cleared", "The letter", "", "The letter", ""],
  ["a box nobody touched", "The letter", "The letter", "The letter", "The letter"],
  ["a page opened by a link, with no box before it", "The letter", null, "The letter", "The letter"],
])("keeps %s", (_case, initial, early, now, kept) => {
  expect(typedText(initial, early, now)).toBe(kept);
});
