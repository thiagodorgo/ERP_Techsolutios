import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureM04Registry, type M04RegistrySheet, type M04SheetRefusal } from "../../src/modules/legacy-import/importers/m04-registry-sheet.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import { readStrict } from "./cutover-transition.js";
import { resolveReceiptDestination, writeReceipt } from "./operational-evidence.js";

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };

function tally(values: Iterable<string>): Record<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)));
}

/** Só quantidade: a ficha tem nome, documento e contato, e nada disso pode aparecer na tela nem em relatório. */
const summarize = ({ accounts, people }: M04RegistrySheet, refusals: readonly M04SheetRefusal[]) => ({
  accounts: accounts.length, people: people.length, missing: tally([...accounts, ...people].flatMap(({ missing }) => missing)),
  refused: tally(refusals.map(({ table, field, reason }) => `${table}.${field}.${reason}`)),
});

/** Só leitura e sem banco. O primeiro modo grava a ficha em branco num arquivo novo fora do repositório; o segundo confere a preenchida. */
export async function main(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const check = args[0] === "--check";
  const [requestPath, sheetPath, ...rest] = check ? args.slice(1) : args;
  if (!requestPath || !sheetPath || rest.length || [requestPath, sheetPath].some((path) => path.startsWith("-"))) refuse("registry_sheet_usage");
  if (env.NODE_ENV === "production") refuse("evidence_production_forbidden");
  const destination = check ? undefined : await resolveReceiptDestination(sheetPath!);
  const request = await readStrict(requestPath!) as Parameters<typeof measureM04Registry>[0];
  const { sheet, refusals, destinations } = measureM04Registry(request, check ? await readStrict(sheetPath!) : undefined);
  if (destination) await writeReceipt(destination, sheet);
  return { status: check ? "checked" : "recorded", ...summarize(sheet, refusals), destinations };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))));
  } catch (error) {
    const reason = error instanceof Error && /^(registry|evidence|json|legacy_m04)_[a-z0-9_]+$/.test(error.message) ? error.message : "registry_sheet_failed";
    console.error(reason === "registry_sheet_usage"
      ? "Uso: registry-sheet.ts <pedido.json> <ficha-nova.json> | --check <pedido.json> <ficha-preenchida.json>" : reason);
    process.exitCode = 1;
  }
}
