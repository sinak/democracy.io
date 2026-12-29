import { describe, expect, it } from 'vitest';
import { cleanFormField, HOUSE_MIN_SUBJECT, makePOTCMessage, officeSubject, parseFormElements, type OutgoingMessage } from '../src/potc-message.ts';

function message(overrides: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    bioguideId: 'S001150',
    topic: 'International Affairs',
    subject: 'Stop the war in Iran',
    message: 'Dear Senator, ...',
    sender: {
      namePrefix: 'Mr.',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      phone: '9495550123',
      parenPhone: '(949) 555-0123',
      county: 'Orange',
    },
    canonicalAddress: {
      address: '100 N Main St W, Laguna Hills CA 92653-1234',
      components: {
        primaryNumber: '100',
        streetPredirection: 'N',
        streetName: 'Main',
        streetPostdirection: 'W',
        streetSuffix: 'St',
        cityName: 'Laguna Hills',
        stateAbbreviation: 'CA',
        stateName: 'California',
        zipcode: '92653',
        plus4Code: '1234',
      },
    },
    ...overrides,
  };
}

describe('makePOTCMessage', () => {
  it('maps sender and address to the POTC field names offices expect', () => {
    const out = makePOTCMessage(message(), null, 'democracy.io');
    expect(out.bio_id).toBe('S001150');
    expect(out.fields).toMatchObject({
      $NAME_PREFIX: 'Mr.',
      $NAME_FULL: 'Ada Lovelace',
      $ADDRESS_STREET: '100 N Main W St',
      $ADDRESS_CITY: 'Laguna Hills',
      $ADDRESS_STATE_POSTAL_ABBREV: 'CA',
      $ADDRESS_STATE_FULL: 'California',
      $ADDRESS_COUNTY: 'Orange',
      $ADDRESS_ZIP5: '92653',
      $ADDRESS_ZIP4: '1234',
      $ADDRESS_ZIP_PLUS_4: '92653-1234',
      $PHONE_PARENTHESES: '(949) 555-0123',
      $TOPIC: 'International Affairs',
    });
  });

  it('includes the apartment or suite in the street line', () => {
    const m = message();
    m.canonicalAddress.components = { ...m.canonicalAddress.components, secondaryDesignator: 'Apt', secondaryNumber: '4B' };
    expect(makePOTCMessage(m, null, 'democracy.io').fields.$ADDRESS_STREET).toBe('100 N Main W St Apt 4B');
    m.canonicalAddress.components = { ...m.canonicalAddress.components, secondaryDesignator: undefined };
    expect(makePOTCMessage(m, null, 'democracy.io').fields.$ADDRESS_STREET).toBe('100 N Main W St #4B');
  });

  it('leaves out ZIP+4 and missing parts instead of sending empty values', () => {
    const m = message();
    m.canonicalAddress.components = { primaryNumber: '5', streetName: 'Elm', zipcode: '20500', cityName: 'Washington', stateAbbreviation: 'DC' };
    const out = makePOTCMessage(m, null, 'democracy.io');
    expect(out.fields.$ADDRESS_STREET).toBe('5 Elm');
    expect(out.fields.$ADDRESS_ZIP_PLUS_4).toBe('20500');
    expect(out.fields).not.toHaveProperty('$ADDRESS_ZIP4');
    expect(out.fields).not.toHaveProperty('$ADDRESS_STATE_FULL');
    expect(Object.values(out.fields)).not.toContain('');
  });

  it('sends no campaign fields for a one-off message and uses the default tag', () => {
    const out = makePOTCMessage(message(), null, 'democracy.io');
    expect(out.campaign_tag).toBe('democracy.io');
    expect(out.fields).not.toHaveProperty('$CAMPAIGN_UUID');
    expect(out.fields).not.toHaveProperty('$ORG_NAME');
  });

  it('takes campaign ID and organization only from the server-side campaign', () => {
    const campaign = {
      cwcCampaignUuid: '6f1c2e3a-0000-4000-8000-000000000001', tag: 'shared', orgName: 'Teachers for Peace', orgUrl: 'https://example.org',
    };
    const out = makePOTCMessage(message(), campaign, 'democracy.io');
    expect(out.campaign_tag).toBe('democracy.io');
    expect(out.fields.$CAMPAIGN_UUID).toBe('6f1c2e3a-0000-4000-8000-000000000001');
    expect(out.fields.$ORG_NAME).toBe('Teachers for Peace');
  });

  it('ignores campaign data smuggled into the message object', () => {
    const smuggled = { ...message(), campaign: { uuid: 'attacker', orgName: 'Fake Org' } } as unknown as OutgoingMessage;
    const out = makePOTCMessage(smuggled, null, 'democracy.io');
    expect(out.fields).not.toHaveProperty('$CAMPAIGN_UUID');
    expect(out.fields).not.toHaveProperty('$ORG_NAME');
  });
});

