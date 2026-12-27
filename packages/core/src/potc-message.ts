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

/** Phantom can leave a field blank when it contains a Unicode line separator. */
export function cleanFormField(field: string, text: string): string {
  return text
    .replace(/\r\n?|[\n\u0085\u2028\u2029]/g, field === '$MESSAGE' ? '\n' : ' ')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufeff\p{Surrogate}]/gu, '');
}

/**
 * The House's intake (CWC, reached through Phantom) answers a bare "error" to any subject
 * shorter than this. Measured on our own sends, 2026-10-01 to 2026-12-16: subjects of 1 to 5
 * characters, 0 delivered of 305; 6 characters, 79 of 79. Senate forms take short subjects.
 */
export const HOUSE_MIN_SUBJECT = 6;

/**
 * The subject to send this office. A House subject that is too short ("ICE") goes out as
 * "Regarding ICE", so the letter is delivered instead of rejected.
 */
export function officeSubject(subject: string, chamber: 'senate' | 'house'): string {
  const s = subject.trim();
  if (!s || chamber !== 'house') return s;
  // Counted in characters as a person sees them (an emoji is one), the stricter reading.
  return [...cleanFormField('$SUBJECT', s).trim()].length < HOUSE_MIN_SUBJECT ? `Regarding ${s}` : s;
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

/** Only text fields use max_length as metadata. It can also be a choice label. */
export function hasLengthOption(field: string | undefined, options: unknown): options is { max_length: unknown } {
  return (field === '$MESSAGE' || field === '$SUBJECT') && typeof options === 'object' && options !== null && Object.hasOwn(options, 'max_length');
}

/** Converts POTC's /retrieve-form-elements entry for one legislator. */
export function parseFormElements(potcEntry: unknown): FormElement[] {
  const actions = (potcEntry as { required_actions?: unknown[] } | null)?.required_actions;
  if (!Array.isArray(actions)) return [];
  return actions.map((a) => {
    const { value, maxlength, options_hash } = a as { value: string; maxlength?: number | null; options_hash?: unknown };
    if (hasLengthOption(value, options_hash) && typeof options_hash.max_length === 'number') {
      // Phantom silently cuts the field at 95% of the configured length.
      const cutoff = Math.floor(0.95 * options_hash.max_length);
      return { value, maxLength: Math.min(maxlength ?? cutoff, cutoff), optionsHash: null };
    }
    // A named set like US_STATES has no inline choices. The address supplies the state.
    const optionsHash = typeof options_hash === 'object' ? options_hash as FormElement['optionsHash'] : null;
    return { value, maxLength: maxlength ?? null, optionsHash };
  });
}
