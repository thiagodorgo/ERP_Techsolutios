import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { WorkOrderActorContext } from "../src/modules/work-orders/work-order.types.js";

// B-REQUISITOS-DE-CRIACAO (F1) — o que não precisa de banco: a última barreira do repositório, o desfecho do serviço quando o
// alcance falta ou falha, e o censo de quem grava OS. O resto está em `b-requisitos-os-patio-db.test.ts`.

const { env } = await import("../src/config/env.js");
const { InMemoryWorkOrderRepository } = await import("../src/modules/work-orders/work-order.repository.js");
const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
const { WorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");

const ator = { tenantId: randomUUID(), userId: randomUUID(), roles: ["operator"], permissions: ["work_orders:create"] } as unknown as WorkOrderActorContext;
const alcance = (yardIds: readonly string[], organizationWide = false): EffectiveUserAccessScope => ({
  organizationWide, branchIds: new Set(), yardIds: new Set(yardIds), teamIds: new Set(), authorityIds: new Set(),
});
const recusa = (statusCode: number, reason: string) => (error: unknown) => {
  const e = error as { statusCode?: number; reason?: string };
  assert.deepEqual([e.statusCode, e.reason], [statusCode, reason]);
  return true;
};
async function comBanco<T>(corpo: () => Promise<T>): Promise<T> {
  const antes = env.CORE_SAAS_PERSISTENCE;
  (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
  try {
    return await corpo();
  } finally {
    (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = antes;
  }
}

test("T-09 nenhuma porta grava OS sem pátio: o repositório com banco recusa antes de gravar", async () => {
  const gravadas: unknown[] = [];
  const client = { workOrder: { create: async (args: unknown) => { gravadas.push(args); throw new Error("não devia gravar"); } } };
  const repositorio = new PrismaWorkOrderRepository(client as never);
  await assert.rejects(
    repositorio.create({ tenantId: ator.tenantId, code: "OS-000001", title: "OS", priority: "medium", yardId: null }),
    recusa(422, "yard_required"),
  );
  assert.equal(gravadas.length, 0);
});

test("T-09 nenhuma porta grava OS sem pátio: sem o leitor de alcance, ou com falha nele, a criação dá 503", async () => {
  await comBanco(async () => {
    const falha = async () => { throw new Error("banco fora"); };
    const casos = [
      ["scope_resolver_unavailable", {}],
      ["scope_resolver_unavailable", { resolveCreationReach: async () => alcance([], true) }],
      ["scope_resolution_failed", { resolveCreationReach: falha, listActiveYards: async () => [] }],
      ["scope_resolution_failed", { resolveCreationReach: async () => alcance([], true), listActiveYards: falha }],
    ] as const;
    for (const [reason, references] of casos) {
      const repositorio = new InMemoryWorkOrderRepository();
      const service = new WorkOrderService(repositorio, references as never);
      await assert.rejects(service.creatableYards(ator), recusa(503, reason));
      for (const yard_id of [undefined, randomUUID()]) await assert.rejects(service.create(ator, { service_details: { is_vehicle: false }, title: "OS", yard_id }), recusa(503, reason));
      assert.equal((await repositorio.list({ tenantId: ator.tenantId, limit: 10, offset: 0 })).total, 0);
    }
  });
});

test("T-02 pátio que a pessoa não alcança é recusado do mesmo jeito, antes de abrir a transação", async () => {
  const [dela, alheio] = [randomUUID(), randomUUID()];
  const repositorio = new InMemoryWorkOrderRepository();
  let unidades = 0;
  const abrir = repositorio.runCreateUnit.bind(repositorio);
  repositorio.runCreateUnit = ((...args: Parameters<typeof abrir>) => { unidades += 1; return abrir(...args); }) as never;
  const service = new WorkOrderService(repositorio, {
    resolveCreationReach: async () => alcance([dela]),
    listActiveYards: async () => [{ id: dela, name: "Dela" }],
  });
  await assert.rejects(service.create(ator, { service_details: { is_vehicle: false }, title: "OS", yard_id: alheio }), recusa(422, "yard_not_available"));
  assert.equal(unidades, 0);
  assert.equal((await service.create(ator, { service_details: { is_vehicle: false }, title: "OS" })).yardId, dela);
});

// ---- Censo de quem grava OS ----

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GRAVACAO = /\bworkOrder\s*\.\s*(?:create|createMany|createManyAndReturn|upsert)\s*\(|INSERT\s+INTO\s+(?:"?public"?\s*\.\s*)?"?work_orders"?(?![\w"])/gi;

function arquivos(pasta: string): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = path.join(pasta, nome);
    if (statSync(caminho).isDirectory()) return arquivos(caminho);
    return /\.(?:[cm]?[jt]sx?|sql|sh)$/.test(nome) ? [caminho] : [];
  });
}
// Do começo da gravação até fechar o parêntese dela; no SQL, até o fim do comando.
function trecho(fonte: string, inicio: number): string {
  if (/^insert/i.test(fonte.slice(inicio, inicio + 6))) return fonte.slice(inicio, fonte.indexOf(";", inicio) + 1 || undefined);
  let abertos = 0;
  for (let i = fonte.indexOf("(", inicio); i < fonte.length; i += 1) {
    if (fonte[i] === "(") abertos += 1;
    if (fonte[i] === ")" && (abertos -= 1) === 0) return fonte.slice(inicio, i + 1);
  }
  return fonte.slice(inicio);
}

test("T-09 nenhuma porta grava OS sem pátio: quem grava OS é a lista fechada, e cada um com pátio", () => {
  const achados: Record<string, number> = {};
  const semPatio: string[] = [];
  const fontes = [
    ...arquivos(path.join(RAIZ, "src")),
    ...arquivos(path.join(RAIZ, "scripts")),
    ...readdirSync(path.join(RAIZ, "prisma")).filter((nome) => nome.endsWith(".ts")).map((nome) => path.join(RAIZ, "prisma", nome)),
  ];
  for (const arquivo of fontes) {
    const fonte = readFileSync(arquivo, "utf8");
    const nome = path.relative(RAIZ, arquivo).replaceAll("\\", "/");
    for (const { index } of fonte.matchAll(GRAVACAO)) {
      achados[nome] = (achados[nome] ?? 0) + 1;
      if (!trecho(fonte, index).includes("yard_id")) semPatio.push(`${nome}:${fonte.slice(0, index).split("\n").length}`);
    }
  }
  assert.deepEqual(achados, {
    "src/modules/legacy-import/legacy-import-prisma.repository.ts": 1,
    "src/modules/work-orders/work-order-prisma.repository.ts": 1,
    "scripts/traccar-dev-demo.mjs": 1,
    "prisma/seed-fleet.ts": 3,
  }, "porta nova de OS: leve o pátio por `runCreateUnit` e acrescente aqui");
  assert.deepEqual(semPatio, []);
  // A demonstração cria pela rota pública.
  assert.match(readFileSync(path.join(RAIZ, "scripts/demo-isolado/semear.mjs"), "utf8"), /corpo\.yard_id = [^\n]+\n[\s\S]*criador\(ctx, autor, "\/work-orders", corpo/);
});
