import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, beforeEach } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// B-FECHA-BALCAO-QUITACAO-TELA, fatia A — a rota da prévia e o ato que a segue, pelo app de verdade: login real, perfil e
// negação individual lidos do PostgreSQL, papel de banco NOSUPERUSER NOBYPASSRLS, duas organizações e dois pátios. Nada
// depende do seed. Remoção R$ 200,00 e diárias de R$ 50,00: cada valor esperado foi somado à mão.
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-FECHA-BALCAO-QUITACAO rota db exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  const HOUR = 3_600_000;
  // D-DONO-0101-OPERADOR-TRABALHA-COM-O-CAIXA, FINANCEIRO-RESPONSAVEL-PELO-CAIXA e UM-CAIXA-POR-PATIO.
  const ALLOWED = ["finance", "legacy_finance", "legacy_release_operator", "legacy_unit_manager", "legacy_yard_supervisor", "manager", "operator", "tenant_admin"] as const;
  const DENIED = ["legacy_yard_operator", "technician", "field_technician", "legacy_unit_authority_manager", "auditor"] as const;

  type Person = { readonly userId: string; readonly headers: Record<string, string> };
  type Organization = Awaited<ReturnType<typeof seedOrganization>>;
  type Reply = { status: number; body: any };

  let harness: SessaoRealHarness | undefined;
  let worldPromise: Promise<{ h: SessaoRealHarness; a: Organization; b: Organization }> | undefined;
  const world = () => (worldPromise ??= build());

  async function build() {
    const h = (harness = await montarSessaoReal(connectionString!));
    const [posture] = await h.admin.$queryRawUnsafe<Array<Record<string, boolean>>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", h.role.roleName);
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    return { h, a: await seedOrganization(h, "balcao-a"), b: await seedOrganization(h, "balcao-b") };
  }

  // A matriz de 01/01 tem mais perfis. Cada caso usa servidor novo com o mesmo banco e sessões,
  // mantendo o limite real de login sem acumular as entradas de outros casos da suíte.
  beforeEach(async () => {
    if (harness) await harness.religarServidor();
  });

  after(async () => {
    await worldPromise?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  async function seedOrganization(h: SessaoRealHarness, tag: string) {
    const { tenantId } = await novaOrganizacao(h, tag);
    await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid", [...TODOS_OS_MODULOS], tenantId);
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const branchId = await insertFilialSql(h.admin, tenantId, { name: "Filial" });
    const account = await h.admin.financialAccount.create({
      data: { tenant_id: tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true },
    });
    const yard = async (name: string, accountId: string | null) =>
      (await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", financial_account_id: accountId } })).id;
    const catalog = await h.admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await h.admin.jurisdictionProfile.create({
      data: {
        tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60,
        auction_edict_business_days: 15, daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [], daily_service_catalog_id: catalog.id,
      },
    });
    return {
      tenantId, branchId, profileId: profile.id, accountId: account.id,
      yardX: await yard("Pátio X", account.id), yardY: await yard("Pátio Y", account.id), yardWithoutAccount: await yard("Pátio sem conta", null),
    };
  }

  // Liberação iniciada há 5 minutos, valor congelado; entrada 49 horas antes do congelamento: 2 voltas completas de 24 horas.
  // O livro tem a remoção e `dailies` diárias; a partir da terceira, são diárias além do devido.
  async function seedProcess(
    org: Organization,
    { yardId = org.yardX, dailies = 2, removal = true, status = "RELEASE_IN_PROGRESS", frozenHoursAgo = 1 / 12 }: { yardId?: string; dailies?: number; removal?: boolean; status?: string; frozenHoursAgo?: number } = {},
  ) {
    const { h } = await world();
    const { deriveBusinessDate } = await import("../src/config/business-time.js");
    const frozenAt = new Date(Date.now() - frozenHoursAgo * HOUR);
    const enteredAt = new Date(frozenAt.getTime() - 49 * HOUR);
    const process = await h.admin.impoundProcess.create({
      data: {
        owner_name: "Pessoa proprietária",
        vehicle_model: "Modelo sintético",
        vehicle_color: "Prata",
        tenant_id: org.tenantId, profile_id: org.profileId, yard_id: yardId, origin_authority: "Autoridade sintética",
        vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`, status, entered_at: enteredAt, frozen_at: frozenAt,
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
        custody_seq_head: 1, custody_hash_head: "a".repeat(64),
      },
    });
    await h.admin.custodyEvent.create({
      data: { tenant_id: org.tenantId, process_id: process.id, seq: 1, type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL" }, occurred_at: enteredAt, prev_hash: "b".repeat(64), hash: "a".repeat(64) },
    });
    const line = (data: Record<string, unknown>) => h.admin.processCharge.create({ data: { tenant_id: org.tenantId, process_id: process.id, quantity: 1, currency: "BRL", ...data } as never });
    const removalLine = removal ? await line({ kind: "REMOVAL", unit_amount: 200, total_amount: 200 }) : undefined;
    for (let position = 0; position < dailies; position += 1) {
      const day = deriveBusinessDate(new Date(enteredAt.getTime() + position * 24 * HOUR));
      await line({ kind: "DAILY", period_seq: position + 1, ref_date: new Date(`${day}T00:00:00.000Z`), unit_amount: 50, total_amount: 50 });
    }
    return { id: process.id, removalId: removalLine?.id, frozenDay: deriveBusinessDate(frozenAt), dayBeforeFreeze: deriveBusinessDate(new Date(frozenAt.getTime() - 24 * HOUR)) };
  }

  // Uma pessoa por perfil e alcance, com um login só: o app limita as entradas por origem (30 a cada 5 minutos), e o segundo
  // fator gasta mais de uma. `fresh` cria outra, para quem vai ter permissão negada.
  const people = new Map<string, Promise<Person>>();
  const person = (org: Organization, roleKey: string, yardId?: string): Promise<Person> => {
    const key = `${org.tenantId}|${roleKey}|${yardId ?? "organização"}`;
    const known = people.get(key) ?? fresh(org, roleKey, yardId);
    people.set(key, known);
    return known;
  };

  async function fresh(org: Organization, roleKey: string, yardId?: string): Promise<Person> {
    const { h } = await world();
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const existing = await h.admin.role.findFirst({ where: { tenant_id: org.tenantId, key: roleKey } });
    const role = existing ?? (await h.admin.role.create({ data: { tenant_id: org.tenantId, key: roleKey, name: `Papel ${roleKey}`, scope: "tenant" } }));
    if (!existing) {
      for (const key of (ROLE_PERMISSIONS as Record<string, readonly string[]>)[roleKey]!) {
        const permission = await ensurePermission(h.admin, key);
        await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
    }
    const created = await novoUsuario(h, org.tenantId, roleKey.replaceAll("_", "-"), roleKey);
    await h.admin.userAccessScope.create({
      data: {
        tenant_id: org.tenantId, user_id: created.userId, created_by: created.userId, updated_by: created.userId,
        ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }),
      },
    });
    const session = await entrar(h, { tenantId: org.tenantId, email: created.email, password: created.password });
    return { userId: created.userId, headers: portador(session.accessToken) };
  }

  const request = async (who: Person | undefined, method: string, path: string, body?: Record<string, unknown>): Promise<Reply> => {
    const { h } = await world();
    const reply = await requestJson(h.baseUrl, `/api/v1/impound-processes/${path}`, {
      method, headers: who?.headers ?? {}, ...(body === undefined ? {} : { body }),
    });
    return { status: reply.status, body: reply.body };
  };
  const preview = (who: Person | undefined, processId: string) => request(who, "GET", `${processId}/charges/settlement-preview`);
  const settle = (who: Person, processId: string, body: Record<string, unknown>) =>
    request(who, "POST", `${processId}/charges/settle`, { client_action_id: randomUUID(), ...body });
  const today = async () => (await import("../src/config/business-time.js")).deriveBusinessDate(new Date());
  const refusal = (reply: Reply) => [reply.status, reply.body?.error?.reason];

  // Retrato de toda tabela da organização que tem `tenant_id`, com contagem e conteúdo.
  async function picture(tenantId: string): Promise<Record<string, string>> {
    const { h } = await world();
    const tables = await h.admin.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
          AND c.table_name NOT IN ('auth_sessions') AND c.table_name NOT LIKE 'cloud_usage%' ORDER BY 1`);
    const out: Record<string, string> = {};
    for (const { name } of tables) {
      const [row] = await h.admin.$queryRawUnsafe<Array<{ mark: string }>>(
        `SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '-') AS mark FROM "${name}" t WHERE tenant_id = $1::uuid`, tenantId);
      out[name] = row!.mark;
    }
    return out;
  }

  test("previa rota: quem quita ve o valor, os outros recebem 403 sem valor", async () => {
    const { a } = await world();
    const process = await seedProcess(a, { dailies: 3 });
    const expected = {
      kind: "payment", amount: "300.00", currency: "BRL", chargeCount: 3, reversedDailyCount: 1,
      account: { id: a.accountId, name: "Conta do pátio" }, accountProblem: null, earliestPaidOn: process.frozenDay, cashSessionOpen: false, dailyPending: null,
    };
    for (const role of ALLOWED) {
      const day = await today();
      const reply = await preview(await person(a, role, a.yardX), process.id);
      assert.equal(reply.status, 200, `${role}: ${JSON.stringify(reply.body)}`);
      assert.ok([day, await today()].includes(reply.body.data.today), role);
      assert.deepEqual(reply.body, { data: { ...expected, today: reply.body.data.today } }, role);
    }
    for (const role of DENIED) {
      const who = await person(a, role, a.yardX);
      const reply = await preview(who, process.id);
      assert.deepEqual(refusal(reply), [403, "permission_required"], `${role}: ${JSON.stringify(reply.body)}`);
      assert.doesNotMatch(JSON.stringify(reply.body), /300|Conta do pátio/, `${role}: a recusa não traz valor nem conta`);
      assert.deepEqual(refusal(await settle(who, process.id, { amount: "300.00" })), [403, "permission_required"], `${role}: o ato recusa igual`);
    }
    assert.deepEqual(refusal(await preview(undefined, process.id)), [403, "tenant_required"], "sem sessão");
  });

  test("quem atende quita: lista exata de 01/01, só com o perfil real, no próprio pátio", async () => {
    const { h, a } = await world();
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    for (const role of ALLOWED) {
      const keys = (ROLE_PERMISSIONS as Record<string, readonly string[]>)[role]!;
      assert.equal(keys.includes("financial_entries:create"), ["finance", "legacy_finance", "tenant_admin"].includes(role), `${role}: quitação não exige conceder escrita financeira ao operador`);
      const who = await person(a, role, a.yardX);
      assert.equal(await h.admin.userPermissionGrant.count({ where: { tenant_id: a.tenantId, user_id: who.userId, effect: "allow" } }), 0, `${role}: nenhuma concessão individual`);
      const mine = await seedProcess(a);
      const body = { amount: "300.00", account_id: a.accountId, payment_method: "pix", occurred_at: await today() };
      const paid = await settle(who, mine.id, body);
      assert.equal(paid.status, 200, `${role}: ${JSON.stringify(paid.body)}`);
      const entry = await h.admin.financialEntry.findUniqueOrThrow({ where: { id: paid.body.data.settlement.entryId } });
      assert.deepEqual([entry.amount.toFixed(2), entry.yard_id, entry.created_by], ["300.00", a.yardX, who.userId], role);
      assert.equal((await preview(who, mine.id)).body.data.kind, "nothing_due", role);

      const neighbour = await seedProcess(a, { yardId: a.yardY });
      assert.deepEqual(refusal(await settle(who, neighbour.id, body)), [404, "process_not_found"], `${role}: outro pátio`);
      assert.equal(await h.admin.impoundManualSettlement.count({ where: { process_id: neighbour.id } }), 0, role);
    }
    // A decisão de 01/01 autoriza os financeiros; pátio, técnico e autoridade continuam recusados.
    assert.deepEqual(Object.entries(ROLE_PERMISSIONS).filter(([role, keys]) => role !== "super_admin" && role !== "platform_admin" && (keys as readonly string[]).includes("charging:settle")).map(([role]) => role).sort(), [...ALLOWED]);
    const refused = await seedProcess(a);
    for (const role of DENIED) {
      assert.equal((ROLE_PERMISSIONS as Record<string, readonly string[]>)[role]!.includes("charging:settle"), false, role);
      const reply = await settle(await person(a, role, a.yardX), refused.id, { amount: "300.00", account_id: a.accountId, payment_method: "pix" });
      assert.deepEqual(refusal(reply), [403, "permission_required"], role);
    }
    assert.equal(await h.admin.impoundManualSettlement.count({ where: { process_id: refused.id } }), 0);
  });

  test("previa rota: cada uma das duas chaves e exigida sozinha", async () => {
    const { h, a } = await world();
    const process = await seedProcess(a);
    const who = await fresh(a, "legacy_release_operator", a.yardX);
    for (const key of ["charging:settle", "screen:impound_settlement"]) {
      assert.equal((await preview(who, process.id)).status, 200, `com as duas chaves, antes de negar ${key}`);
      const permission = await ensurePermission(h.admin, key);
      const denial = await h.admin.userPermissionGrant.create({
        data: {
          tenant_id: a.tenantId, user_id: who.userId, permission_id: permission.id, effect: "deny", reason: "Negação sintética de teste",
          expires_at: new Date(Date.now() + 24 * HOUR), created_by: who.userId, updated_by: who.userId,
        },
      });
      const reply = await preview(who, process.id);
      assert.deepEqual(refusal(reply), [403, "permission_required"], key);
      assert.ok(String(reply.body.error.message).includes(key), `a recusa é da chave ${key}`);
      await h.admin.userPermissionGrant.update({ where: { id: denial.id }, data: { revoked_at: new Date() } });
    }
  });

  test("previa rota: outro patio, outra organizacao e inexistente recebem o mesmo 404", async () => {
    const { a, b } = await world();
    const own = await seedProcess(a);
    const neighbour = await seedProcess(a, { yardId: a.yardY });
    const foreign = await seedProcess(b);
    const yardUser = await person(a, "legacy_release_operator", a.yardX);
    const manager = await person(a, "manager");
    assert.equal((await preview(yardUser, own.id)).body.data?.amount, "300.00", "o próprio pátio passa");
    assert.equal((await preview(manager, neighbour.id)).body.data?.amount, "300.00", "a organização inteira alcança o pátio Y");
    const unknown = await preview(yardUser, randomUUID());
    assert.deepEqual(refusal(unknown), [404, "process_not_found"]);
    assert.deepEqual(await preview(yardUser, neighbour.id), unknown, "pátio alheio");
    assert.deepEqual(await preview(yardUser, foreign.id), unknown, "outra organização");
    assert.deepEqual(await preview(manager, foreign.id), unknown, "outra organização, para quem vê todos os pátios");
    assert.deepEqual(refusal(await preview(manager, "nao-e-codigo")), [400, "invalid_uuid"]);
  });

  test("previa rota: nao grava nada, nem na trilha, e solta a trava", async () => {
    const { h, a } = await world();
    const process = await seedProcess(a, { dailies: 3 });
    const who = await person(a, "manager");
    const before = await picture(a.tenantId);
    assert.ok(Object.keys(before).length > 50, "o retrato cobre as tabelas da organização");
    assert.equal((await preview(who, process.id)).status, 200);
    assert.deepEqual(await picture(a.tenantId), before);
    await h.admin.$queryRawUnsafe("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE NOWAIT", process.id);
  });

  test("T-BALCAO-MEIO-DB: o CHECK admite o novo meio apenas no balcao", async () => {
    const { h } = await world();
    await h.admin.$transaction(async tx => {
      await tx.$executeRaw`
        CREATE TEMP TABLE expected_counter_method (
          payment_method text NOT NULL,
          origin text NOT NULL,
          CONSTRAINT expected_method CHECK (
            payment_method IN ('cash', 'pix', 'boleto', 'card', 'transfer')
            OR (payment_method = 'counter_received' AND origin = 'counter')
          )
        ) ON COMMIT DROP
      `;
      const rules = await tx.$queryRaw<Array<{ conname: string; convalidated: boolean; definition: string }>>`
        SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint
        WHERE (conrelid = 'impound_manual_settlements'::regclass AND conname = 'impound_manual_settlements_method_chk')
           OR (conrelid = 'pg_temp.expected_counter_method'::regclass AND conname = 'expected_method')
        ORDER BY conname
      `;
      assert.deepEqual(rules.map(rule => [rule.conname, rule.convalidated]), [
        ["expected_method", true],
        ["impound_manual_settlements_method_chk", true],
      ]);
      assert.equal(rules[1]!.definition, rules[0]!.definition);
    });
  });

  test("previa rota: o valor mostrado e aceito pelo ato, no total, com parte paga e no acerto de valor zero", async () => {
    const { h, a } = await world();
    const who = await person(a, "legacy_release_operator", a.yardX);
    const pay = async (processId: string, extra: Record<string, unknown> = {}) => {
      const { data } = (await preview(who, processId)).body;
      return settle(who, processId, { amount: data.amount, account_id: data.account.id, payment_method: "pix", occurred_at: data.today, ...extra });
    };

    // Total, com uma diária além do devido: a guia soma 350, o ato cobra 300 e estorna a que sobra.
    const total = await seedProcess(a, { dailies: 3 });
    assert.deepEqual(refusal(await pay(total.id, { amount: "350.00" })), [409, "amount_mismatch"], "o saldo da guia é recusado");
    const { createVehicleMarginReportRepository } = await import("../src/modules/impound-payments/vehicle-margin-report.prisma.js");
    const report = createVehicleMarginReportRepository(h.role.client);
    const before = await report.read(a.tenantId, { yardId: a.yardX });
    const paid = await pay(total.id, { payment_method: "counter_received" });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.deepEqual([paid.body.data.settlement.amount, paid.body.data.estornoCount, paid.body.data.replayed], ["300.00", 1, false]);
    assert.equal(paid.body.data.settlement.paymentMethod, "counter_received");
    const manual = await h.admin.impoundManualSettlement.findUniqueOrThrow({
      where: { id: paid.body.data.settlement.id },
    });
    assert.deepEqual([manual.origin, manual.payment_method, manual.amount.toFixed(2)], [
      "counter", "counter_received", "300.00",
    ]);
    const after = await report.read(a.tenantId, { yardId: a.yardX });
    assert.equal(after.totalCount - before.totalCount, 1);
    assert.equal(after.totalReceivedCents - before.totalReceivedCents, 30_000);
    assert.ok(after.rows.every(row => row.charged === false));
    const [entry] = await h.admin.$queryRawUnsafe<Array<Record<string, string>>>(
      `SELECT amount::numeric(12,2)::text AS amount, account_id::text AS account, created_by::text AS who, payment_method AS method FROM financial_entries WHERE id = $1::uuid`, paid.body.data.settlement.entryId);
    assert.deepEqual(entry, { amount: "300.00", account: a.accountId, who: who.userId, method: "counter_received" });
    const done = (await preview(who, total.id)).body.data;
    assert.deepEqual([done.kind, done.amount, done.chargeCount, done.reversedDailyCount], ["nothing_due", "0.00", 0, 0]);

    // Parte já paga: a prévia traz só o que falta.
    const part = await seedProcess(a);
    assert.equal((await pay(part.id, { amount: "200.00", charge_ids: [part.removalId] })).status, 200);
    const rest = (await preview(who, part.id)).body.data;
    assert.deepEqual([rest.kind, rest.amount, rest.chargeCount], ["payment", "100.00", 2]);
    assert.equal((await pay(part.id)).body.data.settlement.amount, "100.00");

    // Valor zero com diária a acertar: as duas devidas já foram pagas e sobra uma além do devido.
    const zero = await seedProcess(a, { removal: false });
    assert.equal((await pay(zero.id)).body.data.settlement.amount, "100.00");
    await h.admin.processCharge.create({
      data: { tenant_id: a.tenantId, process_id: zero.id, kind: "DAILY", period_seq: 3, ref_date: new Date(`${zero.frozenDay}T00:00:00.000Z`), quantity: 1, unit_amount: 50, total_amount: 50, currency: "BRL" },
    });
    const pending = (await preview(who, zero.id)).body.data;
    assert.deepEqual([pending.kind, pending.amount, pending.chargeCount, pending.reversedDailyCount], ["reconciliation", "0.00", 0, 1]);
    const adjusted = await settle(who, zero.id, { amount: pending.amount });
    assert.deepEqual([adjusted.status, adjusted.body.data?.settlement, adjusted.body.data?.estornoCount], [200, null, 1], JSON.stringify(adjusted.body));
    assert.equal((await preview(who, zero.id)).body.data.kind, "nothing_due");
  });

  test("previa rota: a data vai do dia do congelamento ate hoje; fora disso o ato recusa e nada grava", async () => {
    const { a } = await world();
    const who = await person(a, "manager");
    const process = await seedProcess(a);
    const { data } = (await preview(who, process.id)).body;
    const body = { amount: data.amount, account_id: data.account.id, payment_method: "pix" };
    const tomorrow = new Date(new Date(`${data.today}T12:00:00.000Z`).getTime() + 24 * HOUR).toISOString().slice(0, 10);
    const charges = async () => (await picture(a.tenantId)).process_charges;
    const before = await charges();
    assert.deepEqual(refusal(await settle(who, process.id, { ...body, occurred_at: tomorrow })), [422, "settlement_date_in_future"]);
    assert.deepEqual(refusal(await settle(who, process.id, { ...body, occurred_at: process.dayBeforeFreeze })), [422, "settlement_date_before_freeze"]);
    assert.equal(await charges(), before);
    assert.equal((await settle(who, process.id, { ...body, occurred_at: data.earliestPaidOn })).status, 200, "a primeira data oferecida é aceita");
  });

  test("previa rota: leilao e conferencia recusam com 409 e sem valor; patio sem conta mostra o valor e o motivo", async () => {
    const { h, a } = await world();
    const who = await person(a, "manager");
    const lotted = await preview(who, (await seedProcess(a, { status: "LOTTED" })).id);
    assert.deepEqual(refusal(lotted), [409, "settle_after_auction_list"]);

    const legacy = await seedProcess(a);
    const batch = await h.admin.legacyImportBatch.create({
      data: { tenant_id: a.tenantId, source_snapshot: "previa", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive" },
    });
    const key = randomUUID();
    await h.admin.legacyRecordMap.create({
      data: {
        tenant_id: a.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
        target_model: "ImpoundProcess", target_id: legacy.id, relation_type: "1:1", import_batch_id: batch.id,
      },
    });
    const held = await preview(who, legacy.id);
    assert.deepEqual(refusal(held), [409, "legacy_billed_period_unconfirmed"]);
    for (const reply of [lotted, held]) assert.doesNotMatch(JSON.stringify(reply.body), /300/);

    const orphan = await seedProcess(a, { yardId: a.yardWithoutAccount });
    const { data } = (await preview(who, orphan.id)).body;
    assert.deepEqual([data.amount, data.account, data.accountProblem, data.cashSessionOpen], ["300.00", null, "yard_account_missing", null]);
    assert.deepEqual(
      refusal(await settle(who, orphan.id, { amount: "300.00", account_id: a.accountId, payment_method: "pix" })),
      [400, "invalid_account_reference"],
    );
  });

  // ── C1c: o dinheiro e o caixa do pátio ──────────────────────────────────────────────────────────────────────────────

  const cash = async (who: Person, method: string, path: string, body?: Record<string, unknown>): Promise<Reply> => {
    const { h } = await world();
    const reply = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions${path}`, { method, headers: who.headers, ...(body === undefined ? {} : { body }) });
    return { status: reply.status, body: reply.body };
  };
  async function openCash(who: Person, yardId: string, amount = "50.00"): Promise<string> {
    const reply = await cash(who, "POST", "/open", { yard_id: yardId, opening_amount: amount });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.data.id;
  }
  async function closeCash(who: Person, id: string, counted: string): Promise<void> {
    const reply = await cash(who, "POST", `/${id}/close`, { counted_amount: counted });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  }

  test("dinheiro rota: a previa diz se ha caixa aberto deste patio nesta conta", async () => {
    const { h, a, b } = await world();
    const who = await person(a, "legacy_release_operator", a.yardX);
    const everywhere = await person(a, "manager");
    const process = await seedProcess(a);
    const isOpen = async () => (await preview(who, process.id)).body.data.cashSessionOpen;
    assert.equal(await isOpen(), false, "nenhum caixa");

    // Caixa do pátio vizinho, caixa deste pátio em outra conta e caixa de outra organização não contam.
    const neighbour = await openCash(everywhere, a.yardY);
    const otherAccount = await h.admin.financialAccount.create({
      data: { tenant_id: a.tenantId, name: "Outra conta", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true },
    });
    const elsewhere = await h.admin.financialCashSession.create({
      data: { tenant_id: a.tenantId, yard_id: a.yardX, account_id: otherAccount.id, opening_amount: 0, opened_by: everywhere.userId, status: "open" },
    });
    await openCash(await person(b, "manager"), b.yardX);
    assert.equal(await isOpen(), false, "só vale o caixa deste pátio, nesta conta");
    await h.admin.financialCashSession.delete({ where: { id: elsewhere.id } });

    const mine = await openCash(who, a.yardX);
    assert.equal(await isOpen(), true);
    await closeCash(who, mine, "50.00");
    assert.equal(await isOpen(), false, "fechado, deixa de valer");
    await closeCash(everywhere, neighbour, "50.00");
  });

  test("dinheiro rota: caixa fechado no meio recusa sem gravar, e o reenvio nao paga duas vezes", async () => {
    const { h, a } = await world();
    const who = await person(a, "legacy_release_operator", a.yardX);
    const colleague = await person(a, "legacy_yard_supervisor", a.yardX);
    const process = await seedProcess(a);
    const rows = async () => {
      const all = await picture(a.tenantId);
      return Object.fromEntries(["process_charges", "impound_manual_settlements", "financial_titles", "financial_entries", "financial_cash_sessions", "custody_events"].map((name) => [name, all[name]]));
    };

    const first = await openCash(who, a.yardX);
    const { data } = (await preview(who, process.id)).body;
    assert.equal(data.cashSessionOpen, true);
    await closeCash(colleague, first, "50.00");

    const body = { client_action_id: randomUUID(), amount: data.amount, account_id: data.account.id, payment_method: "cash", occurred_at: data.today };
    const before = await rows();
    assert.ok(Object.values(before).every((mark) => mark !== undefined), JSON.stringify(before));
    assert.deepEqual(refusal(await settle(who, process.id, body)), [422, "cash_session_required"]);
    assert.deepEqual(await rows(), before, "recusado: nada muda no banco");
    assert.equal((await preview(who, process.id)).body.data.cashSessionOpen, false);

    // Outro caixa aberto: o mesmo pedido entra uma vez, e a repetição devolve o mesmo recibo.
    const second = await openCash(who, a.yardX, "20.00");
    const paid = await settle(who, process.id, body);
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    const after = await rows();
    const again = await settle(who, process.id, body);
    assert.deepEqual([again.status, again.body.data?.replayed, again.body.data?.settlement?.id], [200, true, paid.body.data.settlement.id]);
    assert.deepEqual(await rows(), after, "a repetição não grava");
    const entries = await h.admin.financialEntry.findMany({ where: { tenant_id: a.tenantId, yard_id: a.yardX, payment_method: "cash" } });
    assert.deepEqual(entries.map((entry) => [entry.cash_session_id, entry.amount.toFixed(2), entry.created_by]), [[second, "300.00", who.userId]]);
    // Gaveta: 20 de abertura mais 300 recebidos.
    await closeCash(who, second, "320.00");
    const closed = await h.admin.financialCashSession.findUniqueOrThrow({ where: { id: second } });
    assert.deepEqual([closed.expected_amount?.toFixed(2), closed.difference_amount?.toFixed(2)], ["320.00", "0.00"]);
    // Mesmo com o caixa já fechado, repetir devolve o recibo e não pede caixa.
    assert.equal((await settle(who, process.id, body)).body.data?.replayed, true);
  });

  test("dinheiro rota: data de outro dia e recusada mesmo com caixa aberto", async () => {
    const { a } = await world();
    const who = await person(a, "legacy_release_operator", a.yardX);
    const process = await seedProcess(a, { frozenHoursAgo: 50 });
    const session = await openCash(who, a.yardX);
    const { data } = (await preview(who, process.id)).body;
    const yesterday = new Date(new Date(`${data.today}T12:00:00.000Z`).getTime() - 24 * HOUR).toISOString().slice(0, 10);
    assert.ok(yesterday >= data.earliestPaidOn, "ontem está dentro do intervalo da prévia");
    const body = { amount: data.amount, account_id: data.account.id, payment_method: "cash" };
    const before = await picture(a.tenantId);
    assert.deepEqual(refusal(await settle(who, process.id, { ...body, occurred_at: yesterday })), [422, "settlement_cash_date_not_today"]);
    const now = await picture(a.tenantId);
    assert.deepEqual([now.financial_entries, now.process_charges, now.impound_manual_settlements], [before.financial_entries, before.process_charges, before.impound_manual_settlements]);
    assert.equal((await settle(who, process.id, { ...body, payment_method: "pix", occurred_at: yesterday })).status, 200, "Pix de ontem segue aceito");
    await closeCash(who, session, "50.00");
  });

  // D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA com D-DONO-0101-FINANCEIRO-CONSULTA-FICHA: o caminho inteiro da tela Caixa
  // pelo perfil Financeiro, e o pátio e os leilões fechados para a mesma pessoa.
  test("financeiro no caixa: abre, acha pela placa, recebe Pix e maquininha, emite o recibo e fecha; o pátio segue fechado", async () => {
    const { h, a } = await world();
    for (const role of ["finance", "legacy_finance"] as const) {
      await h.religarServidor();
      const who = await person(a, role, a.yardX);
      const session = await openCash(who, a.yardX, "50.00");
      const board = await cash(who, "GET", "");
      assert.equal(board.status, 200, `${role}: ${JSON.stringify(board.body)}`);
      const paidIds: string[] = [];
      for (const method of ["pix", "card"] as const) {
        const seeded = await seedProcess(a);
        paidIds.push(seeded.id);
        const plate = (await h.admin.impoundProcess.findUniqueOrThrow({ where: { id: seeded.id } })).vehicle_plate!;
        const found = await requestJson(h.baseUrl, `/api/v1/impound-processes?plate=${plate}&yard_id=${a.yardX}&limit=10`, { headers: who.headers });
        assert.equal(found.status, 200, `${role}: ${JSON.stringify(found.body)}`);
        assert.match(JSON.stringify(found.body), new RegExp(seeded.id), `${role}: acha pela placa`);
        assert.equal((await request(who, "GET", seeded.id)).status, 200, `${role}: ficha`);
        const seen = await preview(who, seeded.id);
        assert.deepEqual([seen.status, seen.body.data?.amount, seen.body.data?.cashSessionOpen], [200, "300.00", true], `${role}: prévia`);
        const paid = await settle(who, seeded.id, { amount: seen.body.data.amount, account_id: seen.body.data.account.id, payment_method: method, occurred_at: seen.body.data.today });
        assert.equal(paid.status, 200, `${role} ${method}: ${JSON.stringify(paid.body)}`);
        const entry = await h.admin.financialEntry.findUniqueOrThrow({ where: { id: paid.body.data.settlement.entryId } });
        assert.deepEqual([entry.amount.toFixed(2), entry.payment_method, entry.yard_id, entry.created_by], ["300.00", method, a.yardX, who.userId], `${role} ${method}`);
        const listed = await request(who, "GET", `${seeded.id}/settlement-receipts`);
        assert.equal(listed.status, 200, `${role} ${method}: ${JSON.stringify(listed.body)}`);
        const receipt = await request(who, "GET", `${seeded.id}/settlement-receipt/${paid.body.data.settlement.id}`);
        assert.equal(receipt.status, 200, `${role} ${method}: ${JSON.stringify(receipt.body)}`);
        assert.equal(receipt.body.data.paidAmount, "300.00", `${role} ${method}: recibo`);
      }
      const day = await cash(who, "GET", `/movements?yard_id=${a.yardX}&day=${await today()}`);
      assert.equal(day.status, 200, `${role}: ${JSON.stringify(day.body)}`);
      const mine = (day.body.data.totals.byPerson as Array<{ userId: string; received: string; byMethod: Record<string, string> }>).find((line) => line.userId === who.userId);
      assert.deepEqual([mine?.received, mine?.byMethod.pix, mine?.byMethod.card], ["600.00", "300.00", "300.00"], `${role}: o dia mostra o que esta pessoa recebeu`);
      // Pix e maquininha não entram na gaveta: fecha com o valor da abertura, sem diferença.
      await closeCash(who, session, "50.00");
      const closed = await h.admin.financialCashSession.findUniqueOrThrow({ where: { id: session } });
      assert.deepEqual([closed.status, closed.difference_amount?.toFixed(2), closed.closed_by], ["closed", "0.00", who.userId], role);

      const custody = async () => (await picture(a.tenantId)).impound_processes;
      const before = await custody();
      const shut: ReadonlyArray<readonly [string, string]> = [
        ["GET", "/auction-events"], ["GET", "/auction-pickups"], ["GET", "/impound-processes/auction-funnel"], ["GET", "/impound-processes/exit-aggregates"],
        ["POST", "/yards"], ["PATCH", `/yards/${a.yardX}`], ["GET", "/impound-processes/entry-options"], ["POST", "/impound-processes"],
        ["POST", `/impound-processes/${paidIds[0]}/transitions`], ["POST", `/impound-processes/${paidIds[0]}/exits`],
        ["POST", `/impound-processes/${paidIds[0]}/release/approve`], ["POST", `/impound-processes/${paidIds[0]}/release/consume`],
      ];
      for (const [method, path] of shut) {
        const reply = await requestJson(h.baseUrl, `/api/v1${path}`, { method, headers: who.headers, ...(method === "GET" ? {} : { body: {} }) });
        assert.deepEqual([reply.status, reply.body?.error?.reason], [403, "permission_required"], `${role} ${method} ${path}`);
      }
      assert.equal(await custody(), before, `${role}: nada mudou no pátio`);
    }
  });
}
