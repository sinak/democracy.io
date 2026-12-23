import own from './own-sender-offices.json';
import recaptcha from './recaptcha-offices.json';

export const OWN_SENDER_OFFICES: string[] = own;
export const RECAPTCHA_OFFICES = recaptcha;

export function ownSenderOffice(id: string, offices?: ReadonlySet<string>): boolean {
  return offices ? offices.has(id) : OWN_SENDER_OFFICES.includes(id);
}

// Only Phantom hands letters to Action Network after a reCAPTCHA form error.
export function phantomHandsOff(id: string, offices?: ReadonlySet<string>): boolean {
  return RECAPTCHA_OFFICES.includes(id) && !ownSenderOffice(id, offices);
}
