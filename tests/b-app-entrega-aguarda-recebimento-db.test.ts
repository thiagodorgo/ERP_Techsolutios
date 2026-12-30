import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { concederEmpresaInteira } from "./helpers/whole-company-access.js";

// B-APP-PONTA-A-PONTA FP-5a — a entrega concluída no app aparece na web como "Chegou, aguardando recebimento". PostgreSQL de
// verdade, pelas rotas, com sessão real e papel efêmero NOSUPERUSER NOBYPASSRLS. A marca (quando e quem) nasce no mesmo
// UPDATE que conclui a OS; o processo a lê pelo vínculo service_order_id, tenha sido aberto antes ou depois da entrega.

const SYNC = "/api/v1/mobile/sync/work-order-actions";
const LIST = "/api/v1/impound-processes";
const KEYS = ["work_orders:status", "mobile:tow:access", "mobile:tow:intake", "impound:read", "impound:transition"];
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("FP-5a: a fila aguardando recebimento exige DATABASE_URL", { skip: "PostgreSQL indisponível." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = "teste-fp5a-entrega";
  process.env.JWT_EXPIRES_IN = "15m";

  let h: SessaoRealHarness | undefined;
  const harness = async () => (h ??= await montarSessaoReal(connectionString));
  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  type Org = Awaited<ReturnType<typeof newOrg>>;

  // A pessoa da organização vê a empresa inteira; os pátios Norte e Sul são da mesma organização.
  async function newOrg(tag: string, extraKeys: readonly string[] = []) {
    const h = await harness();
    const org = await novaOrganizacao(h, tag, { roleKey: "operator" });
    await concederEmpresaInteira(h.admin, org.tenantId, org.userId);
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    for (const key of [...KEYS, ...extraKeys]) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
    }
    const yard = async (name: string) => (await h.admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(h.admin, org.tenantId), name, address: "Rua do teste" } })).id;
    const profile = await h.admin.jurisdictionProfile.create({ data: { tenant_id: org.tenantId, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT" } });
    const { accessToken: token } = await entrar(h, org);
    const { name } = await h.admin.user.findUniqueOrThrow({ where: { id: org.userId } });
    return { tenantId: org.tenantId, userId: org.userId, name, token, north: await yard("Norte"), south: await yard("Sul"), profile };
  }

  async function order(org: Org, yardId: string): Promise<string> {
    const h = await harness();
    return (await h.admin.workOrder.create({
      data: { tenant_id: org.tenantId, code: `OS-${randomUUID()}`, title: "Remoção", status: "in_progress", yard_id: yardId },
    })).id;
  }

  async function custody(org: Org, yardId: string, serviceOrderId: string, plate: string): Promise<string> {
    const h = await harness();
    const p = org.profile;
    return (await h.admin.impoundProcess.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, profile_id: p.id, service_order_id: serviceOrderId, origin_authority: "Autoridade",
      status: "IN_REMOVAL", vehicle_plate: plate, vehicle_model: "Modelo", vehicle_color: "Cinza", owner_name: "Proprietário do teste",
      regime_scope: p.scope, regime_owner_notif_days: p.owner_notif_days, regime_notice_edict_day: p.notice_edict_day,
      regime_auction_eligible_day: p.auction_eligible_day, regime_auction_edict_business_days: p.auction_edict_business_days,
      regime_daily_model: p.daily_model, regime_daily_cap: p.daily_cap, regime_release_requirements: [],
    } })).id;
  }

  const intake = (workOrderId: string, clientActionId: string = randomUUID()) => ({
    client_action_id: clientActionId,
    type: "work_order.tow_complete_with_intake",
    payload: {
      work_order_id: workOrderId, version: "tow_intake_v1", drv_number: "DRV-1024",
      vehicle: { plate: "BRA2E19", brand: "Scania", model: "P360", color: "branco" },
      driver: { name: "Guincheiro Teste", document: "11122233344", phone: "11999998888" },
      owner: { name: "Proprietário Teste", document: "55566677788", phone: "11977776666" },
      call: { origin: "Rodovia A", destination: "Pátio Central" },
    },
  });

  async function send(token: string, action: unknown) {
    const reply = await requestJson((await harness()).baseUrl, SYNC, {
      method: "POST", headers: portador(token), body: { client_batch_id: randomUUID(), actions: [action] },
    });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.data;
  }

  async function queue(token: string, extra = "") {
    const reply = await requestJson((await harness()).baseUrl, `${LIST}?queue=awaiting_receipt${extra}`, { headers: portador(token) });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const body = reply.body.data ?? reply.body;
    return body.items as Array<{ id: string; enteredAt: string | null; delivery: { deliveredAt: string; deliveredBy: string; deliveredByName: string } | null }>;
  }

  const mark = async (id: string) =>
    (await harness()).admin.workOrder.findUniqueOrThrow({ where: { id }, select: { status: true, completed_at: true, completed_by: true, updated_by: true } });

  async function forgetMemoryReceipts() {
    const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
    resetMobileWorkOrderSyncRuntimeForTests();
  }

  test("FP-5a G1: falha do evento no lote desfaz a conclusão e o reenvio entrega uma única vez", async () => {
    const org = await newOrg("g1");
    const os = await order(org, org.north);
    const processId = await custody(org, org.north, os, "ENT5A05");
    const action = {
      client_action_id: randomUUID(),
      type: "work_order.status_change",
      payload: { work_order_id: os, status: "completed" },
    };
    const { admin } = await harness();
    const events = () => admin.workOrderEvent.count({ where: { work_order_id: os, event_type: "work_order_completed" } });
    const before = await mark(os);
    const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
    const original = PrismaWorkOrderRepository.prototype.createEvent;
    let attempts = 0;
    PrismaWorkOrderRepository.prototype.createEvent = async function (input) {
      if (input.workOrderId === os && input.eventType === "work_order_completed") {
        attempts++;
        throw new Error("G1: falha ao gravar o evento de conclusão");
      }
      return original.call(this, input);
    };
    try {
      const result = await send(org.token, action);
      assert.equal(attempts, 1, JSON.stringify(result));
      assert.equal(result.summary.rejected, 1);
      assert.equal(result.rejected[0].error.reason, "invalid_action");
      assert.deepEqual({ order: await mark(os), queue: await queue(org.token), events: await events() },
        { order: before, queue: [], events: 0 });
    } finally {
      PrismaWorkOrderRepository.prototype.createEvent = original;
    }

    assert.equal((await send(org.token, action)).summary.accepted, 1);
    const completed = await mark(os);
    assert.equal(completed.status, "completed");
    assert.equal(completed.completed_by, org.userId);
    assert.ok(completed.completed_at);
    assert.equal((await send(org.token, action)).summary.already_applied, 1);
    assert.deepEqual(await mark(os), completed);
    assert.equal(await events(), 1);
    assert.deepEqual((await queue(org.token)).map(row => row.id), [processId]);
  });

  test("FP-5a DB1: concluir no app põe o carro na fila com hora e entregador; reenvio não remarca; a diária não começa", async () => {
    const org = await newOrg("db1", ["impound:receive"]);
    const os = await order(org, org.north);
    const processId = await custody(org, org.north, os, "ENT1A01");
    assert.deepEqual(await queue(org.token), [], "em andamento não chegou");

    const action = intake(os);
    assert.equal((await send(org.token, action)).summary.accepted, 1);
    const first = await mark(os);
    assert.equal(first.completed_by, org.userId);
    const [row, ...rest] = await queue(org.token);
    assert.equal(rest.length, 0);
    assert.equal(row.id, processId);
    assert.deepEqual(row.delivery, { deliveredAt: first.completed_at!.toISOString(), deliveredBy: org.userId, deliveredByName: org.name });
    assert.equal(row.enteredAt, null);

    await forgetMemoryReceipts();
    assert.equal((await send(org.token, action)).summary.already_applied, 1);
    assert.deepEqual(await mark(os), first, "o reenvio não mexe na marca");

    const h = await harness();
    const operator = await novoUsuario(h, org.tenantId, "db1-recepcao");
    const tenant_id = org.tenantId;
    await h.admin.userAccessScope.create({ data: {
      tenant_id, user_id: operator.userId, scope_type: "YARD", yard_id: org.north,
      created_by: org.userId, updated_by: org.userId,
    } });
    const { accessToken } = await entrar(h, { tenantId: tenant_id, email: operator.email, password: operator.password });
    const headers = portador(accessToken);
    const detailPath = `${LIST}/${processId}`;
    const transition = (to: string, token = accessToken) => requestJson(h.baseUrl, `${detailPath}/transitions`, {
      method: "POST", headers: portador(token), body: { to },
    });
    const readiness = async () => {
      const detail = await requestJson(h.baseUrl, detailPath, { headers });
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      return (detail.body.data as { canReceiveVehicle?: boolean }).canReceiveVehicle;
    };
    const arrival = await transition("RECEPTION");
    assert.equal(arrival.status, 200, JSON.stringify(arrival.body));
    const [inReception] = await queue(accessToken);
    assert.ok(inReception.enteredAt, "a entrada nasce na chegada registrada na web");
    assert.ok(new Date(inReception.enteredAt) >= first.completed_at!);

    // A vistoria concluída é a pré-condição deste teste da entrega até o recebimento.
    await h.admin.jurisdictionProfile.update({ where: { id: org.profile.id }, data: { required_photo_sets: ["FRONT"] } });
    const inspection = await h.admin.intakeInspection.create({ data: {
      tenant_id, process_id: processId, inspected_at: new Date(), completed_at: new Date(), completed_by: operator.userId,
      bodywork_state: "Sem avarias", paint_state: "Sem riscos", tires_state: "Em bom estado",
      internal_objects: "Nenhum", missing_equipment: "Nenhum",
    } });
    await h.admin.attachment.create({ data: {
      tenant_id, entity_type: "impound_intake_inspection", entity_id: inspection.id,
      file_url: "local://front.jpg", file_name: "front.jpg", status: "stored", metadata: { stage: "ENTRY", position: "FRONT" },
    } });
    assert.equal(await readiness(), false);
    const beforeReview = await transition("ACTIVE_CUSTODY");
    assert.equal(beforeReview.status, 409, JSON.stringify(beforeReview.body));
    assert.equal(beforeReview.body.error?.reason, "reception_documents_unconfirmed");
    assert.deepEqual(await queue(accessToken), [inReception]);

    const confirmed = await requestJson(h.baseUrl, `${detailPath}/reception-documents/confirm`, {
      method: "POST", headers, body: { version: 0, paper: ["trv"] },
    });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(await readiness(), true);

    const rejected = await transition("ACTIVE_CUSTODY", org.token);
    assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
    assert.equal(rejected.body.error?.reason, "reception_deliverer_cannot_receive");
    const received = await transition("ACTIVE_CUSTODY");
    assert.equal(received.status, 200, JSON.stringify(received.body));
    const final = received.body.data as { status: string; enteredAt: string };
    assert.equal(final.status, "ACTIVE_CUSTODY");
    assert.equal(final.enteredAt, inReception.enteredAt);
    assert.deepEqual(await queue(accessToken), [], "recebido sai da fila");
    assert.deepEqual(await mark(os), first, "o recebimento não muda a autoria da entrega");
  });

  test("FP-5a DB2: a falha no meio da conclusão não deixa marca nem põe o carro na fila", async () => {
    const org = await newOrg("db2");
    const os = await order(org, org.north);
    await custody(org, org.north, os, "ENT2A01");
    const { PrismaApprovalRepository } = await import("../src/modules/work-orders/approval-prisma.repository.js");
    const original = PrismaApprovalRepository.prototype.request;
    PrismaApprovalRepository.prototype.request = async () => {
      throw new Error("FP-5a: falha injetada");
    };
    try {
      assert.equal((await send(org.token, intake(os))).summary.rejected, 1);
    } finally {
      PrismaApprovalRepository.prototype.request = original;
    }
    assert.deepEqual(await mark(os), { status: "in_progress", completed_at: null, completed_by: null, updated_by: null });
    assert.deepEqual(await queue(org.token), []);
  });

  test("FP-5a DB3: duas conclusões ao mesmo tempo, por pessoas e portas diferentes, deixam uma marca só e coerente", async () => {
    const h = await harness();
    const org = await newOrg("db3");
    const other = await novoUsuario(h, org.tenantId, "db3-outro");
    await concederEmpresaInteira(h.admin, org.tenantId, other.userId);
    const { accessToken: otherToken } = await entrar(h, { tenantId: org.tenantId, email: other.email, password: other.password });
    for (let round = 0; round < 5; round += 1) {
      const os = await order(org, org.north);
      await custody(org, org.north, os, `ENT3A0${round}`);
      const statusAction = { client_action_id: randomUUID(), type: "work_order.status_change", payload: { work_order_id: os, status: "completed" } };
      await Promise.all([send(org.token, intake(os)), send(otherToken, statusAction)]);
      const events = await h.admin.workOrderEvent.findMany({ where: { work_order_id: os, event_type: "work_order_completed", from_status: "in_progress" } });
      assert.equal(events.length, 1, "uma saída só de 'em andamento'");
      const final = await mark(os);
      assert.equal(final.status, "completed");
      assert.equal(final.completed_by, events[0].actor_user_id, "o entregador é quem concluiu primeiro");
      // Quem conclui de novo a OS já concluída (a rota aceita) não troca a hora nem o entregador.
      const loser = final.completed_by === org.userId ? otherToken : org.token;
      const repeated = { client_action_id: randomUUID(), type: "work_order.status_change", payload: { work_order_id: os, status: "completed" } };
      assert.equal((await send(loser, repeated)).summary.accepted, 1);
      const { completed_at, completed_by } = await mark(os);
      assert.deepEqual({ completed_at, completed_by }, { completed_at: final.completed_at, completed_by: final.completed_by });
    }
    assert.equal((await queue(org.token)).length, 5);
  });

  test("FP-5a DB4: cada um vê só o pátio que alcança; outra organização não vê nada; processo aberto depois da entrega aparece", async () => {
    const h = await harness();
    const org = await newOrg("db4");
    const stranger = await newOrg("db4-outra");
    const yardUser = await novoUsuario(h, org.tenantId, "db4-norte");
    await h.admin.userAccessScope.create({ data: {
      tenant_id: org.tenantId, user_id: yardUser.userId, scope_type: "YARD", yard_id: org.north, created_by: org.userId, updated_by: org.userId,
    } });
    const { accessToken: yardToken } = await entrar(h, { tenantId: org.tenantId, email: yardUser.email, password: yardUser.password });
    const north = await order(org, org.north);
    const south = await order(org, org.south);
    for (const os of [north, south]) assert.equal((await send(org.token, intake(os))).summary.accepted, 1);
    // A custódia abre depois da entrega, como faz a rotina que abre o processo da OS concluída.
    const northProcess = await custody(org, org.north, north, "ENT4N01");
    const southProcess = await custody(org, org.south, south, "ENT4S01");
    const foreignOrder = await order(stranger, stranger.north);
    assert.equal((await send(stranger.token, intake(foreignOrder))).summary.accepted, 1);
    const foreign = await custody(stranger, stranger.north, foreignOrder, "ENT4F01");

    assert.deepEqual((await queue(org.token)).map((row) => row.id).sort(), [northProcess, southProcess].sort());
    assert.deepEqual((await queue(yardToken)).map((row) => row.id), [northProcess]);
    assert.deepEqual(await queue(yardToken, `&yard_id=${org.south}`), [], "pedir o outro pátio não abre a porta");
    assert.deepEqual((await queue(stranger.token)).map((row) => row.id), [foreign]);
    assert.equal((await queue(yardToken))[0].delivery?.deliveredBy, org.userId);
  });
}
