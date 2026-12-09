// Builds the payload Phantom of the Capitol (POTC) expects for /fill-out-form.
// Ported from backend/src/helpers/potc.ts on master, with one change: campaign
// details (UUID, tag, organization) are passed in by the server from the
// database, never taken from the user's request.

/** USPS unit designators that need no number ("Rear", "Ph"); "Apt" alone is not a unit. */
export const STANDALONE_UNITS = new Set(['Bsmt', 'Frnt', 'Lbby', 'Lowr', 'Ofc', 'Ph', 'Rear', 'Side', 'Uppr']);

/** The unit part of a street line: "Apt 4B", "#4B", "Rear", or undefined. */
export function unitLine(c: Pick<AddressComponents, 'secondaryDesignator' | 'secondaryNumber' | 'secondaryText'>): string | undefined {
  if (c.secondaryText) return c.secondaryText;
  if (c.secondaryNumber) return c.secondaryDesignator ? `${c.secondaryDesignator} ${c.secondaryNumber}` : `#${c.secondaryNumber}`;
  return c.secondaryDesignator && STANDALONE_UNITS.has(c.secondaryDesignator) ? c.secondaryDesignator : undefined;
}

export interface AddressComponents {
  primaryNumber?: string;
  streetName?: string;
  streetPredirection?: string;
  streetPostdirection?: string;
  streetSuffix?: string;
  /** "Apt", "Ste", "Unit"...; without it a secondary number is sent as "#4B". */
  secondaryDesignator?: string;
  secondaryNumber?: string;
  /** A unit the person typed on the write page, as typed ("Apt 4B", "#12"). */
  secondaryText?: string;
  cityName?: string;
  stateAbbreviation?: string;
  stateName?: string;
  zipcode?: string;
  plus4Code?: string;
}

export interface CanonicalAddress {
  address: string;
  county?: string;
  district?: string;
  components: AddressComponents;
}

export interface MessageSender {
  namePrefix?: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  parenPhone?: string;
  county?: string;
}

export interface OutgoingMessage {
  bioguideId: string;
  topic?: string;
  subject: string;
  message: string;
  sender: MessageSender;
  canonicalAddress: CanonicalAddress;
}

/** Campaign details looked up server-side. `null` for a one-off message. */
export interface ServerCampaign {
  /** The CWC campaign UUID of the letter version being sent. */
  cwcCampaignUuid: string;
  tag: string;
  orgName?: string;
  orgUrl?: string;
}

export interface POTCMessage {
  bio_id: string;
  fields: Record<string, string>;
  campaign_tag: string;
}

export function makePOTCMessage(
  message: OutgoingMessage,
  campaign: ServerCampaign | null,
  defaultCampaignTag: string,
): POTCMessage {
  const components = message.canonicalAddress.components;
  const sender = message.sender;

  const street = [
    components.primaryNumber,
    components.streetPredirection,
    components.streetName,
    components.streetPostdirection,
    components.streetSuffix,
    // The apartment or suite, so a reply can reach the person.
    unitLine(components),
  ]
    .filter(Boolean)
    .join(' ');

  const zipPlus4 = components.plus4Code ? `${components.zipcode}-${components.plus4Code}` : components.zipcode;

  const fields: Record<string, string | undefined> = {
    $NAME_PREFIX: sender.namePrefix,
    $NAME_FIRST: sender.firstName,
    $NAME_LAST: sender.lastName,
    $NAME_FULL: `${sender.firstName} ${sender.lastName}`,
    $ADDRESS_STREET: street,
    $ADDRESS_CITY: components.cityName,
    $ADDRESS_STATE_POSTAL_ABBREV: components.stateAbbreviation,
    $ADDRESS_STATE_FULL: components.stateName,
    $ADDRESS_COUNTY: sender.county,
    $ADDRESS_ZIP5: components.zipcode,
    $ADDRESS_ZIP4: components.plus4Code,
    $ADDRESS_ZIP_PLUS_4: zipPlus4,
    $PHONE: sender.phone,
    $PHONE_PARENTHESES: sender.parenPhone,
    $EMAIL: sender.email,
    $TOPIC: message.topic,
    $SUBJECT: message.subject,
    $MESSAGE: message.message,
    $CAMPAIGN_UUID: campaign?.cwcCampaignUuid,
    $ORG_URL: campaign?.orgUrl,
    $ORG_NAME: campaign?.orgName,
  };

  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value != null && value !== '') clean[key] = value;
  }

  return {
    bio_id: message.bioguideId,
    fields: clean,
    campaign_tag: campaign?.tag || defaultCampaignTag,
  };
}

export interface FormElement {
  value: string;
  maxLength: number | null;
  optionsHash: string[] | Record<string, string> | null;
}

/** Converts POTC's /retrieve-form-elements entry for one legislator. */
export function parseFormElements(potcEntry: unknown): FormElement[] {
  const actions = (potcEntry as { required_actions?: unknown[] } | null)?.required_actions;
  if (!Array.isArray(actions)) return [];
  return actions.map((a) => {
    const action = a as { value: string; maxlength?: number | null; options_hash?: FormElement['optionsHash'] };
    return { value: action.value, maxLength: action.maxlength ?? null, optionsHash: action.options_hash ?? null };
  });
}
