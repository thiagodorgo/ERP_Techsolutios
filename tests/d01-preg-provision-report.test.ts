import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

// O import constrói o Prisma global, mas os casos usam somente o cliente em memória abaixo.
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.DATABASE_URL ??= "postgresql://memory:memory@127.0.0.1:1/d01_preg";
const { provisionarModelosDePatio } = await import("../scripts/b-prov-modelos-patio.js");

function reportClient() {
  const tx = { $executeRaw: async () => 1 };
  return {
    $queryRawUnsafe: async (sql: string) => sql.includes("pg_roles")
      ? [{ rolsuper: false, rolbypassrls: false }]
      : [{ id: "report-org", slug: "report-org", modules: ["patios"] }],
    $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaClient;
}

test("T-PREG-04: simulação publica no relatório as contagens calculadas", async () => {
  const report = await provisionarModelosDePatio(reportClient(), {
    aplicar: false,
    provisionar: async () => ({ created: ["CAR"], kept: [], rulesCreated: 2, rulesKept: 0 }),
  });
  assert.equal(report.codigoDeSaida, 0);
  assert.equal(report.a_provisionar, 1);
  assert.equal(report.provisionadas, 0);
  assert.deepEqual(report.linhas, [
    "modo=simulacao", "organizacoes=1", "com_patio=1", "a_provisionar=1",
    "provisionadas=0", "modelos_criados=1", "regras_criadas=2", "falhas=0", "incompletas_depois=0",
  ]);
});

test("T-PREG-05: falha da simulação sai com código de erro e relatório", async () => {
  const report = await provisionarModelosDePatio(reportClient(), {
    aplicar: false,
    provisionar: async () => { throw new Error("synthetic provisioning failure"); },
  });
  assert.equal(report.falhas, 1);
  assert.equal(report.codigoDeSaida, 1);
  assert.ok(report.linhas.includes("modo=simulacao"));
  assert.ok(report.linhas.includes("falhas=1"));
  assert.ok(report.linhas.includes("falha=report-org"));
  assert.equal(report.linhas.at(-1), "FALHOU");
});
