import { redirect } from "react-router";
import { legislatorPath } from "@dio/core";
import type { Route } from "./+types/legislator-by-id";
import { getLegislatorData } from "~/lib/legislators.server";

export async function loader({ params }: Route.LoaderArgs) {
  const { index } = await getLegislatorData();
  const l = index.byBioguideId(params.bioguideId.toUpperCase());
  throw redirect(l ? legislatorPath(l) : "/legislators", 302);
}
