// Unicode White_Space, Cc, Cf e Default_Ignorable_Code_Point, mais o preenchimento
// Braille. A classe também é usada no SQL, onde U+0000 não pode ser armazenado.
const INVISIBLE_CHARACTERS =
  "\u0001-\u0020\u007F-\u00A0\u00AD\u034F\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2" +
  "\u115F-\u1160\u1680\u17B4-\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F" +
  "\u2800\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB" +
  "\u{110BD}\u{110CD}\u{13430}-\u{1343F}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}";

export const REMOVAL_VISIBLE_TEXT_SQL_PATTERN = `[^${INVISIBLE_CHARACTERS}]`;

const VISIBLE_TEXT = new RegExp(`[^${INVISIBLE_CHARACTERS}\u0000]`, "u");

export function isRemovalTextBlank(value: string | null | undefined): boolean {
  return value == null || !VISIBLE_TEXT.test(value);
}

export function hasRemovalLocation(
  address: string | null,
  locationNote: string | null,
  latitude: number | null,
  longitude: number | null,
): boolean {
  return !isRemovalTextBlank(address) || !isRemovalTextBlank(locationNote) || (latitude !== null && longitude !== null);
}
