import { expect, it } from 'vitest';
import { noFormOffice, OWN_SENDER_OFFICES, ownSenderOffice, phantomHandsOff, RECAPTCHA_OFFICES } from '../src/index.ts';

it('lists Senate reCAPTCHA bioguides once, in order, excluding House forms', () => {
  expect(RECAPTCHA_OFFICES).toEqual([...new Set(RECAPTCHA_OFFICES)].sort());
  for (const id of RECAPTCHA_OFFICES) expect(id).toMatch(/^[A-Z]\d{6}$/);
  expect(RECAPTCHA_OFFICES).toEqual(expect.arrayContaining(['B001236', 'B001243', 'K000393', 'L000577', 'R000122']));
  expect(RECAPTCHA_OFFICES).not.toContain('A000055'); // House YAML also contains a recaptcha step.
});

it('enables Kennedy after batch successes and excludes unverified YAML candidates', () => {
  expect(noFormOffice('K000393')).toBeUndefined();
  for (const id of ['B001267', 'A000360']) expect(RECAPTCHA_OFFICES).not.toContain(id);
});

it('hands Brown\'s reCAPTCHA failures to Action Network', () => {
  expect(noFormOffice('B000944')).toBeUndefined();
  expect(phantomHandsOff('B000944')).toBe(true);
});

it('allows sends to H001082 and hands its reCAPTCHA failures to Action Network', () => {
  expect.soft(noFormOffice('H001082')?.reason).toBeUndefined();
  expect(phantomHandsOff('H001082')).toBe(true);
});

it('lists our offices once, in order, apart from Phantom handoffs', () => {
  expect(OWN_SENDER_OFFICES).toEqual([...new Set(OWN_SENDER_OFFICES)].sort());
  for (const id of OWN_SENDER_OFFICES) {
    expect(id).toMatch(/^[A-Z]\d{6}$/);
    expect(RECAPTCHA_OFFICES).not.toContain(id);
  }
});

it('never infers an Action Network handoff for our sender', () => {
  const offices = new Set(['B001243']);
  expect(ownSenderOffice('B001243', offices)).toBe(true);
  expect(phantomHandsOff('B001243', offices)).toBe(false);
  expect(phantomHandsOff('B001236', offices)).toBe(true);
  expect(phantomHandsOff('M001153', offices)).toBe(false);
});
