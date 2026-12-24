import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryTowDriverRepository } from "../src/modules/tow-drivers/tow-driver.repository.js";
import { TowDriverService } from "../src/modules/tow-drivers/tow-driver.service.js";
import { TowDriverError, type TowDriverActorContext } from "../src/modules/tow-drivers/tow-driver.types.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F7, T-11) — as duas rotas de guincheiro exigem nome, prestador e pátio.
// Sem um deles → 422 `tow_driver_incomplete` (com a lista de campos que faltam); pátio fora do
// alcance → 404 `TOW_DRIVER_YARD_NOT_FOUND`. O comportamento é do SERVIÇO (validators + YardResolver),
// determinístico sem banco — roda igual no job backend e no backend-postgres.
// -----------------------------------------------------------------------------------------------

function actor(): TowDriverActorContext {
  return {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"],
  };
}

function service(yardOk: (yardId: string) => boolean = () => true) {
  return new TowDriverService(
    new InMemoryTowDriverRepository(),
    undefined,
    undefined,
    async (_tenantId, yardId) => yardOk(yardId),
  );
}

function isTdErr(statusCode: number, code: string) {
  return (e: unknown) => e instanceof TowDriverError && e.statusCode === statusCode && e.code === code;
}

test("T-11a: POST /tow-drivers com corpo vazio → 422 tow_driver_incomplete com os três campos", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), {}),
    (e: unknown) => {
      if (!isTdErr(422, "tow_driver_incomplete")(e)) return false;
      const msg = (e as Error).message;
      return msg.includes("full_name") && msg.includes("supplier_id") && msg.includes("yard_id");
    },
  );
});

test("T-11b: nome + prestador sem pátio → 422 citando yard_id", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), { full_name: "Ana", supplier_id: randomUUID() }),
    (e: unknown) => {
      if (!isTdErr(422, "tow_driver_incomplete")(e)) return false;
      return (e as Error).message.includes("yard_id");
    },
  );
});

test("T-11c: pátio fora do alcance do autor → 404 TOW_DRIVER_YARD_NOT_FOUND (uniforme, sem criar)", async () => {
  const repo = new InMemoryTowDriverRepository();
  const svc = new TowDriverService(repo, undefined, undefined, async () => false);
  const ctx = actor();
  await assert.rejects(
    () => svc.create(ctx, { full_name: "Ana", supplier_id: randomUUID(), yard_id: randomUUID() }),
    isTdErr(404, "TOW_DRIVER_YARD_NOT_FOUND"),
  );
  assert.equal((await repo.list({ tenantId: ctx.tenantId, actorUserId: ctx.userId, limit: 10, offset: 0 })).total, 0);
});

test("T-11d: nome + prestador + pátio no alcance → criado com os três e o pátio gravado", async () => {
  const svc = service();
  const ctx = actor();
  const supplierId = randomUUID();
  const yardId = randomUUID();
  const d = await svc.create(ctx, { full_name: "  Ana Guincheira  ", supplier_id: supplierId, yard_id: yardId });
  assert.equal(d.fullName, "Ana Guincheira");
  assert.equal(d.supplierId, supplierId);
  assert.equal(d.yardId, yardId);
});

test("T-11e: POST /tow-drivers/from-user sem nome e pátio → 422 (a rota de vínculo também trava)", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.linkUserToDriver(actor(), { user_id: randomUUID(), supplier_id: randomUUID() }),
    (e: unknown) => {
      if (!isTdErr(422, "tow_driver_incomplete")(e)) return false;
      return (e as Error).message.includes("full_name") && (e as Error).message.includes("yard_id");
    },
  );
});

test("T-11f: from-user com os três + pátio fora → 404; pátio ok → vínculo com nome e pátio", async () => {
  const yardId = randomUUID();
  const negado = new TowDriverService(new InMemoryTowDriverRepository(), undefined, undefined, async () => false);
  const ctx = actor();
  await assert.rejects(
    () => negado.linkUserToDriver(ctx, { user_id: randomUUID(), supplier_id: randomUUID(), full_name: "Ana", yard_id: yardId }),
    isTdErr(404, "TOW_DRIVER_YARD_NOT_FOUND"),
  );

  const aceito = new TowDriverService(new InMemoryTowDriverRepository(), undefined, undefined, async () => true);
  const supplierId = randomUUID();
  const targetUser = randomUUID();
  const linked = await aceito.linkUserToDriver(ctx, { user_id: targetUser, supplier_id: supplierId, full_name: "Ana", yard_id: yardId });
  assert.equal(linked.fullName, "Ana");
  assert.equal(linked.supplierId, supplierId);
  assert.equal(linked.yardId, yardId);
});

