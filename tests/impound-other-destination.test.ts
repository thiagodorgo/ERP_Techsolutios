import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

// B-LEG-M01-01a (T-04) - dominio da saida para outro destino em memoria (sem banco): origem permitida/negada,
// data informada dentro dos limites, subtipo de furto e congelamento da data de saida. A contraprova de banco
// (vaga livre, passagem ligada e atomicidade real) esta em impound-other-destination-db.test.ts e T-08.

const PERMISSIONS = ["impound:read", "impound:create", "impound:transition", "release:approve"] as ImpoundActorContext["permissions"];

function actor(tenantId = randomUUID(), permissions = PERMISSIONS): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions };
}

function buildProcess(overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal",
    enteredAt: new Date(now.getTime() - 60_000),
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    destination_type: "OTHER",
    exit_at: new Date().toISOString(),
    reason: "Motivo de teste",
    ...overrides,
  };
}

type Ctx = {
  service: ReturnType<typeof createMemoryImpoundService>;
  actor: ImpoundActorContext;
  tenantId: string;
  processId: string;
};

/** O pedido com o documento desta passagem. */
async function authorizedBody(ctx: Ctx, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const kind = overrides.destination_type === "THEFT_REPORT" ? "POLICE_REPORT" : "WRITTEN_ORDER";
  return body({ ...(await authorizedExit(ctx.actor, ctx.processId, undefined, kind)), ...overrides });
}

function seeded(): Ctx {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const proc = buildProcess({ tenantId: a.tenantId });
  getMemoryImpoundRepositoryForTests().seedProcessForTests(proc);
  return { service, actor: a, tenantId: a.tenantId, processId: proc.id };
}

function isImpoundError(status: number, reason: string) {
  return (error: unknown): boolean => error instanceof ImpoundError && error.statusCode === status && error.reason === reason;
}

test("T-04: saida THEFT_REPORT marca TRANSFERRED_OUT, congela na hora do registro e cria o ato imutavel", async () => {
  const ctx = seeded();
  const exitAt = new Date(Date.now() - 30_000);
  const result = await ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, {
    destination_type: "THEFT_REPORT",
    exit_at: exitAt.toISOString(),
  }));

  assert.equal(result.exit.kind, "OTHER_DESTINATION");
  assert.equal(result.exit.destinationType, "THEFT_REPORT");
  assert.equal(result.exit.processId, ctx.processId);
  assert.equal(result.process.status, "TRANSFERRED_OUT");
  assert.equal(result.exit.exitAt.getTime(), exitAt.getTime(), "a data informada fica no ato");
  assert.equal(result.process.frozenAt?.getTime(), result.exit.recordedAt.getTime(), "a conta vai ate a hora do registro");
  assert.equal(result.linkedProcess, undefined, "destino de furto nao reabre custodia");
});

test("T-04: origens de leilao ativo e liberacao em curso sao recusadas com 409 pelas guardas A-12/A-13", async () => {
  const ctx = seeded();
  const repo = getMemoryImpoundRepositoryForTests();
  const exitAt = new Date().toISOString();

  repo.seedProcessForTests(buildProcess({ tenantId: ctx.tenantId, id: ctx.processId, status: "AUCTION_ELIGIBLE" }));
  await assert.rejects(
    async () => ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, { exit_at: exitAt })),
    isImpoundError(409, "exit_blocked_by_active_auction"),
  );

  repo.seedProcessForTests(buildProcess({ tenantId: ctx.tenantId, id: ctx.processId, status: "RELEASE_IN_PROGRESS" }));
  await assert.rejects(
    async () => ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, { exit_at: exitAt })),
    isImpoundError(409, "exit_blocked_by_active_release"),
  );
});

test("T-04: origem fora da lista e recusada com 409", async () => {
  const ctx = seeded();
  const repo = getMemoryImpoundRepositoryForTests();
  repo.seedProcessForTests(buildProcess({ tenantId: ctx.tenantId, id: ctx.processId, status: "CLOSED" }));

  await assert.rejects(
    async () => ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx)),
    isImpoundError(409, "exit_origin_not_allowed"),
  );
});

