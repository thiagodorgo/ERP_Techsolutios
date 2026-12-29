// B-SEG-ROTAS-ESCOPO-PATIO (F1) — a planilha de custos do pátio (valor cobrado, dinheiro) respeita o pátio do ator,
// no PostgreSQL 16 REAL, sob papel efêmero NOSUPERUSER NOBYPASSRLS, com o app inteiro (`createApp`) no modo prisma e
// as escritas pela rota HTTP. Depois de toda resposta de recusa, um SELECT pelo cliente admin confere que nada mudou.
//
//   T-P01  · lista: o ator só do pátio A não vê a planilha do pátio B, nem com yard_id=B;
//   T-P02  · detalhe e itens da planilha de B: 404 igual ao de id aleatório e ao de outra organização;
//   T-P03  · PATCH do item de B (valor válido e inválido): 404 uniforme e o banco segue com 100.00;
//   T-P04  · POST de item na planilha de B (valor válido e inválido): 404 uniforme e a contagem não muda;
//   T-P05  · POST de planilha para o pátio B, (a) corpo válido e (b) vehicle_category inválida: 400
//            invalid_yard_reference igual ao de outra organização (o recorte vem ANTES da validação do corpo);
//   T-P06  · controle positivo: concessão ORGANIZATION e concessão BRANCH da filial seguem vendo e editando A e B;
//   T-P07  · fiação de produção: a fábrica que price-table.routes usa recusa a planilha de B ao ator só de A;
//   T-P09  · valor 0.290000001 (texto e número) no POST e no PATCH: 400 invalid_value e o banco sem mudança;
//   T-P10a · pátio revogado depois do pré-portão, nas 3 escritas: resposta uniforme e nada gravado;
//   T-P10b · a troca de concessões espera a escrita que já tomou a trava do ator (observado no catálogo, sem relógio).
//
// O papel efêmero vem do helper compartilhado `createEphemeralRole`; o corpo do teste não escreve catálogo de cluster.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, jwtFixtureActor, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json };

