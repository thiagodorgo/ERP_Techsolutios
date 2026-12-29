import { fileURLToPath, pathToFileURL } from "node:url";
import { Prisma, type PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";

// d13dep — leituras prévias de subida (B-DEPLOY-ACESSOS-INICIAIS, saldo).
// Cada leitura é SÓ DE LEITURA e roda, na janela, com `SET LOCAL row_security = off`
// e uma transação REPEATABLE READ READ ONLY. Nada aqui escreve no banco.
//
//   P-DEPLOY-SEM-ALCANCE      quem não tem alcance gravado E nem filial perde pátios/processos.
//   P-DEPLOY-PATIO-SEM-FILIAL  pátio sem filial aborta a migração 20270110141500_yard_branch_required.
//   P-DEPLOY-FROTA-FECHADA     liberações de tela de Frota/telemetria ainda abertas.
//
// Fonte das consultas: plano-B-DEPLOY-PROD-MAIN.md, fase D (L4/A2+L15, L6/F3+L15) e
// plano-B-DEPLOY-ACESSOS-INICIAIS.md §2 (F-3); pendências-por-bloco.md:1406 e :2554.

export const LEITURAS = ["P-DEPLOY-SEM-ALCANCE", "P-DEPLOY-PATIO-SEM-FILIAL", "P-DEPLOY-FROTA-FECHADA"] as const;
export type LeituraId = (typeof LEITURAS)[number];

export type LeituraResultado = {
  readonly leitura: string;
  readonly total: number;
  readonly linhas: ReadonlyArray<Record<string, unknown>>;
};

export type LeituraNaoMediu = {
  readonly leitura: string;
  readonly codigo: "NAO_MEDIU";
  readonly motivo: string;
};

/** Código de saída da ferramenta: 2 = alguma leitura NAO_MEDIU, 1 = pelo menos uma com linhas, 0 = todas vazias. */
export function codigoSaida(resultados: ReadonlyArray<LeituraResultado | LeituraNaoMediu>): number {
  if (resultados.some((r) => "codigo" in r)) return 2;
  return resultados.some((r) => "total" in r && r.total > 0) ? 1 : 0;
}

async function confirmaLeitura(db: PrismaClient, bancoEsperado?: string): Promise<void> {
  const [gate] = await db.$queryRaw<Array<{ usuario: string; banco: string; ve_tudo: boolean }>>`
    SELECT current_user AS usuario, current_database() AS banco,
           (r.rolsuper OR r.rolbypassrls) AS ve_tudo
      FROM pg_roles r WHERE r.rolname = current_user`;
  if (!gate) throw new Error("NAO_MEDIU:pg_roles_indisponivel");
  if (bancoEsperado !== undefined && gate.banco !== bancoEsperado) {
    throw new Error(`NAO_MEDIU:banco_diferente:${gate.banco}`);
  }
  if (!gate.ve_tudo) {
    throw new Error(`NAO_MEDIU:sem_bypass_rls:${gate.usuario}`);
  }
}

async function inReadOnly<T>(db: PrismaClient, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    await tx.$executeRaw`SET LOCAL row_security = off`;
    return work(tx);
  });
}

export async function querySemAlcance(tx: Prisma.TransactionClient): Promise<LeituraResultado> {
  const linhas = await tx.$queryRaw<Array<{ organizacao: string; pessoa: string }>>`
    SELECT u.tenant_id AS organizacao, u.id AS pessoa
      FROM users u
      JOIN tenants t ON t.id = u.tenant_id
      LEFT JOIN user_access_scopes s ON s.tenant_id = u.tenant_id AND s.user_id = u.id
     WHERE u.status = 'active' AND t.status = 'active' AND t.slug <> 'platform'
       AND s.id IS NULL AND u.branch_id IS NULL
     ORDER BY 1, 2`;
  return { leitura: "P-DEPLOY-SEM-ALCANCE", total: linhas.length, linhas };
}

const TABELAS_PATIO = new Set(["yards", "leitura_yards_ensaio"]);

export async function queryPatioSemFilial(
  tx: Prisma.TransactionClient,
  tabela: "yards" | "leitura_yards_ensaio" = "yards",
): Promise<LeituraResultado> {
  if (!TABELAS_PATIO.has(tabela)) throw new Error(`tabela_invalida:${tabela}`);
  const linhas = await tx.$queryRaw<Array<{ organizacao: string; patio: string }>>(Prisma.sql`
    SELECT y.tenant_id AS organizacao, y.id AS patio
      FROM ${Prisma.raw(`"${tabela}"`)} AS y
     WHERE y.branch_id IS NULL
     ORDER BY 1, 2`);
  return { leitura: "P-DEPLOY-PATIO-SEM-FILIAL", total: linhas.length, linhas };
}