test("T-04: data informada no futuro alem da tolerancia e recusada com 400", async () => {
  const ctx = seeded();
  const future = new Date(Date.now() + 10 * 60_000).toISOString();

  await assert.rejects(
    async () => ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, { exit_at: future })),
    isImpoundError(400, "exit_at_in_future"),
  );
});

test("T-04: data informada anterior a entrada e recusada com 400", async () => {
  const ctx = seeded();
  const antes = new Date(Date.now() - 10 * 60_000).toISOString();

  await assert.rejects(
    async () => ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, { exit_at: antes })),
    isImpoundError(400, "exit_at_before_entry"),
  );
});

test("T-04: troca de patio sem documento e recusada", async () => {
  const ctx = seeded();

  await assert.rejects(
    () => ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, body({ destination_type: "SAME_TENANT_YARD", document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-1" })),
    isImpoundError(422, "release_document_required"),
  );
});

test("T-04: sem permissao de transicao a saida e recusada com 403", async () => {
  const ctx = seeded();
  const readOnly = actor(ctx.tenantId, ["impound:read"]);

  await assert.rejects(
    () => ctx.service.exitToOtherDestination(readOnly, ctx.processId, body()),
    isImpoundError(403, "exit_forbidden"),
  );
});

test("T-05: troca de patio move a vaga sem ato de saida nem passagem nova", async () => {
  const ctx = seeded();
  const yardRepository = getMemoryYardRepositoryForTests();
  const sourceYard = await yardRepository.createYard({
    tenantId: ctx.tenantId,
    name: "Patio de origem",
    address: "Endereco de teste",
    timezone: "America/Sao_Paulo",
  });
  const sourceArea = await yardRepository.createArea({ tenantId: ctx.tenantId, yardId: sourceYard.id, kind: "BLOCK", name: "Q1" });
  const sourceSpot = await yardRepository.createSpot({ tenantId: ctx.tenantId, areaId: sourceArea.id, code: "A-01" });
  await yardRepository.allocate({ tenantId: ctx.tenantId, spotId: sourceSpot.id, processId: ctx.processId, actorId: ctx.actor.userId });
  getMemoryImpoundRepositoryForTests().seedProcessForTests(
    buildProcess({ tenantId: ctx.tenantId, id: ctx.processId, yardId: sourceYard.id }),
  );
  const destYard = await yardRepository.createYard({
    tenantId: ctx.tenantId,
    name: "Patio de destino",
    address: "Endereco de destino",
    timezone: "America/Sao_Paulo",
  });
  const destArea = await yardRepository.createArea({ tenantId: ctx.tenantId, yardId: destYard.id, kind: "BLOCK", name: "Q2" });
  const destSpot = await yardRepository.createSpot({ tenantId: ctx.tenantId, areaId: destArea.id, code: "B-01" });
  const result = await ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, {
    destination_type: "SAME_TENANT_YARD",
    destination_yard_id: destYard.id,
    destination_spot_id: destSpot.id,
  }));
  assert.deepEqual([result.exit, result.yardTransfer.status], [undefined, "IN_TRANSIT"], "troca não é saída");
  assert.equal((await yardRepository.findSpotById(ctx.tenantId, sourceSpot.id))?.status, "FREE");
  const reserved = await yardRepository.findSpotById(ctx.tenantId, destSpot.id);
  assert.deepEqual([reserved?.status, reserved?.currentProcessId], ["OCCUPIED", ctx.processId], "a vaga de destino espera o veiculo");
  const kept = getMemoryImpoundRepositoryForTests().processes.get(ctx.processId);
  assert.deepEqual([kept?.status, kept?.yardId], ["ACTIVE_CUSTODY", sourceYard.id], "a custodia segue no patio de saida");
  assert.equal(getMemoryImpoundRepositoryForTests().processes.size, 1, "nenhuma passagem nova nasce");
});

