// B-LEG-M02-15 15cb — a lista de checklists do processo devolve `historical` por item.
// `historical: true` = vistoria vinda do sistema antigo, PELA MESMA REGRA que já faz a reabertura
// responder 409 `legacy_historical_run_read_only` (checklist.service.ts:1154 chama
// `isLegacyHistoricalRun`, checklist-prisma.repository.ts:791: existe mapa do importador em
// `legacy_inspection_maps` com tenant_id + run_id desta organização). É o campo que fecha o resíduo
// da pergunta 3 do diário da tela (clfechatelasd-2812): a tela esconde o botão de reabrir sem
// precisar da leitura do acervo (legacy_archive:read_yard).
//
// Em memória: (1) a fiação serviço → repositório → DTO; (2) o repositório Prisma real contra cliente
// falso — o predicado em lote (tenant_id + run_id IN), o select estreito e a marca por run. A prova
// contra Postgres real é o -db irmão (b-leg-m02-15cb-historical-db.test.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

type Json = Record<string, unknown>;

test("15cb: a lista do processo marca historical pela regra do 409, do repositório ao DTO", async () => {
  const { ImpoundChecklistLinkService, getMemoryImpoundChecklistLinkRepositoryForTests } = await import(
    "../src/modules/impound/impound.checklist-link.service.js"
  );
  const { toChecklistRunSummaryListDto } = await import("../src/modules/impound/impound.checklist-link.dto.js");

  const links = getMemoryImpoundChecklistLinkRepositoryForTests();
  const tenantId = randomUUID();
  const processId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  links.registerProcessForTests(tenantId, processId);

  const startedAt = new Date("2026-12-28T10:00:00Z");
  const histId = randomUUID();
  const comumId = randomUUID();
  // A run histórica carrega a marca que, no Postgres, vem do mapa do importador (mesma regra do 409).
  links.rememberChecklistRun({ id: histId, tenantId, templateId: randomUUID(), templateVersion: 1, status: "completed", startedAt, historical: true });
  links.rememberChecklistRun({ id: comumId, tenantId, templateId: randomUUID(), templateVersion: 1, status: "completed", startedAt: new Date(startedAt.getTime() - 60_000) });
  await links.createLink({ tenantId, processId, checklistRunId: histId, linkSource: "AUTO", createdBy: actor.userId });
  await links.createLink({ tenantId, processId, checklistRunId: comumId, linkSource: "MANUAL", createdBy: actor.userId });

  const service = new ImpoundChecklistLinkService(links);
  const runs = await service.listChecklistRuns(actor, processId);
  const dto = toChecklistRunSummaryListDto(runs) as { items: Array<Json> };
  const byId = new Map(dto.items.map((item) => [item.id as string, item]));
  assert.equal(byId.get(histId)?.historical, true, "vistoria do sistema antigo: historical true");
  assert.equal(byId.get(comumId)?.historical, false, "vistoria comum: historical false, nunca ausente");
});

test("15cb: o repositório Prisma marca historical pelo mapa do importador, em lote, tenant-first e estreito", async () => {
  const { PrismaImpoundChecklistLinkRepository } = await import(
    "../src/modules/impound/impound.checklist-link-prisma.repository.js"
  );

  const tenantId = randomUUID();
  const processId = randomUUID();
  const histId = randomUUID();
  const comumId = randomUUID();
  const started = new Date("2026-12-28T10:00:00Z");
  const runRecord = (id: string) => ({
    id,
    tenant_id: tenantId,
    template_id: randomUUID(),
    template_version: 1,
    status: "completed",
    related_entity_type: "impound_process",
    related_entity_id: processId,
    started_at: started,
    completed_at: started,
    reopened_from_run_id: null,
    role: "custody_yard",
    template: { name: "Vistoria de pátio" },
  });

  const mapCalls: Array<Json> = [];
  const client = {
    impoundProcessChecklistLink: {
      findMany: async () => [
        { run: runRecord(histId) },
        { run: runRecord(comumId) },
      ],
    },
    // Cadeia de substituições: nenhuma run reaberta neste mundo.
    checklistRun: { findMany: async () => [] },
    // A regra do 409 em lote: só o mapa desta organização que aponta para UMA das runs; junto vem uma
    // linha SÓ DE ACERVO (run_id null) — o mapa anulável não marca run nenhuma.
    legacyInspectionMap: {
      findMany: async (args: Json) => {
        mapCalls.push(args);
        const where = args.where as { run_id?: { in?: readonly string[] } };
        const asked = where.run_id?.in ?? [];
        return asked.includes(histId) ? [{ run_id: histId }, { run_id: null }] : [];
      },
    },
  };

  const repository = new PrismaImpoundChecklistLinkRepository(client as never);
  const runs = await repository.listChecklistRunsForProcess(tenantId, processId);
  const byId = new Map(runs.map((run) => [run.id, run]));
  assert.equal(byId.get(histId)?.historical, true, "run com mapa do importador é histórica");
  assert.equal(byId.get(comumId)?.historical, false, "run sem mapa não é histórica");

  // O predicado é o mesmo do 409: tenant_id + run_id, uma consulta só para a lista inteira,
  // select estreito (nenhuma coluna do acervo sai — §allowlist: só o run_id).
  assert.equal(mapCalls.length, 1, "uma única consulta em lote para a lista");
  const where = mapCalls[0]!.where as Json;
  assert.equal(where.tenant_id, tenantId, "o filtro de organização vem antes de tudo");
  assert.deepEqual((where.run_id as Json).in, [histId, comumId], "as runs do processo, na ordem dos vínculos");
  assert.deepEqual(mapCalls[0]!.select, { run_id: true }, "leitura estreita: só o run_id");
});

test("15cb: processo sem vínculo nenhum não dispara a consulta do mapa", async () => {
  const { PrismaImpoundChecklistLinkRepository } = await import(
    "../src/modules/impound/impound.checklist-link-prisma.repository.js"
  );
  let mapCalls = 0;
  const client = {
    impoundProcessChecklistLink: { findMany: async () => [] },
    checklistRun: { findMany: async () => [] },
    legacyInspectionMap: { findMany: async () => { mapCalls += 1; return []; } },
  };
  const repository = new PrismaImpoundChecklistLinkRepository(client as never);
  const runs = await repository.listChecklistRunsForProcess(randomUUID(), randomUUID());
  assert.deepEqual(runs, []);
  assert.equal(mapCalls, 0, "o retorno cedo dos vínculos vazios poupa a consulta do mapa");
});
