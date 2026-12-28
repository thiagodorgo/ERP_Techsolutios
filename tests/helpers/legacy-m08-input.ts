import { readFileSync } from "node:fs";
import type { LegacyM08PeopleSource } from "../../src/modules/legacy-import/legacy-import.types.js";

export const m08Inventory = readFileSync(
  new URL("../../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8",
).trimEnd().split(/\r?\n/).slice(1).map((line) => {
  const fields = line.split(";");
  return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
});

export function m08Input(rows: LegacyM08PeopleSource["rows"] = {}): LegacyM08PeopleSource {
  return { inventory: m08Inventory, rows };
}
