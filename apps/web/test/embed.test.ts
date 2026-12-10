import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMBED,
  accentColors,
  campaignEmbedTitle,
  contrast,
  embedSnippet,
  embedQuery,
  embedStartHref,
  embedStyle,
  frameHeaders,
  frameable,
  readEmbed,
  startFromLink,
  withEmbed,
} from "../app/lib/embed";

describe("readEmbed", () => {
  it("is null unless the URL says embed=1", () => {
    expect(readEmbed("")).toBeNull();
    expect(readEmbed("embed=0&accent=ff0000")).toBeNull();
    expect(readEmbed("embed=1")).toEqual(DEFAULT_EMBED);
  });

  it("keeps valid options and drops anything else", () => {
    expect(readEmbed("embed=1&accent=%231A5FB4&font=serif&bg=transparent&compact=1")).toEqual({
      accent: "1a5fb4",
      font: "serif",
      bg: "transparent",
      compact: true,
    });
    expect(readEmbed("embed=1&accent=0af")?.accent).toBe("00aaff");
    const junk = readEmbed('embed=1&accent=red;}body{x&font=<script>&bg=url(x)&compact=yes');
    expect(junk).toEqual(DEFAULT_EMBED);
  });

  it("round-trips through embedQuery", () => {
    const o = { accent: "123456", font: "system" as const, bg: "transparent" as const, compact: true };
    expect(readEmbed(embedQuery(o))).toEqual(o);
    expect(embedQuery(DEFAULT_EMBED)).toBe("embed=1");
  });
});

describe("withEmbed and embedStartHref", () => {
  const o = { ...DEFAULT_EMBED, accent: "1a5fb4" };
  it("adds the options before a fragment, or leaves the link alone outside an embed", () => {
    expect(withEmbed("/write?a=tok", o)).toBe("/write?a=tok&embed=1&accent=1a5fb4");
    expect(withEmbed("/embed#x", o)).toBe("/embed?embed=1&accent=1a5fb4#x");
    expect(withEmbed("/write?a=tok", null)).toBe("/write?a=tok");
  });

  it("starts the flow from what the form is about, ignoring bad slugs", () => {
    expect(embedStartHref(o, { c: "save-parks" })).toBe("/embed?c=save-parks&embed=1&accent=1a5fb4");
    expect(embedStartHref(DEFAULT_EMBED, { to: "A000360", topic: null })).toBe("/embed?to=A000360&embed=1");
    expect(embedStartHref(DEFAULT_EMBED, { c: "../admin" })).toBe("/embed?embed=1");
  });
});

describe("frame headers", () => {
  const u = (s: string) => new URL(`https://democracy.io${s}`);
  it("lets other sites frame only the embedded send flow", () => {
    for (const p of ["/embed?embed=1", "/embed/?embed=1", "/write?a=x&embed=1", "/sent?r=x&embed=1"]) {
      expect(frameable(u(p))).toBe(true);
      expect(frameHeaders(u(p))).toEqual({ "Content-Security-Policy": "frame-ancestors *" });
    }
  });

  it("refuses frames everywhere else, including the flow without embed=1", () => {
    for (const p of ["/", "/write?a=x", "/sent?r=x", "/account?embed=1", "/sign-in?embed=1", "/confirm?embed=1", "/admin/feedback?embed=1", "/c/x/edit?embed=1", "/embed-code", "/embed.data?embed=1"]) {
      expect(frameable(u(p))).toBe(false);
      expect(frameHeaders(u(p))).toEqual({ "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" });
    }
  });
});

describe("accentColors", () => {
  const colors = ["ffff00", "f5f5f5", "777777", "1a5fb4", "00b140", "ff5b21", "000000", "e91e63", "8ab4f8", "7a9cc6", "ffffff"];
  it.each(colors)("keeps every text pair readable for #%s", (accent) => {
    const c = accentColors(accent);
    expect(contrast(c.fill, c.onFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.fillHover, c.onFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.link, "ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.linkHover, "ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps links readable on the gray (sand) panels too", () => {
    for (const accent of [...colors, "757575", "767676"]) expect(contrast(accentColors(accent).link, "f6f6f7")).toBeGreaterThanOrEqual(4.5);
  });

  it("leaves a dark enough color as it is", () => {
    expect(accentColors("1a5fb4")).toMatchObject({ fill: "1a5fb4", onFill: "ffffff", link: "1a5fb4" });
  });

  it("puts dark text on a light accent rather than changing it", () => {
    expect(accentColors("ffff00")).toMatchObject({ fill: "ffff00", onFill: "2b2b2e" });
  });

  it("sets CSS variables only from validated values", () => {
    const style = embedStyle({ ...DEFAULT_EMBED, accent: "1a5fb4", font: "system" });
    expect(style["--dio-fill"]).toBe("#1a5fb4");
    expect(style["--dio-bar"]).toBe("linear-gradient(#1a5fb4, #1a5fb4)");
    expect(style["--font-sans"]).toContain("system-ui");
    expect(embedStyle(DEFAULT_EMBED)).toEqual({});
  });
});

describe("startFromLink", () => {
  const host = "pr-204-democracy-io-staging.waveform.workers.dev";
  it("reads campaign, topic and legislator links on Democracy.io", () => {
    expect(startFromLink("https://democracy.io/c/fund-parks", host)).toEqual({ c: "fund-parks" });
    expect(startFromLink("democracy.io/topics/climate", host)).toEqual({ topic: "climate" });
    expect(startFromLink("https://www.democracy.io/senator/alex-padilla/", host)).toEqual({ to: "slug:alex-padilla" });
    expect(startFromLink("https://democracy.io/l/p000145", host)).toEqual({ to: "P000145" });
    expect(startFromLink("https://democracy.io/?topic=climate#start", host)).toEqual({ topic: "climate" });
    expect(startFromLink("https://democracy.io/embed?c=fund-parks&embed=1", host)).toEqual({ c: "fund-parks" });
    expect(startFromLink(`https://${host}/c/x`, host)).toEqual({ c: "x" });
    expect(startFromLink("/c/x", host)).toEqual({ c: "x" });
  });

  it("refuses other sites and pages it can't embed", () => {
    expect(startFromLink("https://evil.example/c/fund-parks", host)).toBeNull();
    expect(startFromLink("https://democracy.io.evil.example/c/x", host)).toBeNull();
    expect(startFromLink("https://democracy.io/c/x/edit", host)).toBeNull();
    expect(startFromLink("https://democracy.io/account", host)).toBeNull();
    expect(startFromLink("not a link at all", host)).toBeNull();
  });
});

describe("embedSnippet", () => {
  it("builds the campaign iframe and script with escaped attributes", () => {
    const code = embedSnippet("https://democracy.io", DEFAULT_EMBED, { c: "save-parks" }, campaignEmbedTitle('Save "our" parks & <trails>'));
    expect(code).toContain('<iframe src="https://democracy.io/embed?c=save-parks&amp;embed=1"');
    expect(code).toContain('title="Save &quot;our&quot; parks &amp; &lt;trails&gt;: write to Congress (Democracy.io)"');
    expect(code).toContain("height:720px");
    expect(code).toContain('allow="microphone; clipboard-write; web-share"');
    expect(code).toContain('<script src="https://democracy.io/embed.js" async></script>');
  });

  it("uses the shorter height for compact forms", () => {
    expect(embedSnippet("https://democracy.io", { ...DEFAULT_EMBED, compact: true }, {}, "t")).toContain("height:560px");
  });
});