test("T-27: saida preserva frozenAt anterior e congela processo ainda aberto", async () => {
  const ctx = seeded();
  const repo = getMemoryImpoundRepositoryForTests();
  const frozenAt = new Date(Date.now() - 30_000);
  const exitAt = new Date();
  // B-LEG-M06-05a (E05): AUCTION_CLOSED só sai pela retirada do arrematante; a preservação do congelamento usa outra origem congelada.
  repo.seedProcessForTests(buildProcess({ tenantId: ctx.tenantId, id: ctx.processId, status: "DIRECT_RECYCLING", frozenAt }));

  const frozenResult = await ctx.service.exitToOtherDestination(
    ctx.actor,
    ctx.processId,
    await authorizedBody(ctx, { exit_at: exitAt.toISOString() }),
  );
  assert.equal(frozenResult.process.frozenAt?.getTime(), frozenAt.getTime(), "o congelamento anterior e preservado byte a byte");

  const open = seeded();
  const openExitAt = new Date(Date.now() - 30_000);
  const openResult = await open.service.exitToOtherDestination(
    open.actor,
    open.processId,
    await authorizedBody(open, { exit_at: openExitAt.toISOString() }),
  );
  assert.equal(openResult.process.frozenAt?.getTime(), openResult.exit.recordedAt.getTime(), "processo sem congelamento congela na hora do registro");
});

test("T-28: memoria recusa vaga de outro patio sem gravar a troca", async () => {
  const ctx = seeded();
  const repo = getMemoryImpoundRepositoryForTests();
  const yardRepository = getMemoryYardRepositoryForTests();
  const sourceYard = await yardRepository.createYard({ tenantId: ctx.tenantId, name: "Origem", address: "Origem", timezone: "UTC" });
  const destinationYard = await yardRepository.createYard({ tenantId: ctx.tenantId, name: "Destino", address: "Destino", timezone: "UTC" });
  const otherYard = await yardRepository.createYard({ tenantId: ctx.tenantId, name: "Outro", address: "Outro", timezone: "UTC" });
  const otherArea = await yardRepository.createArea({ tenantId: ctx.tenantId, yardId: otherYard.id, kind: "BLOCK", name: "Outro" });
  const wrongSpot = await yardRepository.createSpot({ tenantId: ctx.tenantId, areaId: otherArea.id, code: "ERR-01" });
  repo.seedProcessForTests(buildProcess({ tenantId: ctx.tenantId, id: ctx.processId, yardId: sourceYard.id }));
  const before = repo.processes.get(ctx.processId);
  assert.ok(before);

  await assert.rejects(
    async () => ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, {
      destination_type: "SAME_TENANT_YARD",
      destination_yard_id: destinationYard.id,
      destination_spot_id: wrongSpot.id,
    })),
    isImpoundError(400, "destination_spot_yard_mismatch"),
  );

  const after = repo.processes.get(ctx.processId);
  assert.equal(after?.status, before!.status);
  assert.equal(after?.frozenAt, before!.frozenAt);
  assert.equal((await yardRepository.findSpotById(ctx.tenantId, wrongSpot.id))?.status, "FREE");
});

test("T-05: saida para destino externo NAO cria passagem ligada", async () => {
  const ctx = seeded();
  const result = await ctx.service.exitToOtherDestination(ctx.actor, ctx.processId, await authorizedBody(ctx, {
    destination_type: "OTHER",
  }));

  assert.equal(result.exit.destinationType, "OTHER");
  assert.equal(result.linkedProcess, undefined, "destino externo nao gera linkedProcess");
});

test("T-08: saida para outro destino com falha de permissao nao altera o processo", async () => {
  const ctx = seeded();
  const repo = getMemoryImpoundRepositoryForTests();
  const original = repo.processes.get(ctx.processId);
  assert.ok(original);

  const readOnly = actor(ctx.tenantId, ["impound:read"]);
  await assert.rejects(
    () => ctx.service.exitToOtherDestination(readOnly, ctx.processId, body()),
    isImpoundError(403, "exit_forbidden"),
  );

  const after = repo.processes.get(ctx.processId);
  assert.ok(after);
  assert.equal(after!.status, original!.status, "status nao mudou apos falha de permissao");
});
