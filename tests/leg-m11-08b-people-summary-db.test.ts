// B-LEG-M11-08b-0 — acervo de pessoas no PostgreSQL: o resumo e a lista contam igual, a situação do SQL é a do TS,
// e nada de outra organização entra — sob o papel da aplicação (NOSUPERUSER NOBYPASSRLS, onde o RLS isola) E sob o
// superusuário (onde só o predicado explícito da organização isola). Dado 100% sintético.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyArchivePeopleRepository } from "../src/modules/legacy-archive/legacy-archive-people-prisma.repository.js";
import { legacyUserSituation, type LegacyArchiveSummary, type LegacyUserSituation } from "../src/modules/legacy-archive/legacy-archive-people.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { parseLegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

const PEOPLE = ["legacy_archive:read", "legacy_archive:read_people"] as const;
const FULL = [...PEOPLE, "users.read", "legacy_archive:read_access_log"] as const;

type Seeded = {
  tenantA: string;
  tenantB: string;
  usersA: Array<{ id: string; payload: Record<string, unknown>; recordClass: string }>;
  usersB: string[];
  yardA: string;
  branchA: string;
};

if (connectionString) {
  let admin: PrismaClient;
  let role: Awaited<ReturnType<typeof createEphemeralRole>>;
  const tenantIds: string[] = [];
  let seeded: Seeded;

  const APAGADO: readonly unknown[] = ["N", "S", null, "Sim", "1", true, "", "n"];
  const STATUS: readonly unknown[] = ["S", "s", "N", null, "Sim", 1, "true", "0", " S "];
  const OCULTO: readonly unknown[] = [null, "S", "N", "1"];

  before(async () => {
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenantA = (await admin.tenant.create({ data: { name: "Acervo pessoas sintético A", slug: `m11-08b0-a-${suffix}` } })).id;
    const tenantB = (await admin.tenant.create({ data: { name: "Acervo pessoas sintético B", slug: `m11-08b0-b-${suffix}` } })).id;
    tenantIds.push(tenantA, tenantB);

    const record = (tenantId: string, sourceTable: string, sourceKey: string, payload: Record<string, unknown>, recordClass = "historical") =>
      admin.historicalRecord.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: sourceTable, source_key: sourceKey,
        record_class: recordClass, period_state: "closed", payload: payload as never, payload_schema_version: `${sourceTable}@1`,
      } });

    // 20 usuários sintéticos em A com todas as marcas; o 19 repete (empresa, código, nome) do 18 → par ambíguo.
    const usersA: Seeded["usersA"] = [];
    for (let i = 0; i < 20; i++) {
      const twin = i === 19 ? 18 : i;
      const payload: Record<string, unknown> = {
        us_id: 1000 + i, us_cod: String(100 + twin), us_nome: `Pessoa Sintética ${twin}`, us_email: `p${i}@example.invalid`,
        us_empresa: "1", us_nivel: String((i % 3) + 1),
        us_apagado: APAGADO[i % APAGADO.length], us_status: STATUS[i % STATUS.length], us_oculto: OCULTO[i % OCULTO.length],
      };
      if (i === 0) Object.assign(payload, { us_patio: "07", us_setor: "5" });
      if (i === 1) Object.assign(payload, { us_patio: "9" });
      const recordClass = i % 7 === 0 ? "test" : "historical";
      const created = await record(tenantA, "usuarios", `usr-${i}`, payload, recordClass);
      usersA.push({ id: created.id, payload, recordClass });
    }
    for (const [i, [id, name]] of ([["1", "Perfil Um"], ["2", "Perfil Dois"], ["3", "Perfil Três A"], ["3", "Perfil Três B"]] as const).entries()) {
      await record(tenantA, "perfil", `pf-${i}`, { pe_id: id, pe_empresa: "1", pe_descricao: name });
    }

    // B: 5 usuários; um deles com o MESMO (empresa, código, nome) do usuário 0 de A; perfil próprio com o mesmo par.
    const usersB: string[] = [];
    for (let i = 0; i < 5; i++) {
      const payload = { us_id: 2000 + i, us_cod: i === 0 ? "100" : String(500 + i), us_nome: i === 0 ? "Pessoa Sintética 0" : `Outra Pessoa ${i}`,
        us_empresa: "1", us_nivel: "1", us_status: "S", us_patio: "07" };
      usersB.push((await record(tenantB, "usuarios", `usr-b-${i}`, payload)).id);
    }
    await record(tenantB, "perfil", "pf-b", { pe_id: "1", pe_empresa: "1", pe_descricao: "Perfil de B" });

    // Acessos (Q-08B-2 = A). Último mês com acesso = 2026-11 → janela 2025-12 a 2026-11.
    const LOGIN = "Efetuado Login No Sistema";
    const logs: Array<[string, string, string, string]> = [
      ["2026-11-03", "100", "Pessoa Sintética 0", LOGIN],
      ["2026-11-20", "100", "  pessoa   SINTÉTICA 0 ", LOGIN], // nome normalizado
      ["2026-10-01", "100", "Pessoa Sintética 0", LOGIN],
      ["2026-09-15", "100", "Pessoa Sintética 0", LOGIN],
      ["2026-11-05", "101", "Pessoa Sintética 1", LOGIN],
      ["2026-11-06", "101", "Pessoa Sintética 1", "Alterou Cadastro"], // não é entrada no sistema
      ["2025-10-30", "101", "Pessoa Sintética 1", LOGIN], // fora da janela
      ["2026-11-07", "118", "Pessoa Sintética 18", LOGIN], // par ambíguo (18 e 19)
      ["2026-11-08", "999", "Ninguém Assim", LOGIN], // sem usuário
    ];
    for (const [i, [date, code, name, hist]] of logs.entries()) {
      await record(tenantA, "log", `lg-${i}`, { lg_id: i + 1, lg_data: date, lg_func_cod: code, lg_func_nome: name, lg_hist: hist, lg_empresa: "1" });
    }
    // B entra com o par do usuário 0 de A em outro mês: não pode contar em A.
    await record(tenantB, "log", "lg-b-0", { lg_id: 1, lg_data: "2026-05-02", lg_func_cod: "100", lg_func_nome: "Pessoa Sintética 0", lg_hist: LOGIN, lg_empresa: "1" });

    // Lotação: elos do importador. A: patios "7" → pátio de A; setores "5" → setor de A. B: patios "7" → pátio de B.
    const batchA = await admin.legacyImportBatch.create({ data: { tenant_id: tenantA, source_snapshot: "s", extractor_version: "1", transformer_version: "m11-08b0@1", dictionary_version: "d", scope: "people" } });
    const batchB = await admin.legacyImportBatch.create({ data: { tenant_id: tenantB, source_snapshot: "s", extractor_version: "1", transformer_version: "m11-08b0@1", dictionary_version: "d", scope: "people" } });
    const filialA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA);
    const filialB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB);
    const yardA = (await admin.yard.create({ data: { tenant_id: tenantA, branch_id: filialA, name: "Pátio Sintético Norte", address: "Rua sintética, 1" } })).id;
    const yardB = (await admin.yard.create({ data: { tenant_id: tenantB, branch_id: filialB, name: "Pátio Sintético de B", address: "Rua sintética, 2" } })).id;
    const branchA = (await admin.branch.create({ data: { tenant_id: tenantA, name: "Setor Sintético Cinco", code: `s5-${suffix}` } })).id;
    const map = (tenantId: string, batch: string, sourceTable: string, key: string, targetModel: string, targetId: string) =>
      admin.legacyRecordMap.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: sourceTable, source_key: key, source_key_normalized: key,
        target_model: targetModel, target_id: targetId, relation_type: "1:1", import_batch_id: batch,
      } });
    await map(tenantA, batchA.id, "patios", "7", "Yard", yardA);
    await map(tenantA, batchA.id, "setores", "5", "Branch", branchA);
    await map(tenantB, batchB.id, "patios", "7", "Yard", yardB);

    // Destino (Q-08B-1 = A): 4 decisões em A; o resto fica sem decisão. Uma decisão em B para um usuário de B.
    const decisions: Array<[number, string, string, string]> = [
      [0, "awaiting_invitation", "eligible_recent_activity", "invite_in_m11_05"],
      [1, "blocked_historical", "legacy_inactive", "request_reactivation_review"],
      [2, "blocked_historical", "legacy_deleted", "request_reactivation_review"],
      [3, "identity_pending", "email_invalid", "review_identity"],
    ];
    // "Aguarda convite" exige a conta inativa já criada (CHECK da tabela).
    const reconciliation = async (tenantId: string, batch: string, recordId: string, key: string, status: string, reason: string, nextAction: string) => {
      const userId = status === "awaiting_invitation"
        ? (await admin.user.create({ data: { tenant_id: tenantId, name: `Conta sintética ${key}`, email: `${key}-${suffix}@example.invalid`, status: "inactive" } })).id
        : null;
      return admin.legacyUserReconciliation.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "usuarios", source_key: key, status, reason, next_action: nextAction,
        cutoff_at: new Date("2026-06-01T00:00:00.000Z"), business_timezone: "America/Sao_Paulo", historical_record_id: recordId, import_batch_id: batch,
        user_id: userId,
      } });
    };
    for (const [i, status, reason, nextAction] of decisions) await reconciliation(tenantA, batchA.id, usersA[i]!.id, `usr-${i}`, status, reason, nextAction);
    await reconciliation(tenantB, batchB.id, usersB[1]!, "usr-b-1", "awaiting_invitation", "eligible_recent_activity", "invite_in_m11_05");

    seeded = { tenantA, tenantB, usersA, usersB, yardA, branchA };
  });

  after(async () => {
    try {
      if (tenantIds.length) {
        for (const table of ["legacy_user_reconciliations", "legacy_record_maps", "historical_records", "legacy_import_batches", "users", "yards", "branches"]) {
          await admin.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
        }
        await admin.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
    } finally {
      await role.drop();
      await admin.$disconnect();
    }
  });

  const serviceFor = (client: PrismaClient) =>
    new LegacyArchiveService(new PrismaLegacyArchiveReadRepository(client), undefined, undefined, new PrismaLegacyArchivePeopleRepository(client));
  const actor = (tenantId: string, permissions: readonly string[]) =>
    ({ tenantId, userId: "20000000-0000-4000-8000-0000000000aa", roles: ["tenant_admin"], permissions } as never);
  const clients = () => [["papel sem bypass", role.client], ["superusuário", admin]] as const;

  // Percorre todas as páginas com limit=3; confere que `meta.total` é o mesmo em toda página.
  async function walk(service: LegacyArchiveService, tenantId: string, permissions: readonly string[], query: Record<string, string>) {
    let cursor: string | undefined;
    let walked = 0;
    let total: number | undefined;
    const ids: string[] = [];
    for (let guard = 0; guard < 100; guard++) {
      const input = parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", limit: "3", ...query, ...(cursor ? { cursor } : {}) });
      const page = await service.list(actor(tenantId, permissions), input);
      total ??= page.total;
      assert.equal(page.total, total, `meta.total estável entre páginas ${JSON.stringify(query)}`);
      walked += page.records.length;
      ids.push(...page.records.map((record) => record.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return { total: total ?? 0, walked, ids };
  }

  const expectedBySituation = () => {
    const counts: Record<LegacyUserSituation, number> = { ativo: 0, inativo: 0, apagado: 0, oculto: 0 };
    for (const user of seeded.usersA) counts[legacyUserSituation(user.payload)] += 1;
    return counts;
  };

  test("T-S3-db SQL e TS classificam igual", async () => {
    const summary = await serviceFor(role.client).summary(actor(seeded.tenantA, PEOPLE), { screen: "people" });
    const expected = expectedBySituation();
    assert.deepEqual(summary.people?.users.bySituation, expected);
    for (const situation of Object.keys(expected) as LegacyUserSituation[]) assert.ok(expected[situation] > 0, `amostra cobre ${situation}`);
    const sum = Object.values(summary.people!.users.bySituation).reduce((a, b) => a + b, 0);
    assert.equal(sum, summary.people?.users.total);
    assert.equal(sum, 20);
  });

  test("T-S4-db resumo e lista isolam a organização", async () => {
    for (const [label, client] of clients()) {
      const service = serviceFor(client);
      const a = await service.summary(actor(seeded.tenantA, FULL), { screen: "people" });
      const b = await service.summary(actor(seeded.tenantB, FULL), { screen: "people" });
      assert.equal(a.people?.users.total, 20, label);
      assert.equal(a.people?.profiles.total, 4, label);
      assert.equal(b.people?.users.total, 5, label);
      assert.equal(b.people?.profiles.total, 1, label);
      assert.deepEqual(a.sources, [{ key: "usuarios", total: 20 }, { key: "perfil", total: 4 }], label);
      assert.equal(Object.values(a.people!.destination!).reduce((x, y) => x + y, 0), 20, label);
      const listA = await walk(service, seeded.tenantA, PEOPLE, {});
      assert.equal(listA.total, 20, label);
      assert.equal(listA.ids.some((id) => seeded.usersB.includes(id)), false, label);
      assert.equal(JSON.stringify(a).includes(seeded.tenantB), false, label);
    }
  });

  test("T-S6-db total do resumo = meta.total = lista percorrida", async () => {
    for (const [label, client] of clients()) {
      const service = serviceFor(client);
      const summary = await service.summary(actor(seeded.tenantA, PEOPLE), { screen: "people" }) as LegacyArchiveSummary;
      const people = summary.people!;
      const situations = people.users.bySituation;
      const cases: Array<[Record<string, string>, number]> = [
        [{}, people.users.total],
        [{ situation: "ativo" }, situations.ativo],
        [{ situation: "inativo" }, situations.inativo],
        [{ situation: "apagado" }, situations.apagado],
        [{ situation: "oculto" }, situations.oculto],
        [{ situation: "inativo_ou_apagado" }, situations.inativo + situations.apagado],
        [{ record_class: "test" }, people.users.test],
      ];
      for (const group of people.byProfile) {
        if (group.company !== null && group.level !== null) cases.push([{ profile_company: group.company, profile_level: group.level }, group.users]);
      }
      const q = "Sintética 1";
      cases.push([{ q }, seeded.usersA.filter((user) => String(user.payload.us_nome).includes(q)).length]);
      cases.push([{ q: "50%" }, 0]);
      assert.equal(people.users.test, seeded.usersA.filter((user) => user.recordClass === "test").length, label);
      assert.deepEqual(people.byProfile.map((group) => [group.company, group.level, group.name]).sort(),
        [["1", "1", "Perfil Um"], ["1", "2", "Perfil Dois"], ["1", "3", null]], `${label}: nome do perfil; par repetido = nome nulo`);
      for (const [query, expected] of cases) {
        const result = await walk(service, seeded.tenantA, PEOPLE, query);
        assert.equal(result.total, expected, `${label} meta.total ${JSON.stringify(query)}`);
        assert.equal(result.walked, expected, `${label} lista percorrida ${JSON.stringify(query)}`);
      }
    }
  });

  test("T-S11-db destino por usuário e contagem (Q-08B-1)", async () => {
    const service = serviceFor(role.client);
    const summary = await service.summary(actor(seeded.tenantA, FULL), { screen: "people" });
    const destination = summary.people!.destination!;
    assert.deepEqual(destination, {
      awaiting_invitation: 1, blocked_historical: 2, identity_pending: 1, permission_pending: 0, scope_pending: 0, authority_review: 0, without_decision: 16,
    });
    assert.equal(Object.values(destination).reduce((a, b) => a + b, 0), summary.people!.users.total);
    for (const [filter, expected] of [["blocked_historical", 2], ["without_decision", 16], ["awaiting_invitation,identity_pending", 2]] as const) {
      const result = await walk(service, seeded.tenantA, FULL, { destination: filter });
      assert.equal(result.total, expected, filter);
      assert.equal(result.walked, expected, filter);
    }
    const page = await service.list(actor(seeded.tenantA, FULL), parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", limit: "50" }));
    const first = page.records.find((record) => record.id === seeded.usersA[0]!.id) as { legacyContext: Record<string, unknown> };
    assert.deepEqual(first.legacyContext.migration, { status: "awaiting_invitation", reason: "eligible_recent_activity", nextAction: "invite_in_m11_05" });
    const undecided = page.records.find((record) => record.id === seeded.usersA[10]!.id) as { legacyContext: Record<string, unknown> };
    assert.equal(undecided.legacyContext.migration, null);

    // Sem `users.read`: as chaves somem (não `null`), e o filtro de destino é recusado.
    const withoutUsersRead = PEOPLE;
    const plain = await service.summary(actor(seeded.tenantA, withoutUsersRead), { screen: "people" });
    assert.equal("destination" in plain.people!, false);
    const plainPage = await service.list(actor(seeded.tenantA, withoutUsersRead), parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", limit: "50" }));
    assert.ok(plainPage.records.every((record) => !("migration" in (record as { legacyContext: object }).legacyContext)));
    await assert.rejects(
      service.list(actor(seeded.tenantA, withoutUsersRead), parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", destination: "blocked_historical" })),
      (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 403,
    );
  });

  test("T-S12-db acesso por mês (Q-08B-2)", async () => {
    for (const [label, client] of clients()) {
      const service = serviceFor(client);
      const summary = await service.summary(actor(seeded.tenantA, FULL), { screen: "people" });
      const months = summary.people!.accessByMonth!;
      assert.equal(months.length, 12, label);
      assert.equal(months[0]?.month, "2025-12", `${label}: janela ancorada no último mês com acesso`);
      assert.equal(months[11]?.month, "2026-11", label);
      const byMonth = Object.fromEntries(months.map((month) => [month.month, [month.users, month.unidentifiedAccesses]]));
      assert.deepEqual(byMonth["2026-11"], [2, 2], `${label}: 2 usuários com par único; par ambíguo e sem usuário à parte`);
      assert.deepEqual(byMonth["2026-10"], [1, 0], label);
      assert.deepEqual(byMonth["2026-09"], [1, 0], `${label}: nome normalizado casa`);
      assert.deepEqual(byMonth["2026-05"], [0, 0], `${label}: acesso de B não conta em A`);
      for (const [month, expected] of [["2026-11", 2], ["2026-10", 1], ["2026-05", 0]] as const) {
        const result = await walk(service, seeded.tenantA, FULL, { access_month: month });
        assert.equal(result.total, expected, `${label} ${month}`);
        assert.equal(result.walked, expected, `${label} ${month}`);
      }
      const page = await service.list(actor(seeded.tenantA, FULL), parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", limit: "50" }));
      const contextOf = (index: number) => (page.records.find((record) => record.id === seeded.usersA[index]!.id) as { legacyContext: Record<string, unknown> }).legacyContext;
      assert.equal(contextOf(0).lastAccessOn, "2026-11-20", label);
      assert.equal(contextOf(18).lastAccessOn, null, `${label}: par ambíguo não tem último acesso`);
      const b = await service.summary(actor(seeded.tenantB, FULL), { screen: "people" });
      assert.deepEqual(b.people!.accessByMonth!.find((month) => month.month === "2026-05"), { month: "2026-05", users: 1, unidentifiedAccesses: 0 }, label);
    }
    const service = serviceFor(role.client);
    const noLog = [...PEOPLE, "users.read"];
    const plain = await service.summary(actor(seeded.tenantA, noLog), { screen: "people" });
    assert.equal("accessByMonth" in plain.people!, false);
    await assert.rejects(
      service.list(actor(seeded.tenantA, noLog), parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", access_month: "2026-11" })),
      (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 403 && error.reason === "access_log_permission_required",
    );
  });

  test("T-S13-db nomes do perfil e da lotação", async () => {
    for (const [label, client] of clients()) {
      const service = serviceFor(client);
      const page = await service.list(actor(seeded.tenantA, PEOPLE), parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", limit: "50" }));
      const contextOf = (index: number) => (page.records.find((record) => record.id === seeded.usersA[index]!.id) as { legacyContext: { profileName: string | null; lotation: Record<string, string | null> } }).legacyContext;
      assert.deepEqual(contextOf(0).lotation, { yard: "Pátio Sintético Norte", sector: "Setor Sintético Cinco", uop: null, delegacia: null }, `${label}: elo patios→Yard e setores→Branch`);
      assert.equal(contextOf(0).profileName, "Perfil Um", label);
      assert.equal(contextOf(1).lotation.yard, null, `${label}: sem elo, nome nulo`);
      assert.equal(contextOf(1).profileName, "Perfil Dois", label);
      assert.equal(contextOf(2).profileName, null, `${label}: perfil repetido no par = nome nulo`);
      const raw = JSON.stringify(page.records.map((record) => (record as { legacyContext: unknown }).legacyContext));
      assert.equal(raw.includes("de B"), false, `${label}: elo, pátio e perfil de B nunca aparecem em A`);
      const pageB = await service.list(actor(seeded.tenantB, PEOPLE), parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", limit: "50" }));
      const rawB = JSON.stringify(pageB.records.map((record) => (record as { legacyContext: unknown }).legacyContext));
      assert.equal(rawB.includes("Pátio Sintético de B"), true, label);
      assert.equal(rawB.includes("Norte"), false, label);
      assert.equal(rawB.includes("Perfil de B"), true, label);
    }
  });

  test("T-S4b-db postura do papel da aplicação", async () => {
    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const admins = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean }>>("SELECT rolsuper FROM pg_roles WHERE rolname = current_user");
    assert.equal(admins[0]?.rolsuper, true, "o segundo braço roda mesmo sob superusuário");
  });
}
