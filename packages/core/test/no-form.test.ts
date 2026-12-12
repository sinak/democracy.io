import { describe, expect, it } from 'vitest';
import { NO_FORM_OFFICES, NO_FORM_REASONS, noFormLabel, noFormOffice, noFormReasonText } from '../src/no-form.ts';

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
      expect(Object.keys(o).sort()).toEqual(['bioguide', 'name', 'reason', 'since']);
    }
  });

  it('looks offices up by bioguide id', () => {
    expect(noFormOffice('D000563')?.reason).toBe('retiring');
    expect(noFormOffice('S001150')).toBeUndefined();
  });
});

describe('labels and reasons', () => {
  it('has a label and a sentence for every reason', () => {
    for (const r of NO_FORM_REASONS) {
      expect(noFormLabel(r)).toBeTruthy();
      expect(noFormReasonText(r, 'Sen. Example', '2027-01-03')).toMatch(/^Sen\. Example/);
    }
  });

  it('gives the retirement date when the term end is known', () => {
    expect(noFormReasonText('retiring', 'Sen. Durbin', '2027-01-03')).toBe(
      'Sen. Durbin is retiring when the term ends on January 3, 2027, and the office has taken down its web contact form.',
    );
    expect(noFormReasonText('retiring', 'Sen. Durbin')).toBe('Sen. Durbin is retiring, and the office has taken down its web contact form.');
  });
});
