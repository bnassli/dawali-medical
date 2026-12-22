/**
 * C1 (ADR-046): phone numbers are matched on a normalised key, so
 * "055 123 4567", "+966551234567", "00966 55 123 4567" and "٠٥٥١٢٣٤٥٦٧" are the
 * same caller. Saudi mobiles become 9665XXXXXXXX; any other number keeps its
 * digits (an international caller, e.g. 9715...). The number as typed is kept
 * for display.
 */

const ARABIC_INDIC = /[\u0660-\u0669]/g;
const EXTENDED_ARABIC_INDIC = /[\u06F0-\u06F9]/g;

/** Arabic-Indic digits to 0-9. */
export function asciiDigits(value: string): string {
  return value
    .replace(ARABIC_INDIC, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_INDIC, (c) => String(c.charCodeAt(0) - 0x06f0));
}

/** Only the digits of what was typed (Arabic digits converted). */
export function digitsOf(value: string): string {
  return asciiDigits(value).replace(/\D/g, "");
}

/** The matching key, or null when there are too few digits to be a phone number. */
export function phoneKey(value: string): string | null {
  let d = digitsOf(value);
  if (d.startsWith("00")) d = d.slice(2);
  if (/^05\d{8}$/.test(d)) return `966${d.slice(1)}`;
  if (/^5\d{8}$/.test(d)) return `966${d}`;
  if (/^9660\d{9}$/.test(d)) return `966${d.slice(4)}`;
  if (d.length < 8 || d.length > 15) return null;
  return d;
}

/**
 * The tail used to find a number stored in any format (patients.phone is free
 * text): the last 9 digits of a Saudi mobile, otherwise the whole key.
 */
export function phoneTail(key: string): string {
  return key.startsWith("9665") && key.length === 12 ? key.slice(3) : key;
}

/** Nicely spaced for display when the key is a Saudi mobile: 055 123 4567. */
export function formatPhone(display: string): string {
  const key = phoneKey(display);
  if (key && /^9665\d{8}$/.test(key)) {
    const local = `0${key.slice(3)}`;
    return `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  }
  return display.trim();
}
