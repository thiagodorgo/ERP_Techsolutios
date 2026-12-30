import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { concederEmpresaInteira } from "./helpers/whole-company-access.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  test("T-B-DB05 exige PostgreSQL migrado", { skip: "backend-postgres fornece banco" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  let h: SessaoRealHarness | undefined;
  after(async () => { if (h) await desmontarSessaoReal(h); });

  test("T-B-DB05: vinculo de OS respeita tenant patio estado e unique", async (t) => {
    h = await montarSessaoReal(databaseUrl);
    const admin = h.admin;
    const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", h.role.roleName);
    assert.deepEqual(posture[0], { rolsuper: false, rolbypassrls: false });
    const a = await novaOrganizacao(h, "link-a", { roleKey: "manager" });
    const b = await novaOrganizacao(h, "link-b", { roleKey: "manager" });
    await admin.tenant.updateMany({ where: { id: { in: [a.tenantId, b.tenantId] } }, data: { modules: [...TODOS_OS_MODULOS] } });
    const permission = await ensurePermission(admin, "impound:update");
    await admin.rolePermission.createMany({ data: [{ role_id: a.roleId, permission_id: permission.id }, { role_id: b.roleId, permission_id: permission.id }], skipDuplicates: true });
    await concederEmpresaInteira(admin, a.tenantId, a.userId);
    const user = await novoUsuario(h, a.tenantId, "link-patio", "manager");
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const branch = await insertFilialSql(admin, a.tenantId, { name: "Filial" });
    const yard1 = await admin.yard.create({ data: { tenant_id: a.tenantId, branch_id: branch, name: "Pátio 1", address: "Rua 1" } });
    const yard2 = await admin.yard.create({ data: { tenant_id: a.tenantId, branch_id: branch, name: "Pátio 2", address: "Rua 2" } });
    await admin.userAccessScope.create({ data: { tenant_id: a.tenantId, user_id: user.userId, scope_type: "YARD", yard_id: yard1.id, created_by: a.userId, updated_by: a.userId } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: a.tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: a.tenantId, name: "Remoção", custody_profile_id: profile.id } });
    const os = async (yardId: string | null, tenant = a.tenantId) => admin.workOrder.create({ data: { tenant_id: tenant, code: randomUUID(), title: "Remoção", status: "completed", yard_id: yardId, ...(tenant === a.tenantId ? { service_catalog_id: catalog.id } : {}) } });
    const process = async (yardId: string | null, status = "IN_REMOVAL") => admin.impoundProcess.create({ data: {
      tenant_id: a.tenantId, yard_id: yardId, profile_id: profile.id, origin_authority: "Autoridade", vehicle_plate: "ABC1D23", status,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const tokenOrg = (await entrar(h, { tenantId: a.tenantId, email: a.email, password: a.password })).accessToken;
    const tokenYard = (await entrar(h, { tenantId: a.tenantId, email: user.email, password: user.password })).accessToken;
    const put = (token: string, processId: string, orderId: string) => requestJson(h!.baseUrl, `/api/v1/impound-processes/${processId}/service-order-link`, { method: "PUT", headers: portador(token), body: { service_order_id: orderId } });
    const [p1, p2, pClosed, pOther, pLegacy, order1, order2, orderOther, orderNone, orderForeign] = await Promise.all([
      process(yard1.id), process(yard1.id), process(yard1.id, "ACTIVE_CUSTODY"), process(yard2.id), process(null),
      os(yard1.id), os(yard1.id), os(yard2.id), os(null), os(null, b.tenantId),
    ]);
    await t.test("P-IMPOUND-SEGUNDO-ADMIN: administrador legado usa o alcance efetivo no vínculo de OS", async () => {
      const legacyAdmin = await novoUsuario(h!, a.tenantId, "link-admin-legado", "tenant_admin");
      const role = await admin.role.findFirstOrThrow({ where: { tenant_id: a.tenantId, key: "tenant_admin" } });
      await admin.rolePermission.createMany({
        data: [{ role_id: role.id, permission_id: permission.id }],
        skipDuplicates: true,
      });
      assert.equal(await admin.userAccessScope.count({ where: { tenant_id: a.tenantId, user_id: legacyAdmin.userId } }), 0);
      const token = (await entrar(h!, { tenantId: a.tenantId, email: legacyAdmin.email, password: legacyAdmin.password })).accessToken;
      const [target, order] = await Promise.all([process(yard2.id), os(yard2.id)]);
      const options = await requestJson(h!.baseUrl, `/api/v1/impound-processes/${target.id}/service-order-link/options?search=${encodeURIComponent(order.code)}`, { headers: portador(token) });
      assert.equal(options.status, 200, JSON.stringify(options.body));
      assert.deepEqual(options.body.data.map((row: { id: string }) => row.id), [order.id]);
      assert.equal((await put(token, target.id, order.id)).status, 200);
      assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: target.id } })).service_order_id, order.id);
    });
    await t.test("T-B-OPTIONS: opcoes respeitam patio, vinculo e estado", async () => {
      const [target, occupied, valid, used, wrongYard, incomplete] = await Promise.all([
        process(yard1.id), process(yard1.id), os(yard1.id), os(yard1.id), os(yard2.id), os(yard1.id),
      ]);
      await admin.workOrder.update({ where: { id: incomplete.id }, data: { status: "open" } });
      assert.equal((await put(tokenYard, occupied.id, used.id)).status, 200);
      const get = (id: string, suffix = "") => requestJson(h!.baseUrl, `/api/v1/impound-processes/${id}/service-order-link/options${suffix}`, { headers: portador(tokenYard) });
      const result = await get(target.id, `?search=${encodeURIComponent(valid.code)}&limit=1`);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.deepEqual(result.body.data.map((row: { id: string }) => row.id), [valid.id]);
      assert.deepEqual(Object.keys(result.body.data[0]).sort(), ["code", "completedAt", "id", "vehicleLabel"]);
      for (const order of [used, wrongYard, incomplete]) {
        const filtered = await get(target.id, `?search=${encodeURIComponent(order.code)}`);
        assert.deepEqual(filtered.body.data, []);
      }
      assert.equal((await get(randomUUID())).status, 404);
      assert.equal((await get(pOther.id)).status, 404);
      assert.equal((await put(tokenYard, target.id, valid.id)).status, 200);
    });
    await t.test("T-B-OPTIONS-PAGINA: pagina e busca passam das 500 e nao cruzam patio, organizacao nem perfil sem permissao", async () => {
      const yard3 = await admin.yard.create({ data: { tenant_id: a.tenantId, branch_id: branch, name: "Pátio 3", address: "Rua 3" } });
      const only3 = await novoUsuario(h!, a.tenantId, "link-patio3", "manager");
      const semEscrita = await novoUsuario(h!, a.tenantId, "link-consulta", "consulta_vinculo");
      await admin.userAccessScope.createMany({ data: [only3, semEscrita].map((item) => ({ tenant_id: a.tenantId, user_id: item.userId, scope_type: "YARD" as const, yard_id: yard3.id, created_by: a.userId, updated_by: a.userId })) });
      const role = await admin.role.findFirstOrThrow({ where: { tenant_id: a.tenantId, key: "consulta_vinculo" } });
      await admin.rolePermission.create({ data: { role_id: role.id, permission_id: (await ensurePermission(admin, "impound:read")).id } });
      const old = (day: number, plate?: string) => admin.workOrder.create({ data: { tenant_id: a.tenantId, code: randomUUID(), title: "Remoção", status: "completed", yard_id: yard3.id, service_catalog_id: catalog.id,
        completed_at: new Date(Date.UTC(2020, 0, day)), ...(plate ? { service_details: { plate } } : {}) } });
      const [newest, middle, oldest] = [await old(3), await old(2), await old(1, "QWE-4R56")];
      // 520 concluídas mais recentes no MESMO pátio, sem perfil de custódia: o PUT recusa, então nenhuma aparece.
      await admin.workOrder.createMany({ data: Array.from({ length: 520 }, () => ({ tenant_id: a.tenantId, code: randomUUID(), title: "Outro serviço", status: "completed", yard_id: yard3.id, completed_at: new Date(Date.UTC(2026, 0, 1)) })) });
      const target = await process(yard3.id);
      const token3 = (await entrar(h!, { tenantId: a.tenantId, email: only3.email, password: only3.password })).accessToken;
      const tokenRead = (await entrar(h!, { tenantId: a.tenantId, email: semEscrita.email, password: semEscrita.password })).accessToken;
      const tokenB = (await entrar(h!, { tenantId: b.tenantId, email: b.email, password: b.password })).accessToken;
      const get = (token: string, id: string, suffix = "") => requestJson(h!.baseUrl, `/api/v1/impound-processes/${id}/service-order-link/options${suffix}`, { headers: portador(token) });
      const ids = (result: { body: { data: Array<{ id: string }> } }) => result.body.data.map((row) => row.id);
      const all = await get(token3, target.id);
      assert.equal(all.status, 200, JSON.stringify(all.body));
      assert.deepEqual(ids(all), [newest.id, middle.id, oldest.id]);
      assert.deepEqual(all.body.pagination, { limit: 50, offset: 0, total: 3 });
      const second = await get(token3, target.id, "?limit=1&offset=1");
      assert.deepEqual([ids(second), second.body.pagination], [[middle.id], { limit: 1, offset: 1, total: 3 }]);
      for (const typed of [oldest.code, "qwe-4r56"]) assert.deepEqual(ids(await get(token3, target.id, `?search=${encodeURIComponent(typed)}`)), [oldest.id], typed);
      // Quem alcança a organização inteira vê também a OS sem pátio (o PUT a aceita), nunca a de outro pátio nem a da outra
      // organização; quem é de outro pátio ou de outra organização não vê nem o processo.
      const wide = await get(tokenOrg, target.id);
      assert.deepEqual([...ids(wide)].sort(), [newest.id, middle.id, oldest.id, orderNone.id].sort());
      assert.equal(wide.body.pagination.total, 4);
      for (const token of [tokenYard, tokenB]) {
        const hidden = await get(token, target.id);
        assert.deepEqual([hidden.status, hidden.body.error?.reason], [404, "not_found"], JSON.stringify(hidden.body));
      }
      assert.equal((await get(tokenRead, target.id)).status, 403);
      assert.equal((await put(token3, target.id, oldest.id)).status, 200);
    });
    await t.test("usuario com impound:update vincula no proprio patio e recebe 404 no outro patio", async () => {
      const [dentro, fora, ordemDentro, ordemFora] = await Promise.all([
        process(yard1.id), process(yard2.id), os(yard1.id), os(yard2.id),
      ]);
      const negado = await put(tokenYard, fora.id, ordemFora.id);
      assert.equal(negado.status, 404, JSON.stringify(negado.body));
      assert.equal(negado.body.error?.reason, "not_found");
      assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: fora.id } })).service_order_id, null);
      const permitido = await put(tokenYard, dentro.id, ordemDentro.id);
      assert.equal(permitido.status, 200, JSON.stringify(permitido.body));
      assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: dentro.id } })).service_order_id, ordemDentro.id);
    });
    const notFound = async (processId: string, orderId: string) => {
      const result = await put(tokenYard, processId, orderId);
      assert.equal(result.status, 404);
      assert.equal(result.body.error?.reason, "not_found");
    };
    await notFound(pOther.id, order1.id);
    await notFound(p1.id, orderOther.id);
    await notFound(p1.id, orderNone.id);
    await notFound(pLegacy.id, order1.id);
    await notFound(p1.id, orderForeign.id);
    const mismatch = await put(tokenOrg, p1.id, orderOther.id);
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.error?.reason, "yard_mismatch");
    const first = await put(tokenYard, p1.id, order1.id);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const replay = await put(tokenYard, p1.id, order1.id);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, first.body);
    assert.equal(await admin.custodyEvent.count({ where: { tenant_id: a.tenantId, process_id: p1.id, type: "ADJUSTMENT" } }), 1);
    for (const [p, orderId, reason] of [[p1.id, order2.id, "process_already_linked"], [p2.id, order1.id, "service_order_already_linked"], [pClosed.id, order2.id, "process_state_disallows_service_order_link"]] as const) {
      const result = await put(tokenYard, p, orderId);
      assert.equal(result.status, 409, JSON.stringify(result.body));
      assert.equal(result.body.error?.reason, reason);
    }
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: p2.id } })).service_order_id, null);
    assert.equal(await admin.custodyEvent.count({ where: { tenant_id: a.tenantId, process_id: p2.id } }), 0);
    const [race1, race2, raceOrder] = await Promise.all([process(yard1.id), process(yard1.id), os(yard1.id)]);
    const race = await Promise.all([put(tokenYard, race1.id, raceOrder.id), put(tokenYard, race2.id, raceOrder.id)]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: a.tenantId, service_order_id: raceOrder.id } }), 1);
    assert.equal(await admin.custodyEvent.count({ where: { tenant_id: a.tenantId, process_id: { in: [race1.id, race2.id] }, type: "ADJUSTMENT" } }), 1);
    const legacy = await put(tokenOrg, pLegacy.id, orderNone.id);
    assert.equal(legacy.status, 200);
    // Uma falha no evento, depois do UPDATE, deve reverter o vínculo e a âncora pela rota.
    const [rollbackProcess, rollbackOrder] = await Promise.all([process(yard1.id), os(yard1.id)]);
    await admin.$executeRawUnsafe(`CREATE FUNCTION n4vincos3_db05_fail_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.process_id = '${rollbackProcess.id}'::uuid AND NEW.type = 'ADJUSTMENT' THEN RAISE EXCEPTION 'falha de evento de teste'; END IF; RETURN NEW; END $$`);
    try {
      await admin.$executeRawUnsafe("CREATE TRIGGER n4vincos3_db05_fail_event BEFORE INSERT ON custody_events FOR EACH ROW EXECUTE FUNCTION n4vincos3_db05_fail_event()");
      const failure = await put(tokenYard, rollbackProcess.id, rollbackOrder.id);
      assert.equal(failure.status, 400, JSON.stringify(failure.body));
      const unchanged = await admin.impoundProcess.findUniqueOrThrow({ where: { id: rollbackProcess.id } });
      assert.equal(unchanged.service_order_id, null);
      assert.equal(unchanged.custody_seq_head, 0);
      assert.equal(await admin.custodyEvent.count({ where: { tenant_id: a.tenantId, process_id: rollbackProcess.id } }), 0);
    } finally {
      await admin.$executeRawUnsafe("DROP TRIGGER IF EXISTS n4vincos3_db05_fail_event ON custody_events");
      await admin.$executeRawUnsafe("DROP FUNCTION IF EXISTS n4vincos3_db05_fail_event()");
    }
  });
}
