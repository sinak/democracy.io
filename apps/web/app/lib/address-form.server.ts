// Reads the address forms (home, legislator pages and campaigns all post the same fields).
import { normalizeZip } from "./constants";

export interface AddressFormValues {
  street: string;
  unit: string;
  /** Only set when the person picked a suggestion (a hidden field); Smarty finds the city from the ZIP otherwise. */
  city: string;
  zip: string;
}

export function readAddressForm(form: FormData): {
  values: AddressFormValues;
  lookup: { street: string; secondary?: string; city?: string; zip: string } | null;
} {
  const text = (name: string, max: number) => String(form.get(name) ?? "").trim().slice(0, max);
  const values = { street: text("street", 200), unit: text("unit", 32), city: text("city", 80), zip: text("zip", 20) };
  const zip = normalizeZip(values.zip);
  if (!values.street || !zip) return { values, lookup: null };
  return { values, lookup: { street: values.street, secondary: values.unit || undefined, city: values.city || undefined, zip } };
}