describe('cleanFormField', () => {
  it('keeps line breaks only in the message and counts CRLF once', () => {
    const text = 'a\u2028b\u2029c\u0085d\r\ne\rf\ng';
    expect(cleanFormField('$MESSAGE', text)).toBe('a\nb\nc\nd\ne\nf\ng');
    expect(cleanFormField('$SUBJECT', text)).toBe('a b c d e f g');
  });

  it('drops controls, BOMs and unpaired surrogates without joining broken pairs', () => {
    const text = '\ud800\0\u0008\u000b\u000c\u000e\u001f\u007f\u0080\u0084\u0086\u009f\ufeff\udc00';
    expect(cleanFormField('$MESSAGE', text)).toBe('');
    expect(cleanFormField('$ORG_NAME', '\ud800🧑‍💻\udfff')).toBe('🧑‍💻');
  });

  it('leaves ordinary text, spacing and emoji intact', () => {
    const text = '  é\te\u0301\u00a0🧑‍💻  ';
    expect(cleanFormField('$MESSAGE', text)).toBe(text);
    expect(cleanFormField('$SUBJECT', text)).toBe(text);
  });
});

describe('officeSubject', () => {
  it('counts only characters that reach the House', () => {
    expect(officeSubject('ab\ufeffxyz', 'house')).toBe('Regarding ab\ufeffxyz');
  });

  it('lengthens a House subject shorter than the House takes', () => {
    expect(officeSubject('ICE', 'house')).toBe('Regarding ICE');
    expect(officeSubject(' A ', 'house')).toBe('Regarding A');
    expect(officeSubject('Taxes', 'house')).toBe('Regarding Taxes');
    for (const s of ['A', 'ICE', 'Taxes', '🇺🇸']) expect([...officeSubject(s, 'house')].length).toBeGreaterThanOrEqual(HOUSE_MIN_SUBJECT);
  });

  it('leaves a subject the House already takes, and every Senate subject, as written', () => {
    expect(officeSubject('Tariff', 'house')).toBe('Tariff');
    expect(officeSubject('Fund school counselors', 'house')).toBe('Fund school counselors');
    expect(officeSubject('ICE', 'senate')).toBe('ICE');
    expect(officeSubject('', 'house')).toBe('');
  });
});

describe('parseFormElements', () => {
  it('converts POTC required_actions into form elements', () => {
    const entry = {
      required_actions: [
        { value: '$NAME_PREFIX', maxlength: null, options_hash: ['Mr.', 'Ms.'] },
        { value: '$MESSAGE', maxlength: 2000, options_hash: null },
        { value: '$TOPIC', options_hash: { Education: 'EDU' } },
      ],
    };
    expect(parseFormElements(entry)).toEqual([
      { value: '$NAME_PREFIX', maxLength: null, optionsHash: ['Mr.', 'Ms.'] },
      { value: '$MESSAGE', maxLength: 2000, optionsHash: null },
      { value: '$TOPIC', maxLength: null, optionsHash: { Education: 'EDU' } },
    ]);
  });

  it('returns no elements for a legislator POTC has no form for', () => {
    expect(parseFormElements(undefined)).toEqual([]);
    expect(parseFormElements({})).toEqual([]);
  });
});
