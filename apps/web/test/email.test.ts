import { describe, expect, it } from "vitest";
import { senderAddress } from "../app/lib/email-address";

describe("senderAddress", () => {
  it("splits a display name for Cloudflare's send binding", () => {
    expect(senderAddress("democracy.io <hello@democracy.io>")).toEqual({ name: "democracy.io", email: "hello@democracy.io" });
    expect(senderAddress('"democracy.io staging" <hello@democracy.io>')).toEqual({ name: "democracy.io staging", email: "hello@democracy.io" });
  });
  it("keeps a bare address as a string", () => {
    expect(senderAddress("hello@democracy.io")).toBe("hello@democracy.io");
    expect(senderAddress("<hello@democracy.io>")).toBe("hello@democracy.io");
  });
});
