const decimalTextPattern = /^-?[0-9]+(?:\.[0-9]+)?$/;

export function parseDecimalInput(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && decimalTextPattern.test(value)) return Number(value);
  return Number.NaN;
}
