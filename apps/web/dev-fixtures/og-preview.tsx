/**
 * Draws every share-image card (app/lib/og/cards.tsx) with sample data into a folder,
 * to check a design change without running the Worker. Uses @cf-wasm/og's Node build.
 *
 *   cd apps/web && npx tsx --tsconfig tsconfig.cloudflare.json dev-fixtures/og-preview.tsx [out-dir] [card]
 *
 * Optional: PHOTO=/path/to/portrait.jpg for the legislator cards (225×275, like the real ones).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { render } from "@cf-wasm/og/node";
import * as C from "../app/lib/og/cards";
import { SITE_CARDS } from "../app/lib/og/meta";

const fontDir = new URL("../app/lib/og/fonts/", import.meta.url);
const font = (name: string, file: string, weight: 500 | 600 | 700) => ({
  name,
  data: readFileSync(new URL(`${file}.woff.bin`, fontDir)),
  weight,
  style: "normal" as const,
});
const fonts = [
  font("Public Sans", "public-sans-latin-500", 500),
  font("Public Sans", "public-sans-latin-700", 700),
  font("Public Sans", "public-sans-latin-ext-500", 500),
  font("Public Sans", "public-sans-latin-ext-700", 700),
  font("Source Serif 4", "source-serif-4-latin-600", 600),
  font("Source Serif 4", "source-serif-4-latin-700", 700),
  font("Source Serif 4", "source-serif-4-latin-ext-600", 600),
  font("Source Serif 4", "source-serif-4-latin-ext-700", 700),
];
const photo = process.env.PHOTO ? `data:image/jpeg;base64,${readFileSync(process.env.PHOTO).toString("base64")}` : null;

const cards: Record<string, ReturnType<typeof createElement>> = {
  ...Object.fromEntries(Object.entries(SITE_CARDS).map(([k, c]) => [`site-${k}`, createElement(C.SiteCard, c)])),
  campaign: createElement(C.CampaignCard, {
    title: "Protect the Boundary Waters from sulfide mining",
    summary: "Copper-nickel mining upstream would put the most visited wilderness in America at risk. Tell Congress to make the protections permanent.",
    topic: "Public lands and natural resources",
    organizer: "Friends of the Boundary Waters",
    people: 1200,
    goal: 5000,
  }),
  "campaign-long": createElement(C.CampaignCard, {
    title: "Pass the Kids Online Safety Act without the parts that would let state attorneys general censor LGBTQ+ resources and age-verify everyone",
    summary: null,
    topic: null,
    organizer: null,
    people: 0,
    goal: null,
  }),
  legislator: createElement(C.LegislatorCard, { name: "Alex Padilla", role: "U.S. Senator · California", detail: "Democrat · In office since 2021", cta: "Write to Sen. Padilla", photo, initials: "AP" }),
  "legislator-long": createElement(C.LegislatorCard, {
    name: "Alexandria Ocasio-Cortez",
    role: "U.S. Representative · New York's 14th district",
    detail: "Democrat · In office since 2019",
    cta: "Write to Rep. Ocasio-Cortez",
    photo: null,
    initials: "AO",
  }),
  topic: createElement(C.TopicCard, { name: "Immigration", area: null, people: 1400 }),
  "topic-long": createElement(C.TopicCard, { name: "Armed forces and national security", area: "Policy area", people: 0 }),
  state: createElement(C.StateCard, { name: "California", line: "2 senators and 52 representatives, with phone numbers, offices and a contact form." }),
};

const out = process.argv[2] ?? "og-preview";
const only = process.argv[3];
mkdirSync(out, { recursive: true });
for (const [name, el] of Object.entries(cards)) {
  if (only && name !== only) continue;
  const png = await render(el, { width: 1200, height: 630, fonts }).asPng();
  writeFileSync(`${out}/${name}.png`, png.image);
  console.log(`${out}/${name}.png`);
}
