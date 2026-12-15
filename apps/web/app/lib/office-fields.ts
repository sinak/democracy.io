import type { Legislator } from "@dio/core";
import { senderPlaceholder } from "./letter";
import { honorific, stateName } from "./legislator-page";

export const FIELD_NAMES = ["MEMBER", "TITLE", "LAST_NAME", "FULL_NAME", "CHAMBER", "STATE"] as const;
export type OfficeFields = Record<(typeof FIELD_NAMES)[number], string>;

export function officeFields(l: Pick<Legislator, "chamber" | "firstName" | "lastName" | "state">): OfficeFields {
  const title = honorific(l);
  return {
    MEMBER: `${title} ${l.lastName}`,
    TITLE: title,
    LAST_NAME: l.lastName,
    FULL_NAME: `${title} ${l.firstName} ${l.lastName}`,
    CHAMBER: l.chamber === "senate" ? "U.S. Senate" : "U.S. House of Representatives",
    STATE: stateName(l),
  };
}

const fields = new RegExp(`\\[(${FIELD_NAMES.join("|")})\\]`, "gi");

export function fillFields(text: string, values?: OfficeFields): string {
  return values ? text.replace(fields, (_, key: string) => values[key.toUpperCase() as keyof OfficeFields]) : text;
}

export function fieldTokens(text: string): string[] {
  return text.match(fields) ?? [];
}

export function unknownField(text: string): string | undefined {
  // Sender details like [Your Name] and [City, State] are handled separately by letter.ts.
  return text.match(/\[[A-Z][A-Z0-9_ -]*\]/g)?.find((t) => !fieldTokens(t).length && !senderPlaceholder(t));
}
