import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { waitForRoleSessionBlockedBy } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const WINNER = "Arrematante Sintético";
const NOTE = "NF-SINTETICA-1";

if (!connectionString) {
  test("leilao-diaria-dia-do-leilao-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Org = { tenantId: string; userId: string; profileId: string; yardId: string; headers: Record<string, string> };

  let harness: SessaoRealHarness | undefined;
  let mounting: Promise<SessaoRealHarness> | undefined;
  const mounted = () => (mounting ??= montarSessaoReal(connectionString).then((h) => (harness = h)));
  after(async () => {
    await mounting?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  const entryDay = new Date(Date.now() - 138 * MS_PER_DAY - 3 * HOUR).toISOString().slice(0, 10);
  const entryAt = new Date(entryDay + "T03:00:00.000Z");
  const atDay = (day: number) => new Date(entryAt.getTime() + day * MS_PER_DAY);
  const auctionOn = (day: number) => atDay(day).toISOString().slice(0, 10);
  const sale = { round_number: 1, sold_amount: "80000.00", winner_ref: WINNER, sale_note_reference: NOTE };

  async function newOrg(label: string): Promise<Org> {
    const h = await mounted();
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const { tenantId } = await novaOrganizacao(h, label);
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
    const user = await novoUsuario(h, tenantId, label, "manager");
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
    for (const key of new Set(ROLE_PERMISSIONS.manager)) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
    const service = await h.admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const table = await h.admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await h.admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profile = await h.admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: ["FRONT"], daily_service_catalog_id: service.id },
    });
    const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "Pátio", address: "Rua Sintética, 1", timezone: "America/Sao_Paulo" } });
    const session = await entrar(h, { tenantId, email: user.email, password: user.password });
    return { tenantId, userId: user.userId, profileId: profile.id, yardId: yard.id, headers: { authorization: `Bearer ${session.accessToken}` } };
  }

  // Veículo há 138 dias no pátio, com vistoria, remoção e avisos completos, já em lote na rodada 1.
  async function lottedProcess(org: Org, enteredAt = atDay(0), lotAt = atDay(100)): Promise<string> {
    const { admin } = await mounted();
    const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
    const processId = randomUUID();
    const payload = { from: null, to: "IN_REMOVAL" };
    const prevHash = genesisHash(org.tenantId, processId);
    const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
    await admin.$executeRaw`
      INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, yard_id, custody_seq_head, custody_hash_head)
      VALUES (${processId}::uuid, ${org.tenantId}::uuid, ${org.profileId}::uuid, 'Autoridade', true, 'Sem placa', 'AUCTION_ELIGIBLE', ${enteredAt}, ${org.yardId}::uuid, 1, ${hash})`;
    const [event] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, 1, 'STATUS_CHANGE', ${JSON.stringify(payload)}::jsonb, ${enteredAt}, ${prevHash}, ${hash}) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata)
      VALUES (${org.tenantId}::uuid, 'impound.custody_event.appended', 'custody_event', ${event!.id}, ${JSON.stringify({ processId, seq: 1, hash })}::jsonb)`;
    const [inspection] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, ${new Date(enteredAt.getTime() + HOUR)}, 'Sem avarias', 'Original', 'Bom', 'nenhum', 'nenhum', 'ABSENT', now(), ${org.userId}::uuid) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata)
      VALUES (${org.tenantId}::uuid, 'impound_intake_inspection', ${inspection!.id}::uuid, 'https://arquivos.invalid/frente.jpg', 'stored', ${JSON.stringify({ set: "FRONT" })}::jsonb)`;
    await admin.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, 'REMOVAL', 1, 150.00, 150.00, null)`;
    for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"]) {
      await admin.$executeRaw`
        INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
        VALUES (${org.tenantId}::uuid, ${processId}::uuid, ${kind}, 'ISSUED', now(), now(), 'POSTAL')`;
    }
    const auction = await service();
    const who = actor(org);
    await auction.registerEdict(who, processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-1/2026", published_at: new Date(lotAt.getTime() - 30 * MS_PER_DAY).toISOString(), business_days: 15 });
    await auction.setAppraisal(who, processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    // Prepara um lote histórico com livro vazio. Cada caso controla a emissão das diárias.
    const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const repository = new RlsPrismaAuctionRepository(admin);
    const input = { tenantId: org.tenantId, processId, roundNumber: 1, actorId: org.userId, occurredAt: lotAt };
    await repository.prepareAuctionAtomic({ ...input, expectedFrom: "AUCTION_ELIGIBLE" });
    await repository.lotAuctionAtomic({ ...input, expectedFrom: "AUCTION_PREP" });
    await admin.impoundDailySuspension.updateMany({
      where: { tenant_id: org.tenantId, process_id: processId, reason: "AUCTION" }, data: { ended_at: lotAt },
    });
    return processId;
  }

  async function service() {
    await mounted();
    return (await import("../src/modules/auction/auction.service.js")).createDefaultAuctionService();
  }

  // Só para arranjo e para a corrida; o que se prova pelas portas entra por login real.
  const actor = (org: Org) => ({ tenantId: org.tenantId, userId: org.userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim"] });

  async function linkedEvent(org: Org, processId: string) {
    const { admin } = await mounted();
    const audit = { created_by: org.userId, updated_by: org.userId };
    const event = await admin.auctionEvent.create({
      data: { tenant_id: org.tenantId, name: "Leilão", auction_on: new Date(auctionOn(130)), client_action_id: randomUUID(), ...audit },
    });
    const lot = await admin.auctionLot.create({ data: { tenant_id: org.tenantId, event_id: event.id, process_id: processId, ...audit } });
    const auctioneer = await admin.officialAuctioneer.create({ data: { tenant_id: org.tenantId, name: "Leiloeiro", ...audit } });
    const dispatch = await admin.auctionLotDispatch.create({
      data: { tenant_id: org.tenantId, event_id: event.id, auctioneer_id: auctioneer.id, status: "SENT", recipient_email: "teste@example.invalid", ...audit },
    });
    await admin.auctionLotDispatchItem.create({ data: { tenant_id: org.tenantId, dispatch_id: dispatch.id, lot_id: lot.id } });
    await admin.auctionLotDispatchAttempt.create({
      data: { tenant_id: org.tenantId, dispatch_id: dispatch.id, status: "SENT", started_at: atDay(100), completed_at: atDay(100) },
    });
    return event.id;
  }

  async function postSale(org: Org, processId: string, fields: Record<string, unknown> = {}) {
    const { baseUrl } = await mounted();
    return requestJson(baseUrl, `/api/v1/impound-processes/${processId}/auction/sale`, {
      method: "POST", headers: org.headers, body: { ...sale, ...fields },
    });
  }

  async function ledger(org: Org, processId: string) {
    const { admin } = await mounted();
    return admin.processCharge.findMany({ where: { tenant_id: org.tenantId, process_id: processId }, orderBy: { id: "asc" } });
  }

  async function accrue(org: Org, processId: string, days: number) {
    const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
    const charges = await createDefaultChargeService();
    return charges.accrueProcess(org.tenantId, processId, atDay(days), org.userId);
  }

  test("T-E01 diaria: enviado no 100, vendido no 130, lancado no 138", async () => {
    const org = await newOrg("diaria-no-leilao");
    const processId = await lottedProcess(org);
    await linkedEvent(org, processId);
    assert.equal((await accrue(org, processId, 138)).accrued, 138);
    const result = await postSale(org, processId);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const { admin } = await mounted();
    const attempt = await admin.auctionAttempt.findFirstOrThrow({ where: { tenant_id: org.tenantId, process_id: processId } });
    const process = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: processId } });
    assert.equal(attempt.auctioned_on?.toISOString().slice(0, 10), auctionOn(130));
    assert.equal(process.frozen_at?.getTime(), atDay(131).getTime() - 1);
    assert.equal(attempt.debt_snapshot_amount?.toFixed(2), "5350.00");
    const book = await ledger(org, processId);
    const reversed = book.filter((charge) => charge.kind === "ADJUSTMENT");
    const beyond = book.filter((charge) => charge.kind === "DAILY" && charge.period_seq! > 130);
    assert.equal(book.filter((charge) => charge.kind === "DAILY").length, 138);
    assert.deepEqual(reversed.map((charge) => charge.adjustment_of_charge_id).sort(), beyond.map((charge) => charge.id).sort());
    assert.equal(reversed.length, 8);
    assert.ok(reversed.every((charge) => charge.total_amount.toFixed(2) === "-40.00"));
  });

  test("T-E04 diaria: data desconhecida ou diferente nao grava", async () => {
    const org = await newOrg("validacao-da-data");
    const processId = await lottedProcess(org);
    const before = await ledger(org, processId);
    const unknown = await postSale(org, processId);
    assert.equal(unknown.status, 422, JSON.stringify(unknown.body));
    assert.match(JSON.stringify(unknown.body), /auction_date_required/);
    await linkedEvent(org, processId);
    for (const day of [-1, 99, 139]) {
      const result = await postSale(org, processId, { auction_on: auctionOn(day), accept_auction_date: true });
      assert.equal(result.status, 422, JSON.stringify(result.body));
      assert.match(JSON.stringify(result.body), /auction_date_invalid/);
    }
    const mismatch = await postSale(org, processId, { auction_on: auctionOn(129) });
    assert.equal(mismatch.status, 422, JSON.stringify(mismatch.body));
    assert.match(JSON.stringify(mismatch.body), /auction_date_differs/);
    assert.deepEqual(await ledger(org, processId), before);
    const { admin } = await mounted();
    assert.equal(await admin.auctionAttempt.count({ where: { tenant_id: org.tenantId, process_id: processId } }), 0);
    const accepted = await postSale(org, processId, { auction_on: auctionOn(129), accept_auction_date: true });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  });

  test("T-E01 falha ao gravar a venda desfaz até os estornos na transação", async () => {
    const org = await newOrg("falha-na-gravacao");
    const processId = await lottedProcess(org);
    await accrue(org, processId, 138);
    const before = await ledger(org, processId);
    const { admin } = await mounted();
    const { PrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const { withTenantRlsBudget } = await import("../src/database/rls.js");
    let reachedSale = false;

    await assert.rejects(withTenantRlsBudget(admin, org.tenantId, { maxWait: 5_000, timeout: 60_000 }, async (tx) => {
      const failOnSaleWrite = new Proxy(tx, {
        get(target, property, receiver) {
          if (property !== "auctionAttempt") return Reflect.get(target, property, receiver);
          return new Proxy(target.auctionAttempt, {
            get(attempts, name, delegate) {
              if (name !== "create") return Reflect.get(attempts, name, delegate);
              return async () => {
                reachedSale = true;
                assert.equal(await target.processCharge.count({ where: { tenant_id: org.tenantId, process_id: processId, kind: "ADJUSTMENT" } }), 8);
                throw new Error("falha de gravação simulada");
              };
            },
          });
        },
      });
      await new PrismaAuctionRepository(failOnSaleWrite).recordSaleAtomic({
        tenantId: org.tenantId, processId, expectedFrom: "LOTTED", roundNumber: 1,
        soldAmount: sale.sold_amount, winnerRef: WINNER, saleNoteReference: NOTE,
        auctionOn: auctionOn(130), actorId: org.userId, occurredAt: atDay(138),
      });
    }), /falha de gravação simulada/);
    assert.equal(reachedSale, true);
    assert.deepEqual(await ledger(org, processId), before);
    const process = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: processId } });
    assert.deepEqual([process.status, process.frozen_at], ["LOTTED", null]);
    assert.equal(await admin.auctionAttempt.count({ where: { tenant_id: org.tenantId, process_id: processId } }), 0);
  });

  test("T-E01 diária posterior paga bloqueia a venda e qualquer escrita", async (t) => {
    const org = await newOrg("diaria-quitada");
    const processId = await lottedProcess(org);
    const { admin, role } = await mounted();
    await accrue(org, processId, 138);
    const before = (await ledger(org, processId)).map((charge) =>
      charge.kind === "DAILY" && charge.period_seq === 138 ? { ...charge, settled_at: atDay(138) } : charge);
    let saleRequest: ReturnType<typeof postSale> | undefined;
    t.after(async () => { await saleRequest?.catch(() => undefined); });
    await admin.$transaction(async (payment) => {
      const [{ pid }] = await payment.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await payment.$queryRaw`
        SELECT id FROM impound_processes WHERE tenant_id = ${org.tenantId}::uuid AND id = ${processId}::uuid FOR UPDATE
      `;
      await payment.$executeRaw`
        UPDATE process_charges SET settled_at = ${atDay(138)}
        WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid AND kind = 'DAILY' AND period_seq = 138
      `;
      saleRequest = postSale(org, processId, { auction_on: auctionOn(130) });
      // Observa a venda por outra sessão para que o retrato de atividade não fique preso à transação do pagamento.
      await waitForRoleSessionBlockedBy(admin, {
        roleName: role.roleName, blockedByPid: pid, locktypes: ["transactionid", "tuple"],
        label: "venda atrás do pagamento da diária posterior", timeoutMs: 8_000,
      });
    }, { timeout: 15_000 });
    const result = await saleRequest!;
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.match(JSON.stringify(result.body), /auction_daily_reversal_blocked/);
    assert.deepEqual(await ledger(org, processId), before);
    const process = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: processId } });
    assert.equal(process.status, "LOTTED");
    assert.equal(process.frozen_at, null);
    assert.equal(await admin.auctionAttempt.count({ where: { tenant_id: org.tenantId, process_id: processId } }), 0);
  });

  test("G3 diária posterior paga na virada de São Paulo retorna 409 e não grava", async () => {
    const org = await newOrg("virada-sao-paulo");
    const enteredAt = new Date("2019-02-15T02:30:00Z");
    const processId = await lottedProcess(org, enteredAt, enteredAt);
    const { admin } = await mounted();
    const where = { tenant_id: org.tenantId, process_id: processId };
    const processWhere = { tenant_id: org.tenantId, id: processId };
    const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
    assert.equal((await (await createDefaultChargeService()).accrueProcess(
      org.tenantId, processId, new Date("2019-02-18T02:30:00Z"), org.userId,
    )).accrued, 3);
    const firstThree = [
      { seq: 1, date: "2019-02-15", amount: 40 },
      { seq: 2, date: "2019-02-16", amount: 30 },
      { seq: 3, date: "2019-02-16", amount: 40 },
    ];
    for (const { seq, date, amount } of firstThree) {
      const { count } = await admin.processCharge.updateMany({
        where: { ...where, kind: "DAILY", period_seq: seq, ref_date: new Date(date) },
        data: { unit_amount: amount, total_amount: amount, settled_at: seq === 3 ? new Date("2019-02-19T03:00:00Z") : null },
      });
      assert.equal(count, 1);
    }
    const before = await ledger(org, processId);
    const process = await admin.impoundProcess.findFirstOrThrow({ where: processWhere });
    const suspensions = await admin.impoundDailySuspension.findMany({ where, orderBy: { id: "asc" } });
    const result = await postSale(org, processId, { auction_on: "2019-02-16" });
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.match(JSON.stringify(result.body), /auction_daily_reversal_blocked/);
    assert.deepEqual(await ledger(org, processId), before);
    assert.deepEqual(await admin.impoundProcess.findFirstOrThrow({ where: processWhere }), process);
    assert.deepEqual(await admin.impoundDailySuspension.findMany({ where, orderBy: { id: "asc" } }), suspensions);
    assert.equal(await admin.auctionAttempt.count({ where }), 0);
  });
}
