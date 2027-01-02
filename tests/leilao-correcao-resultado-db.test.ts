import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

// B-LEILAO-ENVIO-E-RETORNO (V2, T-E07/T-E08/T-E20) — PostgreSQL real, papel NOSUPERUSER/NOBYPASSRLS, login real.
// A importação que traz resultado diferente do gravado cria a diferença PENDENTE; outra pessoa confirma ou recusa o
// conjunto, com motivo; quem enviou não confirma (409 self_confirmation_forbidden); com diferença pendente o pagamento
// não se confirma (409 result_difference_pending); vendido e sem lance trocados se corrigem juntos ou nenhum; depois
// de uma correção confirmada, reenviar o arquivo antigo MOSTRA a diferença (nunca "completo"). Molde da semeadura:
// tests/leilao-resultado-diferente-db.test.ts (V1).

const connectionString = process.env.DATABASE_URL;
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;

if (!connectionString) {
  test("leilao-correcao-resultado-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Person = { userId: string; headers: Record<string, string> };
  type Org = { tenantId: string; profileId: string; yardId: string; a: Person; b: Person; c: Person };

  let harness: SessaoRealHarness | undefined;
  let mounting: Promise<SessaoRealHarness> | undefined;
  const mounted = () => (mounting ??= montarSessaoReal(connectionString).then((h) => (harness = h)));
  after(async () => {
    await mounting?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  // Organização com A (envia), B e C (decidem), todos no alcance da organização inteira.
  async function newOrg(label: string): Promise<Org> {
    const h = await mounted();
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const { tenantId } = await novaOrganizacao(h, label, { roleKey: "manager" });
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
    for (const key of new Set(ROLE_PERMISSIONS.manager)) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    const people: Person[] = [];
    for (const suffix of ["a", "b", "c"]) {
      const user = await novoUsuario(h, tenantId, `${label}-${suffix}`, "manager");
      await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
      const session = await entrar(h, { tenantId, email: user.email, password: user.password });
      people.push({ userId: user.userId, headers: { authorization: `Bearer ${session.accessToken}` } });
    }
    const service = await h.admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const table = await h.admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await h.admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profile = await h.admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: ["FRONT"], daily_service_catalog_id: service.id },
    });
    const branchId = await insertFilialSql(h.admin, tenantId);
    const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Rua Sintética, 1", timezone: "America/Sao_Paulo" } });
    return { tenantId, profileId: profile.id, yardId: yard.id, a: people[0]!, b: people[1]!, c: people[2]! };
  }

  // As mesmas três pessoas servem a todos os casos: cada caso cria o próprio veículo e o próprio leilão, e o arquivo
  // não passa do limite de entradas por endereço, que é regra do produto.
  let team: Promise<Org> | undefined;
  const sharedOrg = () => (team ??= newOrg("v2-equipe"));

  // Veículo há 90 dias no pátio, completo e já em lote na rodada 1 (mesmo molde da V1).
  async function lottedProcess(org: Org): Promise<string> {
    const { admin } = await mounted();
    const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
    const processId = randomUUID();
    const enteredAt = new Date(Date.now() - 90 * MS_PER_DAY - 2 * HOUR);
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
      VALUES (${org.tenantId}::uuid, ${processId}::uuid, ${new Date(enteredAt.getTime() + HOUR)}, 'Sem avarias', 'Original', 'Bom', 'nenhum', 'nenhum', 'ABSENT', now(), ${org.a.userId}::uuid) RETURNING id`;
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
    await auction.registerEdict(actor(org), processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-1/2026", published_at: new Date(Date.now() - 30 * MS_PER_DAY).toISOString(), business_days: 15 });
    await auction.setAppraisal(actor(org), processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "5000.00" });
    await auction.prepareForAuction(actor(org), processId, { round_number: 1 });
    await auction.lotForAuction(actor(org), processId, { round_number: 1 });
    return processId;
  }

  async function service() {
    await mounted();
    return (await import("../src/modules/auction/auction.service.js")).createDefaultAuctionService();
  }

  const actor = (org: Org) => ({ tenantId: org.tenantId, userId: org.a.userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim"] });

  const today = () => localDateStr(new Date(), "America/Sao_Paulo");

  async function eventWith(org: Org, processIds: string[], auctionOn = today()): Promise<string> {
    const { admin } = await mounted();
    const [event] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
      VALUES (${org.tenantId}::uuid, 'Leilão Sintético', ${auctionOn}::date, 'DRAFT', 1, gen_random_uuid(), ${org.a.userId}::uuid, ${org.a.userId}::uuid) RETURNING id`;
    for (const processId of processIds) {
      await admin.$executeRaw`
        INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
        VALUES (${org.tenantId}::uuid, ${event!.id}::uuid, ${processId}::uuid, 'PLANNED', ${org.a.userId}::uuid, ${org.a.userId}::uuid)`;
    }
    return event!.id;
  }

  let files = 0;
  type Line = { process_id: string; outcome: string; round_number?: string; sold_amount?: string; winner_ref?: string; sale_note_reference?: string };
  function csv(lines: Line[], auctionOn = today()): string {
    const header = "outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id,auction_on,lot_number";
    const body = lines.map((line) => [
      line.outcome, line.round_number ?? "1", line.sold_amount ?? "", line.winner_ref ?? "", line.sale_note_reference ?? "",
      line.process_id, auctionOn, `L-${++files}`,
    ].join(","));
    return `${header}\n${body.join("\n")}\n`;
  }

  const call = async (person: Person, method: "GET" | "POST", path: string, body?: Record<string, unknown>) =>
    requestJson((await mounted()).baseUrl, `/api/v1${path}`, { method, headers: person.headers, ...(body ? { body } : {}) });

  const importFile = async (person: Person, eventId: string, content: string) => {
    const { status, body } = await call(person, "POST", `/auction-events/${eventId}/result-import`, { content, file_name: "resultado.csv" });
    assert.ok(body.data, `${status} ${JSON.stringify(body)}`);
    return { status, data: body.data as { status: string; rows: Array<{ status: string; code?: string; reason?: string; changed?: string[] }> } };
  };

  const listDifferences = async (person: Person, eventId: string) => {
    const { status, body } = await call(person, "GET", `/auction-events/${eventId}/result-differences`);
    assert.equal(status, 200, JSON.stringify(body));
    // A lista responde o corpo direto, sem o envelope `data` (leilao-correcao-resultado-rota.test.ts).
    return (body as { differences: Array<Record<string, unknown>> }).differences;
  };

  const decide = (person: Person, eventId: string, ids: string[], decision: string, reason: string) =>
    call(person, "POST", `/auction-events/${eventId}/result-differences/decide`, { difference_ids: ids, decision, reason });

  const attemptOf = async (org: Org, processId: string, round = 1) => {
    const [row] = await (await mounted()).admin.$queryRaw<Array<{ outcome: string; sold_amount: string | null; status: string; frozen_at: Date | null }>>`
      SELECT a.outcome, a.sold_amount::text AS sold_amount, p.status, p.frozen_at
      FROM auction_attempts a JOIN impound_processes p ON p.tenant_id = a.tenant_id AND p.id = a.process_id
      WHERE a.tenant_id = ${org.tenantId}::uuid AND a.process_id = ${processId}::uuid AND a.round_number = ${round}`;
    return row!;
  };

  // T-E07 · CA-E07 — quem mandou não confirma; o valor antigo fica guardado; pagamento espera a decisão.
  test("correcao: outra pessoa confirma", async () => {
    const { admin, client } = await mounted();
    const [posture] = await client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    const org = await sharedOrg();
    const processId = await lottedProcess(org);
    const eventId = await eventWith(org, [processId]);

    const first = await importFile(org.a, eventId, csv([{ process_id: processId, outcome: "SOLD", sold_amount: "80000.00", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" }]));
    assert.equal(first.data.status, "COMPLETE", JSON.stringify(first.data));

    const second = await importFile(org.a, eventId, csv([{ process_id: processId, outcome: "SOLD", sold_amount: "8000.00", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" }]));
    assert.equal(second.data.status, "PARTIAL");
    assert.deepEqual(second.data.rows[0] && { status: second.data.rows[0]!.status, code: second.data.rows[0]!.code, changed: second.data.rows[0]!.changed },
      { status: "REJECTED", code: "RESULT_DIFFERS", changed: ["sold_amount"] });

    const pending = await listDifferences(org.a, eventId);
    assert.equal(pending.length, 1, JSON.stringify(pending));
    const difference = pending[0]!;
    assert.equal(difference.process_id, processId);
    assert.deepEqual(difference.saved, { outcome: "SOLD", sold_amount: "80000.00" });
    assert.deepEqual(difference.proposed, { outcome: "SOLD", sold_amount: "8000.00" });
    const id = String(difference.id);

    // Quem enviou não confirma (E2.5 exige motivo + organização inteira; sem motivo, a recusa continua).
    const self = await decide(org.a, eventId, [id], "confirm", "");
    assert.equal(self.status, 409, JSON.stringify(self.body));
    assert.equal((self.body as { error: { reason: string } }).error.reason, "self_confirmation_forbidden");
    const selfReason = await decide(org.a, eventId, [id], "confirm", "eu confirmo o meu próprio envio");
    assert.equal(selfReason.status, 409, JSON.stringify(selfReason.body));

    // Com diferença pendente, o pagamento NÃO se confirma (409 result_difference_pending).
    const close = await call(org.b, "POST", `/impound-processes/${processId}/auction/close`, { round_number: 1, payment_confirmed: true });
    assert.equal(close.status, 409, JSON.stringify(close.body));
    assert.equal((close.body as { error: { reason: string } }).error.reason, "result_difference_pending");

    // Outra pessoa confirma, com motivo.
    const confirmed = await decide(org.b, eventId, [id], "confirm", "o leiloeiro retificou o valor do arremate");
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.deepEqual(confirmed.body.data ?? confirmed.body, { decided: 1, status: "CONFIRMED" });

    // A linha da venda é atualizada (tudo lê dela); o valor antigo fica na tabela e na cadeia.
    const attempt = await attemptOf(org, processId);
    assert.equal(attempt.outcome, "SOLD");
    assert.equal(attempt.sold_amount, "8000.00");
    const [row] = await admin.$queryRaw<Array<{ status: string; saved_sold_amount: string; decided_by: string; decision_reason: string }>>`
      SELECT status, saved_sold_amount::text AS saved_sold_amount, decided_by::text, decision_reason FROM auction_result_differences WHERE id = ${id}::uuid`;
    assert.deepEqual({ status: row!.status, saved: row!.saved_sold_amount, decider: row!.decided_by === org.b.userId, reason: row!.decision_reason.length > 0 },
      { status: "CONFIRMED", saved: "80000.00", decider: true, reason: true });
    const [chain] = await admin.$queryRaw<Array<{ payload: { from: { sold_amount: string }; to: { sold_amount: string } } }>>`
      SELECT payload FROM custody_events WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid AND type = 'AUCTION_RESULT_CORRECTED'`;
    assert.equal(chain!.payload.from.sold_amount, "80000.00");
    assert.equal(chain!.payload.to.sold_amount, "8000.00");

    // Isolamento: outra organização não vê nem decide (404 igual ao inexistente).
    const other = await newOrg("v2-outra");
    const hidden = await call(other.a, "GET", `/auction-events/${eventId}/result-differences`);
    assert.equal(hidden.status, 404, JSON.stringify(hidden.body));
    assert.equal((hidden.body as { error: { reason: string } }).error.reason, "event_not_found");
    const cross = await decide(other.a, eventId, [id], "confirm", "tentativa entre organizações");
    assert.equal(cross.status, 404, JSON.stringify(cross.body));
  });

  // T-E08 · CA-E08 — vendido e sem lance trocados entre dois veículos: juntos ou nenhum; veículo que seguiu outro
  // caminho recusa; os dias são relançados uma vez.
  test("correcao: resultado trocado entre dois veiculos", async (t) => {
    const { admin } = await mounted();
    const org = await sharedOrg();
    const [deserted, sold] = [await lottedProcess(org), await lottedProcess(org)].sort() as [string, string];
    const auctionOn = localDateStr(new Date(Date.now() - 3 * MS_PER_DAY), "America/Sao_Paulo");
    const eventId = await eventWith(org, [sold, deserted], auctionOn);

    const first = await importFile(org.a, eventId, csv([
      { process_id: sold, outcome: "SOLD", sold_amount: "80000.00", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" },
      { process_id: deserted, outcome: "DESERTED" },
    ], auctionOn));
    assert.equal(first.data.status, "COMPLETE", JSON.stringify(first.data));

    const swap = await importFile(org.a, eventId, csv([
      { process_id: sold, outcome: "DESERTED" },
      { process_id: deserted, outcome: "SOLD", sold_amount: "5000.00", winner_ref: "Arrematante Dois", sale_note_reference: "NF-2" },
    ], auctionOn));
    assert.equal(swap.data.status, "PARTIAL");
    const pending = await listDifferences(org.a, eventId);
    assert.equal(pending.length, 2, JSON.stringify(pending));
    const ids = pending.map((row) => String(row.id));

    // Falhou uma, nenhuma muda: a linha gravada do vendido deriva (outra correção concorrente) → o conjunto inteiro recusa.
    await admin.$executeRaw`UPDATE auction_attempts SET sale_note_reference = 'NF-DERIVADA' WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${sold}::uuid AND round_number = 1`;
    const stale = await decide(org.b, eventId, ids, "confirm", "troca dos dois resultados");
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal((stale.body as { error: { reason: string } }).error.reason, "result_difference_stale");
    assert.equal((await attemptOf(org, deserted)).outcome, "DESERTED", "o segundo veículo não muda sozinho");
    await admin.$executeRaw`UPDATE auction_attempts SET sale_note_reference = 'NF-1' WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${sold}::uuid AND round_number = 1`;

    // Veículo que seguiu outro caminho recusa: o sem-lance entra em outro lote ativo.
    await admin.auctionLot.updateMany({
      where: { tenant_id: org.tenantId, event_id: eventId, process_id: deserted }, data: { status: "CANCELLED" },
    });
    const otherEvent = await eventWith(org, [deserted]);
    const moved = await decide(org.b, eventId, ids, "confirm", "troca dos dois resultados");
    assert.equal(moved.status, 409, JSON.stringify(moved.body));
    assert.equal((moved.body as { error: { reason: string } }).error.reason, "vehicle_moved_on");
    assert.equal((await attemptOf(org, sold)).outcome, "SOLD", "nenhum dos dois mudou");
    await admin.auctionLot.updateMany({
      where: { tenant_id: org.tenantId, event_id: otherEvent, process_id: deserted }, data: { status: "CANCELLED" },
    });
    await admin.auctionLot.updateMany({
      where: { tenant_id: org.tenantId, event_id: eventId, process_id: deserted }, data: { status: "PLANNED" },
    });

    // Uma diária já quitada após o corte não pode ser alterada: a decisão inteira permanece pendente.
    const [paid] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, quantity, unit_amount, total_amount, settled_at, ref_date)
      VALUES (${org.tenantId}::uuid, ${deserted}::uuid, 'DAILY', 1000, 1, 40.37, 40.37, now(), (${auctionOn}::date + 1))
      RETURNING id`;
    await (await mounted()).religarServidor();
    const originalPaid = await admin.processCharge.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: paid!.id } });
    const blocked = await decide(org.b, eventId, ids, "confirm", "troca dos dois resultados");
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal((blocked.body as { error: { reason: string } }).error.reason, "auction_daily_reversal_blocked");
    assert.equal((await attemptOf(org, sold)).outcome, "SOLD");
    assert.equal((await attemptOf(org, deserted)).outcome, "DESERTED");
    assert.equal((await listDifferences(org.a, eventId)).length, 2);
    assert.deepEqual(await admin.processCharge.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: paid!.id } }), originalPaid);
    await admin.$executeRaw`UPDATE process_charges SET settled_at = NULL WHERE tenant_id = ${org.tenantId}::uuid AND id = ${paid!.id}::uuid`;
    const where = { tenant_id: org.tenantId, process_id: { in: [deserted, sold] } };
    const financialState = async () => ({
      attempts: await Promise.all([attemptOf(org, sold), attemptOf(org, deserted)]),
      charges: await admin.processCharge.findMany({ where, orderBy: { id: "asc" } }),
      custody: await admin.custodyEvent.findMany({ where, orderBy: { id: "asc" } }),
    });

    const { PrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { ChargeError } = await import("../src/modules/charging/charge.types.js");
    const original = PrismaChargeRepository.prototype.accrueDailyCharge;
    let postedBeforeFailure = false;
    const fault = t.mock.method(PrismaChargeRepository.prototype, "accrueDailyCharge", async function (
      this: InstanceType<typeof PrismaChargeRepository>, input: Parameters<typeof original>[0],
    ) {
      const posted = await original.call(this, input);
      if (input.tenantId === org.tenantId && input.processId === sold && posted.created) {
        postedBeforeFailure = true;
        throw new ChargeError(409, "CHARGE_CONFLICT", "daily_not_due_under_lock", "Falha injetada depois de lançar uma diária.");
      }
      return posted;
    });
    const before = await financialState();
    try {
      const failure = await decide(org.b, eventId, ids, "confirm", "troca dos dois resultados");
      assert.equal(failure.status, 409, JSON.stringify(failure.body));
      assert.equal((failure.body as { error: { reason: string } }).error.reason, "auction_daily_charges_unpostable");
      assert.equal(postedBeforeFailure, true, "a falha ocorre depois de gravar uma diária nova");
      assert.deepEqual(await financialState(), before);
      assert.equal((await listDifferences(org.a, eventId)).length, 2);
    } finally {
      fault.mock.restore();
    }

    // A entrada do vendido foi corrigida depois do encerramento: a data da cobrança ficou presa.
    await admin.$executeRaw`UPDATE impound_processes SET billing_entry_locked_at = now(), billing_entered_at = entered_at WHERE tenant_id = ${org.tenantId}::uuid AND id = ${sold}::uuid`;
    // Após a falha, só uma das duas repetições confirma o mesmo conjunto.
    const [confirmed, concurrent] = await Promise.all([
      decide(org.b, eventId, ids, "confirm", "troca dos dois resultados"),
      decide(org.b, eventId, ids, "confirm", "troca dos dois resultados"),
    ]);
    const responses = [confirmed, concurrent].sort((a, b) => a.status - b.status);
    assert.deepEqual(responses.map((response) => response.status), [200, 409]);
    assert.equal((responses[1]!.body as { error: { reason: string } }).error.reason, "result_difference_not_pending");
    const [reversal] = await admin.$queryRaw<Array<{ net: string; adjustments: number }>>`
      SELECT coalesce(sum(total_amount), 0)::text AS net,
             count(*) FILTER (WHERE kind = 'ADJUSTMENT')::int AS adjustments
      FROM process_charges
      WHERE tenant_id = ${org.tenantId}::uuid AND (id = ${paid!.id}::uuid OR adjustment_of_charge_id = ${paid!.id}::uuid)`;
    assert.equal(reversal!.net, "0.00");
    assert.equal(reversal!.adjustments, 1);
    const undone = await attemptOf(org, sold);
    assert.deepEqual({ outcome: undone.outcome, amount: undone.sold_amount, status: undone.status, frozen: undone.frozen_at },
      { outcome: "DESERTED", amount: null, status: "LOTTED", frozen: null }, "vendido → sem lance: desfaz, solta e descongela");
    assert.deepEqual(await admin.impoundProcess.findFirst({
      where: { tenant_id: org.tenantId, id: sold }, select: { billing_entry_locked_at: true, billing_entered_at: true },
    }), { billing_entry_locked_at: null, billing_entered_at: null }, "a venda desfeita solta a data presa da cobrança");
    const resold = await attemptOf(org, deserted);
    assert.equal(resold.outcome, "SOLD");
    assert.equal(resold.sold_amount, "5000.00");
    assert.equal(resold.status, "AUCTIONED");
    assert.ok(resold.frozen_at, "sem lance → vendido: congela no dia do leilão");

    // Os dias são relançados UMA vez: nenhuma diária duplicada por dia/ordinal no veículo solto.
    const [dailies] = await admin.$queryRaw<Array<{ total: number; distintos: number }>>`
      SELECT count(*)::int AS total, count(DISTINCT (period_seq, ref_date))::int AS distintos
      FROM process_charges WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${sold}::uuid AND kind = 'DAILY'`;
    assert.equal(dailies!.total, dailies!.distintos, "diária duplicada no relançamento");
    const after = await financialState();
    const priorDailyIds = new Set(before.charges.map((line) => line.id));
    const reposted = after.charges.filter((line) => line.process_id === sold && line.kind === "DAILY" && !priorDailyIds.has(line.id));
    assert.ok(reposted.length > 0, "as diárias continuam depois do soltar");
    assert.ok(reposted.every((line) => line.total_amount.mul(100).equals(4000)), "cada diária relançada vale 4000 centavos");
    const retry = await decide(org.b, eventId, ids, "confirm", "troca dos dois resultados");
    assert.equal(retry.status, 409);
    assert.deepEqual(await financialState(), after);
    assert.deepEqual(await listDifferences(org.a, eventId), [], "nenhuma pendência sobra");
  });

  // O pedido pela tela usa a mesma tabela, o mesmo piso e a mesma segunda pessoa da planilha.
  test("correcao: sem lance para vendido confere o prazo legal e nada muda na recusa", async () => {
    const { admin } = await mounted();
    const org = await sharedOrg();
    const processId = await lottedProcess(org);
    const eventId = await eventWith(org, [processId]);
    await importFile(org.a, eventId, csv([{ process_id: processId, outcome: "DESERTED" }]));
    const deserted = await attemptOf(org, processId);
    assert.equal(deserted.outcome, "DESERTED");
    const sold = await importFile(org.a, eventId, csv([{ process_id: processId, outcome: "SOLD", sold_amount: "8000.00", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" }]));
    assert.equal(sold.data.rows[0]?.code, "RESULT_DIFFERS", JSON.stringify(sold.data));
    const [difference] = await listDifferences(org.a, eventId);
    // Aviso entregue há 10 dias: o leilão de hoje não cumpre o prazo contado dele.
    await admin.$executeRaw`
      INSERT INTO process_notification_dispatches
        (tenant_id, process_id, notification_id, sequence, channel, ar_number, sent_at, returned_at, result, returned_by, created_by)
      SELECT tenant_id, process_id, id, 1, 'POSTAL', 'AR-SINTETICO', now() - interval '15 days', now() - interval '10 days', 'DELIVERED', ${org.a.userId}::uuid, ${org.a.userId}::uuid
      FROM process_notifications WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid AND kind = 'OWNER_INITIAL'`;
    const refused = await decide(org.b, eventId, [String(difference!.id)], "confirm", "o leiloeiro corrigiu o resultado");
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal((refused.body as { error: { reason: string } }).error.reason, "auction_date_not_eligible");
    assert.deepEqual(await attemptOf(org, processId), deserted);
    assert.equal((await listDifferences(org.a, eventId)).length, 1);
  });

  test("correcao: pedido pela tela grava uma pendente so e muda a venda depois da decisao", async () => {
    const { admin } = await mounted();
    const org = await sharedOrg();
    const processId = await lottedProcess(org);
    const eventId = await eventWith(org, [processId]);
    await admin.$executeRaw`UPDATE auction_edicts SET event_id = ${eventId}::uuid WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid`;
    const sale = await importFile(org.a, eventId, csv([{ process_id: processId, outcome: "SOLD", sold_amount: "8000.00", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" }]));
    assert.equal(sale.data.status, "COMPLETE", JSON.stringify(sale.data));
    const ask = (person: Person, sold_amount: string) =>
      call(person, "POST", `/auction-events/${eventId}/result-differences`, { process_id: processId, outcome: "SOLD", sold_amount });

    const low = await ask(org.a, "4999.99"); // a reserva da rodada é 5.000,00
    assert.equal((low.body as { error: { reason: string } }).error.reason, "sale_below_min_bid", JSON.stringify(low.body));
    // Dois cliques ao mesmo tempo gravam uma linha só.
    const twice = await Promise.all([ask(org.a, "9000.00"), ask(org.a, "9000.00")]);
    assert.ok(twice.every(({ status }) => status === 200 || status === 201), JSON.stringify(twice.map(({ body }) => body)));
    const pending = await listDifferences(org.b, eventId);
    assert.equal(pending.length, 1, JSON.stringify(pending));
    assert.equal(pending[0]!.is_mine, false);
    assert.equal((await attemptOf(org, processId)).sold_amount, "8000.00", "o pedido não muda a venda");
    const confirmed = await decide(org.b, eventId, [String(pending[0]!.id)], "confirm", "valor trocado no documento");
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal((await attemptOf(org, processId)).sold_amount, "9000.00");
  });

  // Duas pessoas decidem a mesma correção ao mesmo tempo. As duas passam pela conferência inicial (a diferença ainda
  // pendente) e só então disputam a gravação: a trava do banco escolhe uma, e a outra recebe conflito sem efeito nenhum.
  for (const other of ["confirm", "reject"] as const) {
    test(`correcao: dois decisores ao mesmo tempo, um decide e o outro recebe conflito (confirm x ${other})`, async (t) => {
      const { admin } = await mounted();
      const { PrismaAuctionResultDifferenceRepository } = await import("../src/modules/auction/auction-result-difference-prisma.repository.js");
      const org = await sharedOrg();
      const processId = await lottedProcess(org);
      const eventId = await eventWith(org, [processId]);
      const line = { process_id: processId, outcome: "SOLD", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" };
      assert.equal((await importFile(org.a, eventId, csv([{ ...line, sold_amount: "80000.00" }]))).data.status, "COMPLETE");
      await importFile(org.a, eventId, csv([{ ...line, sold_amount: "8000.00" }]));
      const [pending] = await listDifferences(org.a, eventId);
      const id = String(pending!.id);
      const where = { tenant_id: org.tenantId, process_id: processId };
      const charges = () => admin.processCharge.findMany({ where, orderBy: { id: "asc" } });
      const before = await charges();

      const original = PrismaAuctionResultDifferenceRepository.prototype.decideAllTx;
      let arrived = 0;
      let open!: () => void;
      const gate = new Promise<void>((resolve) => { open = resolve; });
      // Se só um chegar, a corrida não existiu: o prazo solta o que esperava e a contagem reprova o teste.
      const timer = setTimeout(() => open(), 20_000);
      const barrier = t.mock.method(PrismaAuctionResultDifferenceRepository.prototype, "decideAllTx", async function (
        this: InstanceType<typeof PrismaAuctionResultDifferenceRepository>, ...args: Parameters<typeof original>
      ) {
        if (++arrived === 2) open();
        await gate;
        return original.apply(this, args);
      });
      const people = [
        { userId: org.b.userId, decision: "confirm", answer: decide(org.b, eventId, [id], "confirm", "o leiloeiro retificou o valor") },
        { userId: org.c.userId, decision: other, answer: decide(org.c, eventId, [id], other, "conferido no documento do leiloeiro") },
      ];
      const answers = await Promise.all(people.map(async ({ answer, ...person }) => ({ ...person, ...(await answer) })));
      clearTimeout(timer);
      barrier.mock.restore();
      assert.equal(arrived, 2, "os dois decisores chegaram juntos à gravação");

      const winner = answers.find(({ status }) => status === 200);
      const loser = answers.find(({ status }) => status === 409);
      assert.ok(winner && loser, JSON.stringify(answers.map(({ status, body }) => ({ status, body }))));
      assert.equal((loser.body as { error: { reason: string } }).error.reason, "result_difference_not_pending");

      const confirmed = winner.decision === "confirm";
      const decided = await admin.$queryRaw<unknown[]>`
        SELECT status, decided_by::text FROM auction_result_differences WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid`;
      assert.deepEqual(decided, [{ status: confirmed ? "CONFIRMED" : "REJECTED", decided_by: winner.userId }]);
      assert.equal((await attemptOf(org, processId)).sold_amount, confirmed ? "8000.00" : "80000.00");
      const corrections = await admin.custodyEvent.findMany({ where: { ...where, type: "AUCTION_RESULT_CORRECTED" }, select: { actor_id: true } });
      assert.deepEqual(corrections, confirmed ? [{ actor_id: winner.userId }] : [], "um só lançamento, de quem decidiu");
      assert.deepEqual(await charges(), before, "a cobrança não ganha linha nem muda");
    });
  }

  // T-E20 · CA-E19 — depois de uma correção confirmada, reenviar o arquivo antigo mostra a diferença; nunca "completo".
  // Fatia C: a semeadura das rodadas posteriores representa a sequência SOLD / NO_PAYMENT / SOLD.
  async function correctionFixture(proposed: Partial<Line> = { outcome: "DESERTED" }) {
    const org = await sharedOrg();
    const processId = await lottedProcess(org);
    const eventId = await eventWith(org, [processId]);
    await (await mounted()).admin.$executeRaw`UPDATE auction_edicts SET min_bid_amount = 100.00 WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid`;
    const first = await importFile(org.a, eventId, csv([{ process_id: processId, outcome: "SOLD", sold_amount: "100.00", winner_ref: "Um", sale_note_reference: "NF-1" }]));
    assert.equal(first.data.status, "COMPLETE", JSON.stringify(first.data));
    const correction = await importFile(org.a, eventId, csv([{ process_id: processId, outcome: "SOLD", sold_amount: "100.00", winner_ref: "Um", sale_note_reference: "NF-1", ...proposed }]));
    assert.equal(correction.data.status, "PARTIAL", JSON.stringify(correction.data));
    const [pending] = await listDifferences(org.a, eventId);
    assert.ok(pending);
    return { org, processId, eventId, id: String(pending.id) };
  }

  async function newerRounds(f: Awaited<ReturnType<typeof correctionFixture>>) {
    const { admin } = await mounted();
    await admin.$executeRaw`
      INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, sold_amount, auctioned_on, winner_ref, sale_note_reference, defaulted_sale_round, recorded_by)
      VALUES (${f.org.tenantId}::uuid, ${f.processId}::uuid, 2, 'NO_PAYMENT', NULL, NULL, NULL, NULL, 1, ${f.org.a.userId}::uuid),
        (${f.org.tenantId}::uuid, ${f.processId}::uuid, 3, 'SOLD', 300.00, ${today()}::date, 'Novo', 'NF-3', NULL, ${f.org.a.userId}::uuid)`;
  }

  async function correctionSnapshot(org: Org, processIds: string[]) {
    const { admin } = await mounted();
    const snapshot: Record<string, unknown> = {};
    for (const table of ["impound_processes", "auction_attempts", "auction_result_differences", "process_charges", "custody_events", "auction_edicts", "impound_daily_suspensions"]) {
      const key = table === "impound_processes" ? "id" : "process_id";
      snapshot[table] = await admin.$queryRawUnsafe(
        `SELECT to_jsonb(t) AS row FROM ${table} t WHERE tenant_id = $1::uuid AND ${key} = ANY($2::uuid[]) ORDER BY id`, org.tenantId, processIds);
    }
    return snapshot;
  }

  for (const [label, proposed] of [
    ["T-C1-db sem lance", { outcome: "DESERTED" }],
    ["T-C2-db valor", { sold_amount: "150.00" }],
    ["T-C2-db arrematante", { winner_ref: "Outro" }],
    ["T-C2-db nota", { sale_note_reference: "NF-outra" }],
  ] as const) {
    test(`${label} · CA-C1/C2 rodada superada recusa pela rota sem gravar`, async () => {
      const f = await correctionFixture(proposed);
      await newerRounds(f);
      const before = await correctionSnapshot(f.org, [f.processId]);
      const result = await decide(f.org.b, f.eventId, [f.id], "confirm", "corrigir resultado antigo");
      assert.equal(result.status, 409, JSON.stringify(result.body));
      assert.equal((result.body as { error: { reason: string } }).error.reason, "vehicle_moved_on");
      assert.deepEqual(await correctionSnapshot(f.org, [f.processId]), before);
      const charges = await (await import("../src/modules/charging/charge.service.js")).createDefaultChargeService();
      const accrued = await charges.accrueProcess(f.org.tenantId, f.processId, new Date(Date.now() + 20 * MS_PER_DAY), f.org.b.userId);
      assert.equal(accrued.errors, 0);
      assert.deepEqual(await correctionSnapshot(f.org, [f.processId]), before);
    });
  }

  test("T-C3-db · CA-C3 rejeitar pendência antiga libera o pagamento da venda vigente", async () => {
    const f = await correctionFixture();
    await newerRounds(f);
    const blocked = await call(f.org.b, "POST", `/impound-processes/${f.processId}/auction/close`, { round_number: 3, payment_confirmed: true });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal((blocked.body as { error: { reason: string } }).error.reason, "result_difference_pending");
    const rejected = await decide(f.org.b, f.eventId, [f.id], "reject", "rodada superada");
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    const closed = await call(f.org.b, "POST", `/impound-processes/${f.processId}/auction/close`, { round_number: 3, payment_confirmed: true });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal((await attemptOf(f.org, f.processId, 3)).status, "AUCTION_CLOSED");
  });

  test("T-C5-db · CA-C5 reenvio sem rodada após revenda não desfaz a venda", async () => {
    const f = await correctionFixture();
    await newerRounds(f);
    const before = await correctionSnapshot(f.org, [f.processId]);
    const returned = await call(f.org.b, "POST", `/impound-processes/${f.processId}/auction/default`, {});
    assert.equal(returned.status, 409, JSON.stringify(returned.body));
    assert.equal((returned.body as { error: { reason: string } }).error.reason, "auction_reading_stale");
    assert.deepEqual(await correctionSnapshot(f.org, [f.processId]), before);
  });

  test("T-C6-db · CA-C6 conjunto com diferença superada não grava nem a correção válida", async () => {
    const org = await sharedOrg();
    const ids = [await lottedProcess(org), await lottedProcess(org)].sort();
    const eventId = await eventWith(org, ids);
    await (await mounted()).admin.$executeRaw`UPDATE auction_edicts SET min_bid_amount = 100.00 WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ANY(${ids}::uuid[])`;
    assert.equal((await importFile(org.a, eventId, csv(ids.map(process_id => ({ process_id, outcome: "SOLD", sold_amount: "100.00", winner_ref: "Um", sale_note_reference: "NF-1" }))))).data.status, "COMPLETE");
    await importFile(org.a, eventId, csv(ids.map(process_id => ({ process_id, outcome: "DESERTED" }))));
    const pending = await listDifferences(org.a, eventId);
    assert.equal(pending.length, 2);
    await newerRounds({ org, eventId, processId: ids[1]!, id: "unused" });
    const before = await correctionSnapshot(org, ids);
    const result = await decide(org.b, eventId, pending.map(row => String(row.id)), "confirm", "corrigir conjunto");
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.equal((result.body as { error: { reason: string } }).error.reason, "vehicle_moved_on");
    assert.deepEqual(await correctionSnapshot(org, ids), before);
  });

  test("T-C7-db · CA-C7 arquivo de rodada superada não cria pendência nem bloqueia pagamento", async () => {
    const f = await correctionFixture();
    assert.equal((await decide(f.org.b, f.eventId, [f.id], "reject", "descartar proposta")).status, 200);
    await newerRounds(f);
    const before = await correctionSnapshot(f.org, [f.processId]);
    const replay = await importFile(f.org.a, f.eventId, csv([{ process_id: f.processId, outcome: "SOLD", sold_amount: "150.00" }]));
    assert.equal(replay.data.status, "PARTIAL");
    assert.deepEqual(await listDifferences(f.org.a, f.eventId), []);
    assert.deepEqual(await correctionSnapshot(f.org, [f.processId]), before);
    const close = await call(f.org.b, "POST", `/impound-processes/${f.processId}/auction/close`, { round_number: 3, payment_confirmed: true });
    assert.equal(close.status, 200, JSON.stringify(close.body));
  });

  test("N3-c-db · só não pagou depois, sem revenda, recusa correção e reenvio não cria pendência", async () => {
    const f = await correctionFixture({ sold_amount: "150.00" });
    const { admin } = await mounted();
    // Guarda um recibo aceito antes da falta de pagamento. Reenviar esse MESMO arquivo
    // exercita a revalidação do recibo e noteResultDifference, mesmo com o lote já encerrado.
    const acceptedContent = csv([{ process_id: f.processId, outcome: "SOLD", sold_amount: "100.00", winner_ref: "Um", sale_note_reference: "NF-1" }]);
    assert.equal((await importFile(f.org.a, f.eventId, acceptedContent)).data.status, "COMPLETE");
    const process = await admin.impoundProcess.findUniqueOrThrow({ where: { id: f.processId } });
    const returned = await call(f.org.c, "POST", `/impound-processes/${f.processId}/auction/default`, { round_number: 2, custody_seq: process.custody_seq_head });
    assert.equal(returned.status, 201, JSON.stringify(returned.body));
    const before = await correctionSnapshot(f.org, [f.processId]);
    const result = await decide(f.org.b, f.eventId, [f.id], "confirm", "corrigir valor antigo");
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.equal((result.body as { error: { reason: string } }).error.reason, "vehicle_moved_on");
    assert.deepEqual(await correctionSnapshot(f.org, [f.processId]), before);
    assert.equal((await decide(f.org.b, f.eventId, [f.id], "reject", "rodada superada")).status, 200);
    const rejected = await correctionSnapshot(f.org, [f.processId]);
    const newContent = csv([{ process_id: f.processId, outcome: "SOLD", sold_amount: "175.00" }]);
    for (const content of [acceptedContent, newContent]) {
      for (let replay = 0; replay < 2; replay++) {
        const imported = await importFile(f.org.a, f.eventId, content);
        assert.equal(imported.data.status, "PARTIAL");
        assert.equal(imported.data.rows[0]!.code, "RESULT_DIFFERS");
        assert.match(imported.data.rows[0]!.reason!, /Há resultado mais novo para este veículo\./);
        assert.deepEqual(await listDifferences(f.org.a, f.eventId), []);
        assert.deepEqual(await correctionSnapshot(f.org, [f.processId]), rejected);
      }
    }
  });

  async function raceCorrection(first?: "correction" | "default") {
    const f = await correctionFixture({ sold_amount: "150.00" });
    const { admin } = await mounted();
    const process = await admin.impoundProcess.findUniqueOrThrow({ where: { id: f.processId } });
    const before = await correctionSnapshot(f.org, [f.processId]);
    const runCorrection = () => decide(f.org.b, f.eventId, [f.id], "confirm", "corrigir valor");
    const runDefault = () => call(f.org.c, "POST", `/impound-processes/${f.processId}/auction/default`, { round_number: 2, custody_seq: process.custody_seq_head });
    let results: Awaited<ReturnType<typeof runCorrection>>[];
    if (!first) {
      results = await Promise.all([runCorrection(), runDefault()]);
    } else {
      // Uma conexão independente segura a linha. A fila real de locks comprova que a primeira
      // operação já está esperando antes de iniciar a segunda; só então a barreira é liberada.
      let release!: () => void;
      let locked!: (pid: number) => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const ready = new Promise<number>(resolve => { locked = resolve; });
      const barrier = admin.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM impound_processes WHERE id = ${f.processId}::uuid FOR UPDATE`;
        const [row] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        locked(row!.pid);
        await held;
      }, { timeout: 30_000 });
      const blocker = await Promise.race([ready, barrier.then(() => { throw new Error("barreira terminou sem trava"); })]);
      async function waitForBlocked(count: number) {
        const deadline = Date.now() + 10_000;
        do {
          const rows = await admin.$queryRaw<Array<{ pid: number }>>`
            WITH RECURSIVE waiters(pid) AS (
              SELECT pid FROM pg_stat_activity WHERE ${blocker} = ANY(pg_blocking_pids(pid))
              UNION
              SELECT a.pid FROM pg_stat_activity a JOIN waiters w ON w.pid = ANY(pg_blocking_pids(a.pid))
            ) SELECT DISTINCT pid FROM waiters`;
          if (rows.length >= count) return;
        } while (Date.now() < deadline);
        assert.fail(`barreira: esperava ${count} operações bloqueadas no processo`);
      }
      const operations: Array<ReturnType<typeof runCorrection>> = [];
      try {
        operations.push(first === "correction" ? runCorrection() : runDefault());
        await waitForBlocked(1);
        operations.push(first === "correction" ? runDefault() : runCorrection());
        await waitForBlocked(2);
      } finally {
        release();
        await barrier;
        await Promise.allSettled(operations);
      }
      const ordered = await Promise.all(operations);
      results = first === "correction" ? ordered : ordered.reverse();
    }
    const confirmed = results[0]!.status === 200;
    assert.equal(results.filter(result => result.status < 300).length, 1, JSON.stringify(results));
    if (first) assert.equal(confirmed, first === "correction", "a ordem forçada precisa vencer");
    assert.deepEqual(results.map(result => result.status), confirmed ? [200, 409] : [409, 201], JSON.stringify(results));
    const loser = results[confirmed ? 1 : 0]!;
    assert.equal((loser.body as { error: { reason: string } }).error.reason, confirmed ? "auction_reading_stale" : "vehicle_moved_on");
    const [difference] = await admin.$queryRaw<Array<{ status: string }>>`SELECT status FROM auction_result_differences WHERE id = ${f.id}::uuid`;
    const state = await (await service()).get(actor(f.org), f.processId);
    if (confirmed) {
      assert.equal(difference!.status, "CONFIRMED");
      assert.equal((await attemptOf(f.org, f.processId)).sold_amount, "150.00");
      assert.equal(state.attempts.length, 1);
      assert.equal(state.status, "AUCTIONED");
    } else {
      assert.equal(difference!.status, "PENDING");
      assert.equal((await attemptOf(f.org, f.processId)).sold_amount, "100.00");
      assert.equal(state.attempts.length, 2);
      assert.equal(state.status, "ACTIVE_CUSTODY");
      const newer = state.attempts.find(attempt => attempt.roundNumber === 2)!;
      assert.equal(newer.outcome, "NO_PAYMENT");
      assert.equal(newer.defaultedSaleRound, 1);
    }
    const after = await correctionSnapshot(f.org, [f.processId]);
    assert.deepEqual(after.process_charges, before.process_charges, "a corrida de valor não altera diárias");
    const current = await admin.impoundProcess.findUniqueOrThrow({ where: { id: f.processId } });
    assert.equal(current.custody_seq_head, process.custody_seq_head + 1, "só o vencedor grava evento");
    assert.deepEqual(current.frozen_at, confirmed ? process.frozen_at : null);
    const events = await admin.custodyEvent.findMany({ where: { tenant_id: f.org.tenantId, process_id: f.processId, seq: { gt: process.custody_seq_head } } });
    assert.equal(events.length, 1);
    assert.equal(events[0]!.type, confirmed ? "AUCTION_RESULT_CORRECTED" : "STATUS_CHANGE");
    assert.equal(events[0]!.actor_id, confirmed ? f.org.b.userId : f.org.c.userId);
    const payload = events[0]!.payload as Record<string, unknown>;
    assert.equal(payload.reason, confirmed ? "corrigir valor" : "default_reintegrated");
    if (confirmed) {
      assert.deepEqual(after.auction_edicts, before.auction_edicts);
      assert.deepEqual(after.impound_daily_suspensions, before.impound_daily_suspensions);
    } else {
      const open = await admin.$queryRaw<unknown[]>`SELECT id FROM impound_daily_suspensions WHERE process_id = ${f.processId}::uuid AND ended_at IS NULL`;
      assert.deepEqual(open, []);
    }
  }

  for (const first of ["correction", "default"] as const) {
    test(`T-C8-db · CA-C8 barreira força ${first} primeiro`, () => raceCorrection(first));
  }
  for (let iteration = 1; iteration <= 10; iteration++) {
    test(`T-C8-db · CA-C8 corrida livre ${iteration}/10 tem um vencedor e retrato consistente`, () => raceCorrection());
  }

  test("correcao: arquivo antigo reenviado mostra a diferenca", async () => {
    const org = await sharedOrg();
    const processId = await lottedProcess(org);
    const eventId = await eventWith(org, [processId]);

    const fileA = csv([{ process_id: processId, outcome: "SOLD", sold_amount: "80000.00", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" }]);
    const first = await importFile(org.a, eventId, fileA);
    assert.equal(first.data.status, "COMPLETE");
    const fileB = csv([{ process_id: processId, outcome: "SOLD", sold_amount: "8000.00", winner_ref: "Arrematante Um", sale_note_reference: "NF-1" }]);
    const differs = await importFile(org.a, eventId, fileB);
    assert.equal(differs.data.status, "PARTIAL");
    const [pending] = await listDifferences(org.a, eventId);
    assert.ok(pending, "a diferença pendente existe");
    const confirmed = await decide(org.b, eventId, [String(pending!.id)], "confirm", "valor retificado pelo leiloeiro");
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal((await attemptOf(org, processId)).sold_amount, "8000.00");

    // O arquivo antigo (mesmo sha) não responde mais "completo": mostra a diferença e cria a pendência de volta.
    const replay = await importFile(org.a, eventId, fileA);
    assert.notEqual(replay.data.status, "COMPLETE", JSON.stringify(replay.data));
    assert.equal(replay.data.status, "PARTIAL");
    assert.equal(replay.data.rows[0]?.code, "RESULT_DIFFERS");
    const again = await listDifferences(org.a, eventId);
    assert.equal(again.length, 1, JSON.stringify(again));
    assert.deepEqual(again[0]!.saved, { outcome: "SOLD", sold_amount: "8000.00" });
    assert.deepEqual(again[0]!.proposed, { outcome: "SOLD", sold_amount: "80000.00" });
    // Nada mudou em silêncio: a venda continua com o valor corrigido.
    assert.equal((await attemptOf(org, processId)).sold_amount, "8000.00");
  });
}
