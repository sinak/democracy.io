import { describe, expect, it } from 'vitest';
import { NO_FORM_OFFICES, NO_FORM_REASONS, noFormLabel, noFormOffice, noFormReasonText } from '../src/no-form.ts';

// These checks hold for any valid list, so adding or removing offices never breaks them.
describe('no-form-offices.json', () => {
  it('has well-formed, unique entries sorted by bioguide id', () => {
    const ids = NO_FORM_OFFICES.map((o) => o.bioguide);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort());
    for (const o of NO_FORM_OFFICES) {
      expect(o.bioguide).toMatch(/^[A-Z]\d{6}$/);
      expect(o.name.trim()).not.toBe('');
      expect(NO_FORM_REASONS).toContain(o.reason);
      expect(o.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const k of Object.keys(o)) expect(['bioguide', 'name', 'reason', 'since', 'form_url']).toContain(k);
      // An office whose form we can't fill must say where its form is; others have none.
      expect(o.form_url !== undefined).toBe(o.reason === 'unavailable');
      if (o.form_url !== undefined) {
        expect(o.form_url).toMatch(/^https:\/\/[a-z0-9.-]+\.(senate|house)\.gov\//);
      }
    }
  });

  it('looks offices up by bioguide id, in any letter case', () => {
    for (const o of NO_FORM_OFFICES) {
      expect(noFormOffice(o.bioguide)).toBe(o);
      expect(noFormOffice(o.bioguide.toLowerCase())).toBe(o);
    }
    expect(noFormOffice('Z999999')).toBeUndefined();
  });
});

describe('labels and reasons', () => {
  it('has a label and a sentence for every reason', () => {
    for (const r of NO_FORM_REASONS) {
      expect(noFormLabel(r)).toBeTruthy();
      expect(noFormReasonText(r, 'Sen. Example', '2027-01-03')).toMatch(/^Sen\. Example/);
    }
  });

  it('gives the retirement date when the term end is known, and no date for leaving', () => {
    expect(noFormReasonText('retiring', 'Sen. Durbin', '2027-01-03')).toBe(
      'Sen. Durbin is retiring when the term ends on January 3, 2027, and the office has taken down its web contact form.',
    );
    expect(noFormReasonText('retiring', 'Sen. Durbin')).toBe('Sen. Durbin is retiring, and the office has taken down its web contact form.');
    expect(noFormReasonText('leaving', 'Sen. Husted', '2029-01-03')).not.toMatch(/2029/);
  });
});