export async function queryFrotaFechada(tx: Prisma.TransactionClient): Promise<LeituraResultado> {
  const linhas = await tx.$queryRaw<Array<{ organizacao: string; pessoa: string; tela: string }>>`
    SELECT g.tenant_id AS organizacao, g.user_id AS pessoa, p.key AS tela
      FROM user_permission_grants g
      JOIN permissions p ON p.id = g.permission_id
     WHERE g.effect = 'allow' AND g.revoked_at IS NULL
       AND (p.key IN ('screen:registry.vehicles', 'screen:telemetry.rastreamento', 'screen:telemetry.quilometragem')
            OR p.key LIKE 'screen:fleet.%')
     ORDER BY 1, 2, 3`;
  return { leitura: "P-DEPLOY-FROTA-FECHADA", total: linhas.length, linhas };
}

export async function readSemAlcance(db: PrismaClient, bancoEsperado?: string): Promise<LeituraResultado> {
  await confirmaLeitura(db, bancoEsperado);
  return inReadOnly(db, (tx) => querySemAlcance(tx));
}

export async function readPatioSemFilial(db: PrismaClient, bancoEsperado?: string): Promise<LeituraResultado> {
  await confirmaLeitura(db, bancoEsperado);
  return inReadOnly(db, (tx) => queryPatioSemFilial(tx));
}

export async function readFrotaFechada(db: PrismaClient, bancoEsperado?: string): Promise<LeituraResultado> {
  await confirmaLeitura(db, bancoEsperado);
  return inReadOnly(db, (tx) => queryFrotaFechada(tx));
}

function argsOf(args: readonly string[]): Map<string, string | true> {
  const result = new Map<string, string | true>();
  const semValor = new Set(["--sem-alcance", "--patio-sem-filial", "--frota-fechada", "--todas"]);
  const comValor = new Set(["--banco"]);
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (!key.startsWith("--") || result.has(key)) throw new Error(`argumento_invalido:${key}`);
    if (semValor.has(key)) result.set(key, true);
    else if (comValor.has(key)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`valor_ausente:${key}`);
      result.set(key, value);
    } else throw new Error(`argumento_desconhecido:${key}`);
  }
  return result;
}

async function umaLeitura(db: PrismaClient, bancoEsperado: string | undefined, key: string): Promise<LeituraResultado | LeituraNaoMediu> {
  try {
    if (key === "--sem-alcance") return await readSemAlcance(db, bancoEsperado);
    if (key === "--patio-sem-filial") return await readPatioSemFilial(db, bancoEsperado);
    return await readFrotaFechada(db, bancoEsperado);
  } catch (error) {
    const motivo = error instanceof Error ? error.message : String(error);
    const nome = key === "--sem-alcance" ? "P-DEPLOY-SEM-ALCANCE" : key === "--patio-sem-filial" ? "P-DEPLOY-PATIO-SEM-FILIAL" : "P-DEPLOY-FROTA-FECHADA";
    return { leitura: nome, codigo: "NAO_MEDIU", motivo };
  }
}

async function main(): Promise<number> {
  const args = argsOf(process.argv.slice(2));
  const modos = ["--sem-alcance", "--patio-sem-filial", "--frota-fechada", "--todas"].filter((key) => args.has(key));
  if (modos.length !== 1) throw new Error("informe_um_modo");
  const banco = args.get("--banco");
  const bancoEsperado = typeof banco === "string" && banco.trim() ? banco : undefined;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_obrigatorio");
  const db = createPrismaClient(url);
  try {
    const chaves = modos[0] === "--todas" ? ["--sem-alcance", "--patio-sem-filial", "--frota-fechada"] : [modos[0]];
    const resultados: Array<LeituraResultado | LeituraNaoMediu> = [];
    for (const chave of chaves) resultados.push(await umaLeitura(db, bancoEsperado, chave));
    const saida = modos[0] === "--todas" ? Object.fromEntries(resultados.map((r) => [r.leitura, r])) : (resultados[0] as unknown);
    process.stdout.write(`${JSON.stringify(saida)}\n`);
    return codigoSaida(resultados);
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && pathToFileURL(fileURLToPath(pathToFileURL(process.argv[1]))).href === import.meta.url) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}