if (!connectionString) {
  test("B-SEG-ROTAS-ESCOPO-PATIO · F1 no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";
  let hooks: any;
  let scopeStore: any;

  const seed = {} as {
    tenantA: string; tenantB: string; branchF: string; yardA: string; yardB: string; yardZ: string;
    soA: string; org: string; filial: string; revogado: string; orgB: string;
    sheetA: string; sheetB: string; sheetZ: string; itemA: string; itemB: string; itemZ: string; itemRev: string;
  };

  after(async () => {
    hooks?.setYardPriceSheetScopeHooksForTests?.({});
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  const headers = (tenantId: string, userId: string): Record<string, string> => ({ "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" });
  const asA = () => headers(seed.tenantA, seed.soA);
  const call = (who: Record<string, string>, method: string, path: string, body?: Json): Promise<Reply> =>
    requestJson(baseUrl, `/api/v1${path}`, { method, headers: who, ...(body ? { body } : {}) }) as Promise<Reply>;

  /** Corpo da lista da planilha: `{ items, pagination: { total } }`. */
  const lista = (reply: Reply): { readonly ids: string[]; readonly total: number } => {
    const body = reply.body.data ?? reply.body;
    return { ids: (body.items as Json[]).map((sheet) => sheet.id as string), total: body.pagination.total as number };
  };
  const idDe = (reply: Reply): string => (reply.body.data ?? reply.body).id as string;

  async function valueOf(itemId: string): Promise<string> {
    const rows = (await admin.$queryRawUnsafe(`SELECT value::text AS v FROM yard_price_sheet_items WHERE id = $1::uuid`, itemId)) as Array<{ v: string }>;
    return rows[0]!.v;
  }
  async function itemCount(sheetId: string): Promise<number> {
    const rows = (await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM yard_price_sheet_items WHERE yard_price_sheet_id = $1::uuid`, sheetId)) as Array<{ n: number }>;
    return rows[0]!.n;
  }
  async function sheetCount(yardId: string): Promise<number> {
    const rows = (await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM yard_price_sheets WHERE yard_id = $1::uuid`, yardId)) as Array<{ n: number }>;
    return rows[0]!.n;
  }
  async function grant(tenantId: string, userId: string, scope: "ORGANIZATION" | "YARD" | "BRANCH", resourceId: string | null): Promise<void> {
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, branch_id, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $2::uuid, $2::uuid)`,
      tenantId, userId, scope, scope === "BRANCH" ? resourceId : null, scope === "YARD" ? resourceId : null,
    );
  }
  /** A troca de concessões do produto (a mesma do PUT /users/:id/access-scope), por outra conexão do papel. */
  function setRevogadoScopes(yardIds: readonly string[]): Promise<unknown> {
    return scopeStore.replace({
      tenantId: seed.tenantA,
      userId: seed.revogado,
      actorUserId: seed.org,
      actor: jwtFixtureActor(seed.tenantA, seed.org, ["manager"]),
      scopes: yardIds.map((yardId) => ({ scopeType: "YARD", resourceId: yardId })),
    });
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, duas organizações semeadas", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");

    (globalThis as { prisma?: unknown }).prisma = runtime;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, sheetService, scopeService] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/price-tables/yard-price-sheet.service.js"),
      import("../src/modules/core-saas/services/user-access-scope.service.js"),
    ]);
    hooks = await import("../src/modules/price-tables/yard-price-sheet-prisma.repository.js");
    sheetService.resetYardPriceSheetRuntimeForTests();
    scopeStore = new scopeService.PrismaUserAccessScopeStore(runtime);
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Planilha A ${tag}`, slug: `seg-planilha-a-${tag}`, status: "active", modules: [] } });
    const tenantB = await admin.tenant.create({ data: { name: `Planilha B ${tag}`, slug: `seg-planilha-b-${tag}`, status: "active", modules: [] } });
    seed.tenantA = tenantA.id;
    seed.tenantB = tenantB.id;
    const [{ id: branchF }] = (await admin.$queryRawUnsafe(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id`, tenantA.id, `Filial F ${tag}`, `F${tag.slice(0, 4)}`)) as Array<{ id: string }>;
    seed.branchF = branchF!;
    const otherBranch = await admin.branch.create({ data: { tenant_id: tenantB.id, name: `Filial Z ${tag}`, code: `Z${tag.slice(0, 4)}` } });
    const yard = (tenantId: string, name: string, branchId: string) =>
      admin.yard.create({ data: { tenant_id: tenantId, name, address: "Rua Sintética, 1", timezone: "America/Sao_Paulo", active: true, branch_id: branchId } });
    seed.yardA = (await yard(tenantA.id, "Pátio A", branchF!)).id;
    seed.yardB = (await yard(tenantA.id, "Pátio B", branchF!)).id;
    seed.yardZ = (await yard(tenantB.id, "Pátio Z", otherBranch.id)).id;

    const user = (tenantId: string, name: string) =>
      admin.user.create({ data: { tenant_id: tenantId, name, email: `${name.toLowerCase().replace(/\s+/g, "-")}-${tag}@planilha.test`, status: "active" } });
    seed.soA = (await user(tenantA.id, "So do patio A")).id;
    seed.org = (await user(tenantA.id, "Toda a organizacao")).id;
    seed.filial = (await user(tenantA.id, "Filial F")).id;
    seed.revogado = (await user(tenantA.id, "Revogado no meio")).id;
    seed.orgB = (await user(tenantB.id, "Organizacao B")).id;
    await grant(tenantA.id, seed.soA, "YARD", seed.yardA);
    await grant(tenantA.id, seed.org, "ORGANIZATION", null);
    await grant(tenantA.id, seed.filial, "BRANCH", branchF!);
    await grant(tenantA.id, seed.revogado, "YARD", seed.yardA);
    await grant(tenantB.id, seed.orgB, "ORGANIZATION", null);

    const sheet = (tenantId: string, yardId: string) =>
      admin.yardPriceSheet.create({ data: { tenant_id: tenantId, yard_id: yardId, vehicle_category: "CAR" } });
    const item = (tenantId: string, sheetId: string, name: string) =>
      admin.yardPriceSheetItem.create({ data: { tenant_id: tenantId, yard_price_sheet_id: sheetId, name, pricing_mode: "VALUE", value: "100.00" } });
    seed.sheetA = (await sheet(tenantA.id, seed.yardA)).id;
    seed.sheetB = (await sheet(tenantA.id, seed.yardB)).id;
    seed.sheetZ = (await sheet(tenantB.id, seed.yardZ)).id;
    seed.itemA = (await item(tenantA.id, seed.sheetA, "Diaria")).id;
    seed.itemB = (await item(tenantA.id, seed.sheetB, "Diaria")).id;
    seed.itemZ = (await item(tenantB.id, seed.sheetZ, "Diaria")).id;
    seed.itemRev = (await item(tenantA.id, seed.sheetA, "Remocao")).id;
  });

  test("SEG-ROTAS P01 · lista: ator só do pátio A não vê a planilha do pátio B, nem com yard_id=B (papel sem BYPASSRLS)", async () => {
    const outraOrganizacao = await call(headers(seed.tenantB, seed.orgB), "GET", `/price-tables/yard-sheets?yard_id=${seed.yardB}`);
    assert.equal(outraOrganizacao.status, 200);
    const filtrada = await call(asA(), "GET", `/price-tables/yard-sheets?yard_id=${seed.yardB}`);
    assert.equal(filtrada.status, 200, JSON.stringify(filtrada.body));
    assert.equal(lista(filtrada).total, lista(outraOrganizacao).total, "total da lista com yard_id=B igual ao de outra organização");
    assert.equal(lista(filtrada).total, 0, "total da lista com yard_id=B igual a 0");

    const inteira = await call(asA(), "GET", "/price-tables/yard-sheets");
    assert.equal(inteira.status, 200);
    assert.deepEqual(lista(inteira).ids, [seed.sheetA], "a lista do ator só de A traz só a planilha de A");
    assert.equal(lista(inteira).total, 1);
  });

  test("SEG-ROTAS P02 · pela rota HTTP: detalhe e itens da planilha do pátio B dão 404 igual ao de id aleatório e ao de outra organização", async () => {
    for (const suffix of ["", "/items"]) {
      const alheio = await call(asA(), "GET", `/price-tables/yard-sheets/${seed.sheetB}${suffix}`);
      const aleatorio = await call(asA(), "GET", `/price-tables/yard-sheets/${randomUUID()}${suffix}`);
      const outraOrganizacao = await call(asA(), "GET", `/price-tables/yard-sheets/${seed.sheetZ}${suffix}`);
      assert.equal(aleatorio.status, 404);
      assert.equal(alheio.status, 404, `GET${suffix} da planilha de B: ${JSON.stringify(alheio.body)}`);
      assert.deepEqual(alheio.body, aleatorio.body, `corpo do GET${suffix} da planilha B igual ao do id aleatório`);
      assert.deepEqual(outraOrganizacao.body, aleatorio.body, `corpo do GET${suffix} de outra organização igual ao do id aleatório`);
    }
    const propria = await call(asA(), "GET", `/price-tables/yard-sheets/${seed.sheetA}`);
    assert.equal(propria.status, 200, "o ator lê a planilha do próprio pátio");
  });

  test("SEG-ROTAS P03 · pela rota HTTP: PATCH do item do pátio B (valor válido e valor inválido) dá 404 uniforme e o SELECT lê 100.00", async () => {
    for (const value of ["999.00", "abc"]) {
      const alheio = await call(asA(), "PATCH", `/price-tables/yard-sheet-items/${seed.itemB}`, { value });
      const aleatorio = await call(asA(), "PATCH", `/price-tables/yard-sheet-items/${randomUUID()}`, { value: "999.00" });
      const outraOrganizacao = await call(asA(), "PATCH", `/price-tables/yard-sheet-items/${seed.itemZ}`, { value });
      assert.equal(alheio.status, 404, `status 404 no PATCH do item de B com valor ${value}: ${JSON.stringify(alheio.body)}`);
      assert.deepEqual(alheio.body, aleatorio.body, `corpo do PATCH do item de B (${value}) igual ao do id aleatório`);
      assert.deepEqual(outraOrganizacao.body, aleatorio.body);
    }
    assert.equal(await valueOf(seed.itemB), "100.00", "o valor do item de B segue 100.00 no banco");
    assert.equal(await valueOf(seed.itemZ), "100.00");
  });

  test("SEG-ROTAS P04 · pela rota HTTP: POST de item na planilha do pátio B (valor válido e inválido) dá 404 uniforme e a contagem no banco não muda", async () => {
    const antes = await itemCount(seed.sheetB);
    for (const value of ["10.00", "abc"]) {
      const body = { name: `Item ${value}`, pricing_mode: "VALUE", value };
      const alheio = await call(asA(), "POST", `/price-tables/yard-sheets/${seed.sheetB}/items`, body);
      const aleatorio = await call(asA(), "POST", `/price-tables/yard-sheets/${randomUUID()}/items`, { ...body, value: "10.00" });
      const outraOrganizacao = await call(asA(), "POST", `/price-tables/yard-sheets/${seed.sheetZ}/items`, body);
      assert.equal(alheio.status, 404, `status 404 no POST de item em B com valor ${value}: ${JSON.stringify(alheio.body)}`);
      assert.deepEqual(alheio.body, aleatorio.body, `corpo do POST de item em B (${value}) igual ao do id aleatório`);
      assert.deepEqual(outraOrganizacao.body, aleatorio.body);
    }
    assert.equal(await itemCount(seed.sheetB), antes, "a contagem de itens da planilha de B não muda");
  });

  test("SEG-ROTAS P05 · pela rota HTTP: POST de planilha para o pátio B dá 400 invalid_yard_reference igual ao de outra organização, (a) com corpo válido e (b) com vehicle_category CAT-INVALIDA, e a contagem no banco não muda", async () => {
    const antes = await sheetCount(seed.yardB);
    for (const [caso, vehicleCategory] of [["(a)", "MOTO"], ["(b)", "CAT-INVALIDA"]] as const) {
      const alheio = await call(asA(), "POST", "/price-tables/yard-sheets", { yard_id: seed.yardB, vehicle_category: vehicleCategory });
      const outraOrganizacao = await call(asA(), "POST", "/price-tables/yard-sheets", { yard_id: seed.yardZ, vehicle_category: vehicleCategory });
      const aleatorio = await call(asA(), "POST", "/price-tables/yard-sheets", { yard_id: randomUUID(), vehicle_category: vehicleCategory });
      assert.equal(alheio.status, 400, `${caso} status: ${JSON.stringify(alheio.body)}`);
      assert.equal(alheio.body.error?.reason, "invalid_yard_reference", `${caso} reason invalid_yard_reference no pátio B`);
      assert.deepEqual(alheio.body, outraOrganizacao.body, `${caso} corpo igual ao do pátio de outra organização`);
      assert.deepEqual(alheio.body, aleatorio.body, `${caso} corpo igual ao do pátio de id aleatório`);
    }
    assert.equal(await sheetCount(seed.yardB), antes, "a contagem de planilhas do pátio B não muda");
  });

  test("SEG-ROTAS P06 · controle positivo: concessão ORGANIZATION e concessão BRANCH da filial seguem vendo e editando A e B", async () => {
    for (const [quem, userId] of [["ORGANIZATION", seed.org], ["BRANCH", seed.filial]] as const) {
      const who = headers(seed.tenantA, userId);
      const listaResp = await call(who, "GET", "/price-tables/yard-sheets");
      const ids = lista(listaResp).ids;
      assert.ok(ids.includes(seed.sheetA) && ids.includes(seed.sheetB), `${quem}: a lista traz as planilhas de A e de B`);
      for (const [patio, sheetId, yardId] of [["A", seed.sheetA, seed.yardA], ["B", seed.sheetB, seed.yardB]] as const) {
        const detalhe = await call(who, "GET", `/price-tables/yard-sheets/${sheetId}`);
        assert.equal(detalhe.status, 200, `${quem} lê a planilha de ${patio} com 200`);
        const criado = await call(who, "POST", `/price-tables/yard-sheets/${sheetId}/items`, { name: `Pos ${quem} ${patio}`, pricing_mode: "VALUE", value: "20.00" });
        assert.equal(criado.status, 201, `${quem} cria item na planilha de ${patio}: ${JSON.stringify(criado.body)}`);
        const editado = await call(who, "PATCH", `/price-tables/yard-sheet-items/${idDe(criado)}`, { value: "21.50" });
        assert.equal(editado.status, 200, `${quem} edita item na planilha de ${patio}`);
        assert.equal(await valueOf(idDe(criado)), "21.50");
        const nova = await call(who, "POST", "/price-tables/yard-sheets", { yard_id: yardId, vehicle_category: `POS_${quem}` });
        assert.equal(nova.status, 201, `${quem} cria planilha no pátio ${patio}: ${JSON.stringify(nova.body)}`);
      }
    }
  });

  test("SEG-ROTAS P07 · fiação de produção: createDefaultYardPriceSheetService (a fábrica que price-table.routes usa) recusa a planilha do pátio B ao ator só do pátio A e não grava", async () => {
    const { createDefaultYardPriceSheetService } = await import("../src/modules/price-tables/yard-price-sheet.service.js");
    const service = await createDefaultYardPriceSheetService();
    const atorA = { tenantId: seed.tenantA, userId: seed.soA, roles: ["manager"] as never[], permissions: ["price_tables:read", "price_tables:update"] as never[] };
    const notFound = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
    await assert.rejects(service.getSheet(atorA, seed.sheetB), notFound, "getSheet(atorA, planilhaB) rejeita com 404");
    await assert.rejects(service.updateItem(atorA, seed.itemB, { value: "999.00" }), notFound, "updateItem(atorA, itemB) rejeita com 404");
    assert.equal(await valueOf(seed.itemB), "100.00", "o SELECT lê 100.00");
  });

  test("SEG-ROTAS P09 · pela rota HTTP: valor 0.290000001 (texto e número) no POST e no PATCH do pátio do ator dá 400 invalid_value e o banco não muda", async () => {
    const itensAntes = await itemCount(seed.sheetA);
    for (const value of ["0.290000001", 0.290000001]) {
      const post = await call(asA(), "POST", `/price-tables/yard-sheets/${seed.sheetA}/items`, { name: `Precisao ${typeof value}`, pricing_mode: "VALUE", value });
      assert.equal(post.status, 400, `POST com ${typeof value} 0.290000001: ${JSON.stringify(post.body)}`);
      assert.equal(post.body.error?.reason, "invalid_value");
      const patch = await call(asA(), "PATCH", `/price-tables/yard-sheet-items/${seed.itemA}`, { value });
      assert.equal(patch.status, 400, `PATCH com ${typeof value} 0.290000001: ${JSON.stringify(patch.body)}`);
      assert.equal(patch.body.error?.reason, "invalid_value");
    }
    assert.equal(await itemCount(seed.sheetA), itensAntes, "nenhum item criado");
    assert.equal(await valueOf(seed.itemA), "100.00", "o valor do item de A segue 100.00");
  });

  test("SEG-ROTAS P10a · pela rota HTTP: pátio revogado depois do pré-portão, nas 3 escritas, dá a resposta uniforme e o banco lê 100.00 e as mesmas contagens", async () => {
    const revoga = async (actor: { userId: string }) => {
      if (actor.userId === seed.revogado) await setRevogadoScopes([]);
    };
    const asRev = headers(seed.tenantA, seed.revogado);
    const escritas: ReadonlyArray<{ readonly label: string; readonly run: () => Promise<Reply>; readonly uniform: () => Promise<Reply> }> = [
      {
        label: "PATCH do item",
        run: () => call(asRev, "PATCH", `/price-tables/yard-sheet-items/${seed.itemRev}`, { value: "777.00" }),
        uniform: () => call(asRev, "PATCH", `/price-tables/yard-sheet-items/${randomUUID()}`, { value: "777.00" }),
      },
      {
        label: "POST de item",
        run: () => call(asRev, "POST", `/price-tables/yard-sheets/${seed.sheetA}/items`, { name: "Revogado", pricing_mode: "VALUE", value: "5.00" }),
        uniform: () => call(asRev, "POST", `/price-tables/yard-sheets/${randomUUID()}/items`, { name: "Revogado", pricing_mode: "VALUE", value: "5.00" }),
      },
      {
        label: "POST de planilha",
        run: () => call(asRev, "POST", "/price-tables/yard-sheets", { yard_id: seed.yardA, vehicle_category: "REVOGADO" }),
        uniform: () => call(asRev, "POST", "/price-tables/yard-sheets", { yard_id: randomUUID(), vehicle_category: "REVOGADO" }),
      },
    ];
    try {
      for (const escrita of escritas) {
        await setRevogadoScopes([seed.yardA]);
        const itensAntes = await itemCount(seed.sheetA);
        const planilhasAntes = await sheetCount(seed.yardA);
        hooks.setYardPriceSheetScopeHooksForTests({ beforeScopeLockInTx: revoga });
        const reply = await escrita.run();
        hooks.setYardPriceSheetScopeHooksForTests({});
        const uniforme = await escrita.uniform();
        assert.equal(reply.status, uniforme.status, `status do ${escrita.label} com revogação depois do pré-portão: ${JSON.stringify(reply.body)}`);
        assert.deepEqual(reply.body, uniforme.body, `corpo do ${escrita.label} igual à resposta uniforme`);
        assert.equal(await valueOf(seed.itemRev), "100.00", `${escrita.label}: SELECT 100.00`);
        assert.equal(await itemCount(seed.sheetA), itensAntes, `${escrita.label}: contagem de itens igual`);
        assert.equal(await sheetCount(seed.yardA), planilhasAntes, `${escrita.label}: contagem de planilhas igual`);
      }
    } finally {
      hooks.setYardPriceSheetScopeHooksForTests({});
      await setRevogadoScopes([seed.yardA]);
    }
  });

  test("SEG-ROTAS P10b · a troca de concessões espera a escrita que já tomou a trava do ator", async () => {
    await setRevogadoScopes([seed.yardA]);
    let hit!: () => void;
    const reached = new Promise<void>((resolve) => { hit = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    hooks.setYardPriceSheetScopeHooksForTests({
      afterScopeLockInTx: async (actor: { userId: string }) => {
        if (actor.userId !== seed.revogado) return;
        hit();
        await released;
      },
    });
    try {
      const pending = call(headers(seed.tenantA, seed.revogado), "PATCH", `/price-tables/yard-sheet-items/${seed.itemRev}`, { value: "150.00" });
      const first = await Promise.race([reached.then(() => "trava"), pending.then((reply) => `resposta ${reply.status} ${JSON.stringify(reply.body)}`)]);
      assert.equal(first, "trava", "a escrita chegou à trava do ator antes de responder");

      let replaced = false;
      const revocation = setRevogadoScopes([]).then(() => { replaced = true; });
      // A troca tem de ficar ESPERANDO a trava do ator (pg_locks não concedido no processo da troca), sem relógio.
      let waiting = false;
      for (let round = 0; round < 500 && !waiting; round += 1) {
        assert.equal(replaced, false, "a revogação confirmou com a escrita aberta (não esperou a trava do ator)");
        const rows = (await admin.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND a.query LIKE '%recorte-patio-03r scope-replace%'`,
        )) as Array<{ n: number }>;
        waiting = rows[0]!.n > 0;
        if (!waiting) await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(waiting, true, "pg_locks com granted = false no processo da troca de concessões enquanto o gancho segura a escrita");
      assert.equal(replaced, false);
      release();
      const reply = await pending;
      await revocation;
      assert.equal(reply.status, 200, `a escrita decidiu com a concessão anterior: ${JSON.stringify(reply.body)}`);
      assert.equal(await valueOf(seed.itemRev), "150.00", "o banco lê 150.00: escrita, depois revogação");
      assert.equal(replaced, true);
      hooks.setYardPriceSheetScopeHooksForTests({});
      const depois = await call(headers(seed.tenantA, seed.revogado), "PATCH", `/price-tables/yard-sheet-items/${seed.itemRev}`, { value: "160.00" });
      assert.equal(depois.status, 404, "depois da revogação, a próxima escrita é recusada");
      assert.equal(await valueOf(seed.itemRev), "150.00");
    } finally {
      release();
      hooks.setYardPriceSheetScopeHooksForTests({});
      await setRevogadoScopes([seed.yardA]);
      await admin.$executeRawUnsafe(`UPDATE yard_price_sheet_items SET value = 100.00 WHERE id = $1::uuid`, seed.itemRev);
    }
  });
}