// B-CADASTROS-COMPLETOS (F7) — a edição (PATCH) também grava o pátio e respeita o alcance de quem edita.
test("T-11g: PATCH troca o pátio e grava; pátio fora do alcance do editor → 404 sem alterar", async () => {
  const ctx = actor();
  const yardA = randomUUID();
  const yardB = randomUUID(); // fora do alcance
  const yardC = randomUUID(); // dentro do alcance
  // Filtro de pai permissivo: o teste foca no serviço (yardId + alcance), não na visibilidade do fornecedor.
  const svc = new TowDriverService(
    new InMemoryTowDriverRepository(async () => () => true),
    undefined,
    undefined,
    async (_tenantId, yardId) => yardId === yardA || yardId === yardC,
  );
  const created = await svc.create(ctx, { full_name: "Ana", supplier_id: randomUUID(), yard_id: yardA });

  await assert.rejects(
    () => svc.update(ctx, created.id, { yard_id: yardB }),
    isTdErr(404, "TOW_DRIVER_YARD_NOT_FOUND"),
  );
  assert.equal((await svc.get(ctx, created.id)).yardId, yardA, "pátio de fora não altera o gravado");

  const updated = await svc.update(ctx, created.id, { yard_id: yardC });
  assert.equal(updated.yardId, yardC, "pátio dentro do alcance é gravado na edição");
});

// B-CADASTROS-COMPLETOS (correção) — o alcance vale também para o pátio ATUAL do registro, não só o destino.
test("T-11h: ator sem alcance no pátio atual não edita, desativa nem puxa o guincheiro (404, sem escrita)", async () => {
  const ctx = actor();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const dono = randomUUID(); // cria com alcance em A e B
  const ladrao = randomUUID(); // só alcança A
  const resolveYard = async (_tenantId: string, yardId: string, userId: string) =>
    userId === dono || yardId === yardA;
  const repo = new InMemoryTowDriverRepository(async () => () => true);
  const svc = new TowDriverService(repo, undefined, undefined, resolveYard);
  const donoActor = (): TowDriverActorContext => ({ ...ctx, userId: dono });
  const ladraoActor = (): TowDriverActorContext => ({ ...ctx, userId: ladrao });
  const created = await svc.create(donoActor(), { full_name: "Ana", supplier_id: randomUUID(), yard_id: yardB });

  await assert.rejects(
    () => svc.update(ladraoActor(), created.id, { is_active: false }),
    isTdErr(404, "TOW_DRIVER_YARD_NOT_FOUND"),
  );
  await assert.rejects(
    () => svc.update(ladraoActor(), created.id, { yard_id: yardA }),
    isTdErr(404, "TOW_DRIVER_YARD_NOT_FOUND"),
  );

  const intacto = await svc.get(ladraoActor(), created.id);
  assert.equal(intacto.yardId, yardB, "pátio fora do alcance não é gravado nem puxado");
  assert.equal(intacto.isActive, true, "desativação por fora do alcance não grava");
});

test("T-11i: guincheiro ainda sem pátio (virada) segue editável por quem tem a permissão", async () => {
  const ctx = actor();
  const repo = new InMemoryTowDriverRepository(async () => () => true);
  // resolveYard recusa tudo: só o caminho "sem pátio" deixa passar.
  const svc = new TowDriverService(repo, undefined, undefined, async () => false);
  const semPatio = await repo.create({ tenantId: ctx.tenantId, fullName: "Sem pátio", supplierId: randomUUID(), isActive: true, createdBy: ctx.userId, updatedBy: ctx.userId });
  const atualizado = await svc.update(ctx, semPatio.id, { full_name: "Completo agora" });
  assert.equal(atualizado.fullName, "Completo agora");
});

// B-CADASTROS-COMPLETOS (correção) — PATCH com obrigatório nulo/em branco recusa 400; ausente segue sem mexer.
test("T-11j: PATCH com full_name, supplier_id ou yard_id nulo/em branco → 400, sem alterar", async () => {
  const ctx = actor();
  const svc = new TowDriverService(
    new InMemoryTowDriverRepository(async () => () => true),
    undefined, undefined, async () => true,
  );
  const supplierId = randomUUID();
  const yardId = randomUUID();
  const d = await svc.create(ctx, { full_name: "Ana", supplier_id: supplierId, yard_id: yardId });

  for (const body of [
    { full_name: "" },
    { full_name: null },
    { full_name: "   " },
    { supplier_id: "" },
    { supplier_id: null },
    { yard_id: "" },
    { yard_id: null },
  ]) {
    await assert.rejects(() => svc.update(ctx, d.id, body), isTdErr(400, "TOW_DRIVER_INVALID"));
  }

  const intacto = await svc.get(ctx, d.id);
  assert.equal(intacto.fullName, "Ana");
  assert.equal(intacto.supplierId, supplierId);
  assert.equal(intacto.yardId, yardId);
});

test("T-11k: PATCH com campo obrigatório ausente no corpo não mexe no que já está", async () => {
  const ctx = actor();
  const svc = new TowDriverService(
    new InMemoryTowDriverRepository(async () => () => true),
    undefined, undefined, async () => true,
  );
  const supplierId = randomUUID();
  const d = await svc.create(ctx, { full_name: "Ana", supplier_id: supplierId, yard_id: randomUUID() });

  const updated = await svc.update(ctx, d.id, { full_name: "Ana Renomeada" });
  assert.equal(updated.fullName, "Ana Renomeada");
  assert.equal(updated.supplierId, supplierId);
  assert.equal(updated.yardId, d.yardId);
});