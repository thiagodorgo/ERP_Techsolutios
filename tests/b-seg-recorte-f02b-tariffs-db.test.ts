import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

type Account = { readonly userId: string; readonly headers: Record<string, string> };
type Grant = { readonly scope_type: "BRANCH" | "YARD" | "ORGANIZATION"; readonly resource_id?: string };
type Body = {
  readonly error?: { readonly reason: string };
  readonly items?: readonly { readonly id: string }[];
  readonly pagination?: { readonly total: number };
  readonly data?: { readonly id: string };
};
type Reply = { readonly status: number; readonly text: string; readonly body: Body };

const connectionString = process.env.DATABASE_URL;
const input = { billing_mode: "UNIT", valid_from: "2020-01-01", applies_to_all_services: true, unit_price: 10, origin: "manual" };

if (!connectionString) {
  test("F02b exige o PostgreSQL migrado no job postgres", { skip: "DATABASE_URL ausente" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  let harness: SessaoRealHarness | undefined;
  const h = () => harness!;
  let tenantId: string;
  let otherTenant: string;
  let branchX: string;
  let branchY: string;
  let yardA: string;
  let branch: Account;
  let yard: Account;
  let org: Account;
  let none: Account;
  let pricing: typeof import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  type Parent = { readonly table: string; readonly tariff: string };
  let x: Parent;
  let y: Parent;
  let general: Parent;
  let foreign: Parent;

  const grantX = (): Grant => ({ scope_type: "BRANCH", resource_id: branchX });
  const grantY = (): Grant => ({ scope_type: "BRANCH", resource_id: branchY });
  const grantYard = (): Grant => ({ scope_type: "YARD", resource_id: yardA });

  async function account(tag: string, roleKey: string, grants: readonly Grant[]): Promise<Account & { entrarNovamente: () => Promise<Account> }> {
    const person = await novoUsuario(h(), tenantId, tag, roleKey);
    const assigned = await h().admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: roleKey } });
    const { resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
    const roles = [roleKey] as Parameters<typeof resolvePermissionsForRoles>[0];
    for (const key of resolvePermissionsForRoles(roles)) {
      const permission = await ensurePermission(h().admin, key);
      await h().admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: assigned.id, permission_id: permission.id } },
        update: {},
        create: { role_id: assigned.id, permission_id: permission.id },
      });
    }
    for (const grant of grants) {
      await h().admin.userAccessScope.create({
        data: {
          tenant_id: tenantId, user_id: person.userId, scope_type: grant.scope_type,
          branch_id: grant.scope_type === "BRANCH" ? grant.resource_id : undefined,
          yard_id: grant.scope_type === "YARD" ? grant.resource_id : undefined,
          created_by: person.userId, updated_by: person.userId,
        },
      });
    }
    const entrarNovamente = async (): Promise<Account> => {
      const session = await entrar(h(), { tenantId, email: person.email, password: person.password });
      return { userId: person.userId, headers: portador(session.accessToken) };
    };
    return { ...await entrarNovamente(), entrarNovamente };
  }

  async function parent(name: string, owner: string, branchId: string | null, active = true, status = "draft"): Promise<Parent> {
    const table = await h().admin.priceTable.create({ data: { tenant_id: owner, branch_id: branchId, name, status } });
    const tariff = await h().admin.tariff.create({
      data: {
        tenant_id: owner, price_table_id: table.id, name, unit_price: 10, currency: "BRL", origin: "manual",
        billing_mode: "UNIT", valid_from: new Date(input.valid_from), applies_to_all_services: true, is_active: active,
      },
    });
    return { table: table.id, tariff: tariff.id };
  }

  before(async () => {
    // As barreiras das corridas seguram a gravação DENTRO da transação interativa. O padrão do Prisma (5 s) a derrubaria
    // numa máquina cheia; o limite maior vale só para os clientes deste arnês.
    harness = await montarSessaoReal(connectionString, {
      criarCliente: (url) =>
        new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }),
    });
    pricing = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
    tenantId = (await novaOrganizacao(h(), "f02b")).tenantId;
    otherTenant = (await novaOrganizacao(h(), "f02b-externa")).tenantId;
    await h().admin.tenant.updateMany({ where: { id: { in: [tenantId, otherTenant] } }, data: { modules: [...TODOS_OS_MODULOS] } });
    branchX = (await h().admin.branch.create({ data: { tenant_id: tenantId, name: "Filial X", code: "X" } })).id;
    branchY = (await h().admin.branch.create({ data: { tenant_id: tenantId, name: "Filial Y", code: "Y" } })).id;
    yardA = (await h().admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchX, name: "Pátio A", address: "Rua de teste" } })).id;
    x = await parent("Tarifa X", tenantId, branchX);
    y = await parent("Tarifa Y", tenantId, branchY, true, "published");
    general = await parent("Tarifa geral", tenantId, null, false);
    foreign = await parent("Tarifa externa", otherTenant, null);
    org = await account("administrador", "tenant_admin", [{ scope_type: "ORGANIZATION" }]);
    yard = await account("patio", "legacy_unit_manager", [grantYard()]);
    branch = await account("filial", "manager", [grantX()]);
    none = await account("sem-concessao", "manager", []);
  }, { timeout: 120_000 });

  after(async () => {
    pricing?.setBranchResourceScopeHooksForTests();
    if (harness) await desmontarSessaoReal(harness);
  });

  async function call(who: Account, method: string, path: string, data?: object, timeoutMs = 15_000): Promise<Reply> {
    const response = await fetch(`${h().baseUrl}/api/v1${path}`, {
      method, headers: { ...who.headers, "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as Body };
  }

  function expect(reply: Reply, status: number, reason?: string): void {
    assert.equal(reply.status, status, reply.text);
    if (reason) assert.equal(reply.body.error?.reason, reason, reply.text);
  }

  async function list(who: Account, query = "") {
    const reply = await call(who, "GET", `/tariffs${query}`);
    expect(reply, 200);
    return { ids: reply.body.items!.map((item) => item.id).sort(), total: reply.body.pagination!.total };
  }

  async function snapshot() {
    const where = { tenant_id: { in: [tenantId, otherTenant] } };
    return {
      tariffs: await h().admin.tariff.findMany({ where, orderBy: { id: "asc" } }),
      tables: await h().admin.priceTable.findMany({ where, orderBy: { id: "asc" } }),
    };
  }

  const tariffUrl = (id: string) => `/tariffs/${id}`;
  const tableUrl = (id: string) => `/price-tables/${id}`;
  const post = (owner: Account, table: string) => call(owner, "POST", "/tariffs", { ...input, price_table_id: table });

  test("Consulta gerencial vê Tarifas no menu e na API somente com ajuste individual", async () => {
    const accountWithLogin = await account("consulta-gerencial", "legacy_management_consultation", [grantX()]);
    let consultation: Account = accountWithLogin;
    const path = "/cadastros/tarifas";
    const hasMenu = async () => {
      const reply = await call(consultation, "GET", "/navigation/menu");
      expect(reply, 200);
      const menu = reply.body.data as unknown as ReadonlyArray<{ path: string }>;
      return menu.some((entry) => entry.path === path);
    };
    const diagnose = async () => {
      const reply = await call(org, "GET", `/users/${consultation.userId}/screen-access`);
      expect(reply, 200);
      const result = reply.body.data as unknown as {
        target: { state: string };
        screens: ReadonlyArray<{ screenId: string; default: string; result: string; blockedByAction: boolean }>;
      };
      assert.equal(result.target.state, "active");
      const item = result.screens.find(({ screenId }) => screenId === "registry.tariffs");
      assert.ok(item);
      assert.equal(item.default, "closed");
      return [item.result, item.blockedByAction];
    };
    assert.equal(await hasMenu(), false);
    assert.deepEqual(await diagnose(), ["closed", true]);
    expect(await call(consultation, "GET", "/tariffs"), 403, "permission_required");

    await ensurePermission(h().admin, "screen:billing_catalog");
    expect(await call(org, "POST", `/users/${consultation.userId}/permission-grants`, {
      permission: "screen:billing_catalog", effect: "allow", reason: "Conferir tarifas da filial",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    }), 200);
    expect(await call(consultation, "GET", "/tariffs"), 401, "session_inactive");
    consultation = await accountWithLogin.entrarNovamente();
    assert.equal(await hasMenu(), true);
    assert.deepEqual(await diagnose(), ["open", false]);
    assert.ok((await list(consultation)).ids.includes(x.tariff));
  });

  test("T-F02b-WIRE-DB: o app usa as fábricas Prisma com leitura e escrita por filial", async () => {
    const [role] = await h().client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });
    expect(await call(yard, "GET", tariffUrl(x.tariff)), 200);
    const created = await post(branch, x.table);
    expect(created, 201);
    expect(await call(branch, "PATCH", tariffUrl(created.body.data!.id), { unit_price: 11 }), 200);
    await h().admin.tariff.deleteMany({ where: { tenant_id: tenantId, id: created.body.data!.id } });
  });

  test("T-F02b-DB/list: pátio A vê X e geral", async () => {
    assert.deepEqual(await list(yard), { ids: [x.tariff, general.tariff].sort(), total: 2 });
  });

  test("T-F02b-DB/filter-search", async () => {
    assert.deepEqual(await list(yard, "?search=tarifa+x"), { ids: [x.tariff], total: 1 });
    assert.deepEqual(await list(yard, "?search=tarifa+y"), { ids: [], total: 0 });
  });

  test("T-F02b-DB/filter-price_table_id", async () => {
    assert.deepEqual(await list(yard, `?price_table_id=${x.table}`), { ids: [x.tariff], total: 1 });
    const absent = await list(yard, `?price_table_id=${randomUUID()}`);
    assert.deepEqual(absent, { ids: [], total: 0 });
    for (const table of [y.table, foreign.table]) assert.deepEqual(await list(yard, `?price_table_id=${table}`), absent);
  });

  test("T-F02b-DB/filter-is_active", async () => {
    assert.deepEqual(await list(yard, "?is_active=true"), { ids: [x.tariff], total: 1 });
    assert.deepEqual(await list(yard, "?is_active=false"), { ids: [general.tariff], total: 1 });
  });

  test("T-F02b-DB/filter-limit-offset", async () => {
    const first = await list(yard, "?limit=1&offset=0");
    const second = await list(yard, "?limit=1&offset=1");
    assert.deepEqual([...first.ids, ...second.ids].sort(), [x.tariff, general.tariff].sort());
    assert.deepEqual([first.total, second.total], [2, 2]);
    assert.deepEqual(await list(yard, "?limit=1&offset=2"), { ids: [], total: 2 });
  });

  test("T-F02b-DB/get e update: 404 uniforme, leitura visível e escrita negada sem concessão de filial", async () => {
    const before = await snapshot();
    expect(await call(yard, "GET", tariffUrl(x.tariff)), 200);
    expect(await call(yard, "PATCH", tariffUrl(x.tariff), { unit_price: 11 }), 403, "branch_scope_forbidden");
    for (const [method, payload] of [["GET", undefined], ["PATCH", { unit_price: 11 }]] as const) {
      const absent = await call(yard, method, tariffUrl(randomUUID()), payload);
      expect(absent, 404, "not_found");
      for (const target of [y.tariff, foreign.tariff]) {
        const reply = await call(yard, method, tariffUrl(target), payload);
        assert.deepEqual([reply.status, reply.text], [absent.status, absent.text]);
      }
    }
    assert.deepEqual(await snapshot(), before);
    expect(await call(branch, "PATCH", tariffUrl(x.tariff), { unit_price: 12 }), 200);
    assert.equal(Number((await h().admin.tariff.findUniqueOrThrow({ where: { id: x.tariff } })).unit_price), 12);
  });

  test("T-F02b-DB/create: 400 uniforme, 403 visível e 201 para filial ou organização autorizada", async () => {
    const before = await snapshot();
    const absent = await post(branch, randomUUID());
    expect(absent, 400, "invalid_price_table_reference");
    for (const table of [y.table, foreign.table]) {
      const reply = await post(branch, table);
      assert.deepEqual([reply.status, reply.text], [absent.status, absent.text]);
    }
    expect(await post(yard, x.table), 403, "branch_scope_forbidden");
    assert.deepEqual(await snapshot(), before);
    expect(await post(branch, x.table), 201);
    for (const table of [x.table, y.table, general.table]) expect(await post(org, table), 201);
  });

  test("T-F02b-DB/no-grant e global-403: vazia sem concessão, geral visível sem edição", async () => {
    const before = await snapshot();
    assert.deepEqual(await list(none), { ids: [], total: 0 });
    expect(await call(none, "GET", tariffUrl(x.tariff)), 404, "not_found");
    expect(await call(yard, "GET", tariffUrl(general.tariff)), 200);
    expect(await call(yard, "PATCH", tariffUrl(general.tariff), { unit_price: 11 }), 403, "branch_scope_forbidden");
    expect(await post(yard, general.table), 403, "branch_scope_forbidden");
    assert.deepEqual(await snapshot(), before);
  });

  test("T-F02b-DB/overlap-oculto: só a organização vê o conflito real", async () => {
    await parent("Tarifa sobreposta Y", tenantId, branchY, true, "published");
    const before = await snapshot();
    expect(await post(org, y.table), 409, "tariff_overlap");
    expect(await post(yard, y.table), 400, "invalid_price_table_reference");
    assert.deepEqual(await snapshot(), before);
  });

  async function replace(grants: readonly Grant[], timeoutMs?: number) {
    const path = `/users/${branch.userId}/access-scope`;
    const loaded = await call(org, "GET", path, undefined, timeoutMs);
    expect(loaded, 200);
    const expected_scopes = (loaded.body.data as { scopes: unknown }).scopes;
    return call(org, "PUT", path, { scopes: grants, expected_scopes }, timeoutMs);
  }

  function latch() {
    let release!: () => void;
    const reached = new Promise<void>((resolve) => { release = resolve; });
    return { reached, release };
  }

  function holdWrite(timing: "beforeResourceLockInTx" | "afterScopeLockInTx") {
    const entered = latch();
    const resume = latch();
    pricing.setBranchResourceScopeHooksForTests({
      [timing]: async (actor: { userId: string }) => {
        if (actor.userId !== branch.userId) return;
        entered.release();
        await resume.reached;
      },
    });
    return {
      ready: (pending: Promise<Reply>) => Promise.race([
        entered.reached, pending.then((reply) => assert.fail(`Escrita terminou antes da barreira: ${reply.status} ${reply.text}`)),
      ]),
      release: () => {
        pricing.setBranchResourceScopeHooksForTests();
        resume.release();
      },
    };
  }

  const cases = [
    { name: "tariff-create", write: () => post(branch, x.table), grants: () => [grantY()], status: 400, reason: "invalid_price_table_reference" },
    { name: "tariff-update", write: () => call(branch, "PATCH", tariffUrl(x.tariff), { unit_price: 23 }), grants: () => [grantYard()], status: 403, reason: "branch_scope_forbidden" },
    {
      name: "table-create",
      write: () => call(branch, "POST", "/price-tables", {
        name: "Nova aguardando",
        branch_id: branchX,
        valid_from: "2027-01-01",
        scope: "PRIVATE_CONTRACT",
      }),
      grants: () => [grantYard()],
      status: 403,
      reason: "branch_scope_forbidden",
    },
    { name: "table-update", write: () => call(branch, "PATCH", tableUrl(x.table), { name: "Edição aguardando" }), grants: () => [grantY()], status: 404, reason: "not_found" },
    { name: "table-move", write: () => call(branch, "PATCH", tableUrl(x.table), { branch_id: branchY }), grants: () => [grantX()], status: 403, reason: "branch_scope_forbidden" },
  ];

  for (const scenario of cases) {
    test(`T-F02b-RACE-DB/${scenario.name}: a troca de concessão é aplicada antes de confirmar a escrita`, { timeout: 30_000 }, async () => {
      expect(await replace([grantX(), grantY()]), 200);
      const before = await snapshot();
      const hold = holdWrite("beforeResourceLockInTx");
      const pending = scenario.write();
      try {
        await hold.ready(pending);
        expect(await replace(scenario.grants()), 200);
      } finally {
        hold.release();
        await Promise.allSettled([pending]);
      }
      expect(await pending, scenario.status, scenario.reason);
      assert.deepEqual(await snapshot(), before);
    });
  }

  test("T-F02b-RACE-DB/ordem-inversa: a troca espera a gravação já autorizada sob a trava", { timeout: 30_000 }, async () => {
    expect(await replace([grantX()]), 200);
    const hold = holdWrite("afterScopeLockInTx");
    const pending = call(branch, "PATCH", tariffUrl(x.tariff), { unit_price: 24 }, 25_000);
    let replacement: Promise<Reply> | undefined;
    try {
      await hold.ready(pending);
      // A espera acompanha a própria troca: se ela terminar sem ter sido vista na trava, o caso falha na hora. O teto só
      // cobre uma troca lenta; ele cabe no limite do pedido, da transação e do caso.
      let settled = false;
      replacement = replace([grantYard()], 25_000);
      const markSettled = () => { settled = true; };
      void replacement.then(markSettled, markSettled);
      const deadline = performance.now() + 15_000;
      let waiting = false;
      while (!waiting && !settled && performance.now() < deadline) {
        const [row] = await h().admin.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND usename = ${h().role.roleName}
              AND wait_event_type = 'Lock' AND query LIKE '%recorte-patio-03r scope-replace%'
              AND cardinality(pg_blocking_pids(pid)) > 0
          ) AS waiting
        `;
        waiting = row?.waiting === true;
        if (!waiting) await pause(25);
      }
      assert.equal(waiting, true, settled
        ? "a substituição terminou com a gravação ainda aberta, sem esperar pela trava do usuário"
        : "a substituição chegou à trava do usuário e esperou");
    } finally {
      hold.release();
      await Promise.allSettled(replacement ? [pending, replacement] : [pending]);
    }
    expect(await pending, 200);
    expect(await replacement!, 200);
    assert.equal(Number((await h().admin.tariff.findUniqueOrThrow({ where: { id: x.tariff } })).unit_price), 24);
  });

  test("T-F02b-RACE-DB/table-moves-under-tariff: o PATCH usa a filial que a tabela tem sob a trava", { timeout: 30_000 }, async () => {
    expect(await replace([grantX()]), 200);
    const before = await snapshot();
    const hold = holdWrite("beforeResourceLockInTx");
    const pending = call(branch, "PATCH", tariffUrl(x.tariff), { unit_price: 25 });
    try {
      await hold.ready(pending);
      expect(await call(org, "PATCH", tableUrl(x.table), { branch_id: branchY }), 200);
    } finally {
      hold.release();
      await Promise.allSettled([pending]);
    }
    expect(await pending, 404, "not_found");
    const afterMove = await snapshot();
    assert.deepEqual(afterMove.tariffs, before.tariffs);
    assert.equal(afterMove.tables.find((table) => table.id === x.table)?.branch_id, branchY);
  });

  test("T-F02b-REG-DB: cobrança, orçamento e sobreposição usam as tarifas da organização", async () => {
    const [
      { RlsPrismaPriceTableRepository }, { RlsPrismaTariffRepository },
      { buildTariffMutationOverlapChecker, resolvePublishedPriceTableIdsScoped },
      { createPrismaApplicableTariffResolver }, { createRemovalTariffResolver },
    ] = await Promise.all([
      import("../src/modules/price-tables/price-table-prisma.repository.js"),
      import("../src/modules/tariffs/tariff-prisma.repository.js"),
      import("../src/modules/price-tables/price-table-resolution.js"),
      import("../src/modules/service-quotes/service-quote.service.js"),
      import("../src/modules/charging/charge-removal-tariff.js"),
    ]);
    const priceTables = new RlsPrismaPriceTableRepository(h().client);
    const tariffs = new RlsPrismaTariffRepository(h().client);
    const resolver = createRemovalTariffResolver(tariffs, (params) => resolvePublishedPriceTableIdsScoped(priceTables, params), () => {});
    const service = await h().admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "REG F02b", status: "active" } });
    const stored = await h().admin.tariff.create({
      data: {
        tenant_id: tenantId, price_table_id: y.table, service_catalog_id: service.id, unit_price: 51,
        currency: "BRL", origin: "manual", billing_mode: "UNIT", valid_from: new Date("2021-01-01"),
      },
    });
    expect(await call(yard, "GET", tariffUrl(stored.id)), 404, "not_found");
    const applicable = await resolver({ tenantId, branchId: branchY, date: new Date("2026-06-01"), serviceCatalogId: service.id });
    assert.equal(applicable?.id, stored.id);
    assert.equal((await (await createPrismaApplicableTariffResolver())(tenantId, service.id, undefined))?.id, stored.id);
    assert.equal(await buildTariffMutationOverlapChecker(priceTables, tariffs)({ tenantId, priceTableId: y.table }), true);
  });
}
