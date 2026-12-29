import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import {
  codigoSaida,
  readFrotaFechada,
  readPatioSemFilial,
  readSemAlcance,
} from "../scripts/deploy-leituras-previas.js";

// d13depfix — prova SEM banco de G1 (scripts/deploy-leituras-previas.ts:2).
// Com o import ANTIGO (`import type { Prisma, PrismaClient }`), `readPatioSemFilial` executa
// `Prisma.sql`/`Prisma.raw` e estoura `ReferenceError: Prisma is not defined`, porque o tipo é
// apagado do runtime. Este teste chama as TRÊS leituras com um cliente falso (que nunca encosta
// no banco) e fica VERMELHO justamente nessa linha com o import antigo, e VERDE com o import de valor.

type SqlCall = {
  readonly kind: "queryRaw" | "executeRaw";
  readonly text: string;
  readonly values: readonly unknown[];
};

type FakeDbOptions = {
  readonly semAlcance?: ReadonlyArray<Record<string, unknown>>;
  readonly patio?: ReadonlyArray<Record<string, unknown>>;
  readonly frota?: ReadonlyArray<Record<string, unknown>>;
  readonly veTudo?: boolean;
};

/**
 * Cliente falso que registra o SQL de cada chamada e devolve linhas combinadas POR SQL — nunca
 * abre conexão, então a prova roda sem banco e sem DATABASE_URL.
 */
function makeFakeDb(opts: FakeDbOptions): { readonly db: PrismaClient; readonly calls: readonly SqlCall[] } {
  const calls: SqlCall[] = [];
  const gate = { usuario: "usuario_teste", banco: "db_teste", ve_tudo: opts.veTudo ?? true };

  const textoSql = (args: readonly unknown[]): { text: string; values: readonly unknown[] } => {
    const first = args[0];
    if (Array.isArray(first)) {
      // Forma tagged template: `$queryRaw\`...\`` chega como (strings, ...valores).
      const strings = first as unknown as string[];
      const values = args.slice(1);
      const text = strings.reduce((acc, s, i) => `${acc}${s}${i < values.length ? " <valor>" : ""}`, "");
      return { text, values };
    }
    if (first !== null && typeof first === "object" && "text" in first) {
      // Forma valor: `$queryRaw(Prisma.sql\`...\`)` chega como um objeto Sql.
      const sql = first as { text?: unknown; values?: readonly unknown[] };
      if (typeof sql.text === "string") return { text: sql.text, values: sql.values ?? [] };
    }
    throw new Error("cliente falso recebeu $queryRaw/$executeRaw em formato inesperado");
  };

  const linhasPara = (text: string): unknown[] => {
    if (text.includes("current_user AS usuario")) return [gate];
    if (text.includes("LEFT JOIN user_access_scopes s")) return [...(opts.semAlcance ?? [])];
    if (text.includes('FROM "yards" AS y') || text.includes('FROM "leitura_yards_ensaio" AS y')) return [...(opts.patio ?? [])];
    if (text.includes("user_permission_grants g")) return [...(opts.frota ?? [])];
    throw new Error(`SQL inesperado no cliente falso: ${text}`);
  };

  const queryRaw = (...args: unknown[]) => {
    const { text, values } = textoSql(args);
    calls.push({ kind: "queryRaw", text, values });
    return Promise.resolve(linhasPara(text));
  };

  const executeRaw = (...args: unknown[]) => {
    const { text, values } = textoSql(args);
    calls.push({ kind: "executeRaw", text, values });
    return Promise.resolve(1);
  };

  const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw };
  const db = {
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
    $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
    $disconnect: () => Promise.resolve(),
  } as unknown as PrismaClient;

  return { db, calls };
}

function sqlDasLeituras(calls: readonly SqlCall[]): { semAlcance: string; patio: string; frota: string } {
  const achar = (marca: string): string => {
    const call = calls.find((c) => c.kind === "queryRaw" && c.text.includes(marca));
    if (!call) throw new Error(`esperava queryRaw contendo "${marca}"`);
    return call.text;
  };
  return {
    semAlcance: achar("LEFT JOIN user_access_scopes s"),
    patio: achar('FROM "yards" AS y'),
    frota: achar("user_permission_grants g"),
  };
}

test("as três leituras prévias executam com cliente falso e geram o SQL esperado", async () => {
  const { db, calls } = makeFakeDb({
    semAlcance: [{ organizacao: "t1", pessoa: "u1" }],
    patio: [{ organizacao: "t1", patio: "y1" }],
    frota: [{ organizacao: "t1", pessoa: "u1", tela: "screen:fleet.fuel" }],
  });

  // Executar de verdade as três leituras (este é o trecho que estoura ReferenceError no import antigo).
  const semAlcance = await readSemAlcance(db);
  const patio = await readPatioSemFilial(db);
  const frota = await readFrotaFechada(db);

  assert.equal(semAlcance.total, 1);
  assert.equal(patio.total, 1);
  assert.equal(frota.total, 1);

  const sql = sqlDasLeituras(calls);
  assert.match(sql.semAlcance, /LEFT JOIN user_access_scopes s/);
  assert.match(sql.semAlcance, /u\.branch_id IS NULL/);
  assert.match(sql.patio, /FROM "yards" AS y/);
  assert.match(sql.patio, /y\.branch_id IS NULL/);
  assert.match(sql.frota, /JOIN permissions p ON p\.id = g\.permission_id/);
  assert.match(sql.frota, /screen:registry\.vehicles/);
});

test("a saída 0/1/2 acompanha as leituras reais: vazio=0, com linhas=1, NAO_MEDIU=2", async () => {
  // vazio -> 0
  const vazio = makeFakeDb({});
  const v1 = await readSemAlcance(vazio.db);
  const v2 = await readPatioSemFilial(vazio.db);
  const v3 = await readFrotaFechada(vazio.db);
  assert.equal(codigoSaida([v1, v2, v3]), 0);

  // com linhas (uma leitura total > 0 basta) -> 1
  const cheio = makeFakeDb({ patio: [{ organizacao: "t1", patio: "y1" }] });
  const c1 = await readSemAlcance(cheio.db);
  const c2 = await readPatioSemFilial(cheio.db);
  const c3 = await readFrotaFechada(cheio.db);
  assert.equal(c1.total, 0);
  assert.equal(c2.total, 1);
  assert.equal(codigoSaida([c1, c2, c3]), 1);

  // gate sem bypass_rls derruba a leitura (main a converte em NAO_MEDIU) -> 2
  const semBypass = makeFakeDb({ veTudo: false });
  await assert.rejects(readSemAlcance(semBypass.db), /NAO_MEDIU:sem_bypass_rls/);

  const naoMediu = {
    leitura: "P-DEPLOY-PATIO-SEM-FILIAL",
    codigo: "NAO_MEDIU",
    motivo: "NAO_MEDIU:sem_bypass_rls:usuario_teste",
  } as const;
  assert.equal(
    codigoSaida([{ leitura: "P-DEPLOY-SEM-ALCANCE", total: 0, linhas: [] }, naoMediu]),
    2,
  );
});