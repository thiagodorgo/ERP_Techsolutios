// B-LEG-M12-01b-G0 (EMENDA E-GLOBAL.2 item 2) — carga do catálogo geográfico GLOBAL (IBGE) pelo operador da plataforma.
//
// O que faz: lê `--input <arquivo.json>` com `{ sourceSystem, version, cidadesIbge, unidFed }` (as tabelas
// `cidades_ibge` e `unid_fed` do dump legado), projeta com `planLegacyGeography` (cidades, uf_atendida e
// tabela_servicos vazias) e grava SÓ as linhas globais (`isAttended === false`) pelo escritor de plataforma
// `ensureGlobalGeographicCatalog`: transação própria, sem GUC de organização, só INSERT (`ON CONFLICT … DO NOTHING`),
// falha fechado na divergência de nome/UF e nunca atualiza global. Não aceita organização de lugar nenhum e não
// chama `withTenantRls`. Sem rota HTTP, sem permissão nova, sem tela.
//
// Uso (DATABASE_URL do papel de runtime, como `scripts/san3-18-provisionar-modulos.ts`):
//   npx tsx scripts/geographic-catalog-load.ts --input <arquivo.json> --dry-run   → mede e desfaz (ROLLBACK)
//   npx tsx scripts/geographic-catalog-load.ts --input <arquivo.json>             → grava
// Roteiro: rodar ANTES do import legado da virada (a 01b só LÊ o global e falha fechado se ele faltar ou divergir).
import "dotenv/config";

import { readFile } from "node:fs/promises";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { planLegacyGeography, type LegacyCidadeIbgeRow, type LegacyUnidFedRow } from "../src/modules/legacy-import/importers/geographic.js";
import { ensureGlobalGeographicCatalog, type GlobalGeographicCodeRow } from "../src/modules/registry/geographic-codes/geographic-catalog-platform.writer.js";

export type GeographicCatalogLoadInput = {
  readonly sourceSystem: string;
  readonly version: string;
  readonly cidadesIbge: readonly LegacyCidadeIbgeRow[];
  readonly unidFed: readonly LegacyUnidFedRow[];
};

export type GeographicCatalogLoadReport = {
  readonly mode: "dry-run" | "apply";
  readonly planned: number;
  readonly inserted: number;
  readonly unchanged: number;
};

class DryRunRollback extends Error {
  constructor(readonly result: { inserted: number; unchanged: number }) {
    super("dry-run rollback");
  }
}

export function planGlobalGeographicRows(input: GeographicCatalogLoadInput): GlobalGeographicCodeRow[] {
  if (typeof input.sourceSystem !== "string" || input.sourceSystem.trim() === "") throw new Error("sourceSystem é obrigatório.");
  if (typeof input.version !== "string" || input.version.trim() === "") throw new Error("version é obrigatório.");
  if (!Array.isArray(input.cidadesIbge) || !Array.isArray(input.unidFed)) throw new Error("cidadesIbge e unidFed têm de ser listas.");
  const projection = planLegacyGeography({
    sourceSystem: input.sourceSystem,
    version: input.version,
    cidades: [],
    cidadesIbge: input.cidadesIbge,
    ufAtendida: [],
    unidFed: input.unidFed,
    tabelaServicos: [],
  });
  return projection.codes
    .filter((code) => code.isAttended === false)
    .map((code) => ({ kind: code.kind, code: code.code, name: code.name, uf: code.uf, version: code.version, isAttended: false }));
}

export async function loadGlobalGeographicCatalog(
  client: PrismaClient,
  input: GeographicCatalogLoadInput,
  options: { readonly dryRun: boolean },
): Promise<GeographicCatalogLoadReport> {
  const rows = planGlobalGeographicRows(input);
  if (!options.dryRun) {
    const result = await ensureGlobalGeographicCatalog(client, rows);
    return { mode: "apply", planned: rows.length, ...result };
  }
  try {
    await client.$transaction(async (tx) => {
      throw new DryRunRollback(await ensureGlobalGeographicCatalog(tx as unknown as PrismaClient, rows));
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return { mode: "dry-run", planned: rows.length, ...error.result };
    throw error;
  }
  throw new Error("dry-run terminou sem desfazer a transação");
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL é obrigatório.");
    process.exit(2);
  }
  const inputIndex = process.argv.indexOf("--input");
  const inputPath = inputIndex >= 0 ? process.argv[inputIndex + 1] : undefined;
  if (!inputPath) {
    console.error("Uso: npx tsx scripts/geographic-catalog-load.ts --input <arquivo.json> [--dry-run]");
    process.exit(2);
  }
  const input = JSON.parse(await readFile(inputPath, "utf8")) as GeographicCatalogLoadInput;
  const client = createPrismaClient(connectionString);
  try {
    const report = await loadGlobalGeographicCatalog(client, input, { dryRun: process.argv.includes("--dry-run") });
    console.log([`modo=${report.mode}`, `planejadas=${report.planned}`, `inseridas=${report.inserted}`, `iguais=${report.unchanged}`].join("\n"));
  } finally {
    await client.$disconnect();
  }
}

const calledDirectly = Boolean(process.argv[1]) && /geographic-catalog-load\.ts$/i.test(process.argv[1]);
if (calledDirectly) {
  main().catch((error) => {
    const reason = (error as { reason?: unknown }).reason;
    console.error(typeof reason === "string" ? `FALHOU: ${reason}; nada foi gravado.` : error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
