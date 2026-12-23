import { expect, it } from 'vitest';
import { noFormOffice, RECAPTCHA_OFFICES } from '../src/index.ts';

it('lists Senate reCAPTCHA bioguides once, in order, excluding House forms', () => {
  expect(RECAPTCHA_OFFICES).toEqual([...new Set(RECAPTCHA_OFFICES)].sort());
  for (const id of RECAPTCHA_OFFICES) expect(id).toMatch(/^[A-Z]\d{6}$/);
  expect(RECAPTCHA_OFFICES).toEqual(expect.arrayContaining(['B001236', 'B001243', 'K000393', 'L000577', 'R000122']));
  expect(RECAPTCHA_OFFICES).not.toContain('A000055'); // House YAML also contains a recaptcha step.
});

it('enables Kennedy after batch successes and excludes unverified YAML candidates', () => {
  expect(noFormOffice('K000393')).toBeUndefined();
  for (const id of ['B000944', 'B001267', 'A000360']) expect(RECAPTCHA_OFFICES).not.toContain(id);
});
