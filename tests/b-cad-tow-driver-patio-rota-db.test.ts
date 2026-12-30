import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (correção) — guincheiro por pátio, pela ROTA, com sessão real e Postgres sob
// papel sem superusuário e sem bypass de RLS. Um prestador atende os pátios A e B: quem é de um pátio
// só vê (lista e detalhe) os guincheiros dele; de outro pátio ou sem pátio responde como inexistente;
// quem vê a empresa inteira vê todos. Também: gravação com pátio conferido, reuso do vínculo fora do
// alcance e a conta `organizationWide` de `GET /me`.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;

if (!connectionString) {
  test("guincheiro por pátio pela rota exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let org = "";
  let patioA = "";
  let patioB = "";
  let prestador = "";
  const guincheiro: Record<"a" | "b" | "semPatio", string> = { a: "", b: "", semPatio: "" };
  let deA: Record<string, string> = {};
  let amplo: Record<string, string> = {};
  let adminSemAlcance: Record<string, string> = {};
  let deAUserId = "";
  let updateQueries: string[] | undefined;

  async function chamar(headers: Record<string, string>, metodo: string, caminho: string, corpo?: Json) {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...headers, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: (texto ? JSON.parse(texto) : {}) as Json };
  }

  async function pessoa(nome: string, papel: string, alcance?: { tipo: "ORGANIZATION" } | { tipo: "YARD"; patio: string }) {
    const admin = h!.admin;
    const novo = await novoUsuario(h!, org, nome, papel);
    const role = (await admin.role.findFirst({ where: { tenant_id: org, key: papel } }))!;
    for (const chave of ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"]) {
      const permission = await ensurePermission(admin, chave);
      await admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
    if (alcance) {
      await admin.userAccessScope.create({
        data: {
          tenant_id: org, user_id: novo.userId, scope_type: alcance.tipo, created_by: novo.userId, updated_by: novo.userId,
          ...(alcance.tipo === "YARD" ? { yard_id: alcance.patio } : {}),
        },
      });
    }
    const sessao = await entrar(h!, { tenantId: org, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
  }

  before(async () => {
    const [{ PrismaClient }, { createPgAdapter }] = await Promise.all([
      import("@prisma/client"), import("../src/database/pg-connection.js"),
    ]);
    h = await montarSessaoReal(connectionString!, {
      criarCliente: (url) => {
        const client = new PrismaClient({ adapter: createPgAdapter(url), log: [{ emit: "event", level: "query" }] });
        client.$on("query", ({ query }) => updateQueries?.push(query.replace(/\s+/g, " ").trim()));
        return client;
      },
    });
    const admin = h.admin;
    ({ tenantId: org } = await novaOrganizacao(h, "guinch-patio"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    const filial = await admin.branch.create({ data: { tenant_id: org, name: "Filial", code: `F-${randomUUID().slice(0, 8)}` } });
    patioA = (await admin.yard.create({ data: { tenant_id: org, branch_id: filial.id, name: "Pátio A", address: "Endereço sintético" } })).id;
    patioB = (await admin.yard.create({ data: { tenant_id: org, branch_id: filial.id, name: "Pátio B", address: "Endereço sintético" } })).id;

    const a = await pessoa("de-patio-a", "manager", { tipo: "YARD", patio: patioA });
    deA = a.headers;
    deAUserId = a.userId;
    amplo = (await pessoa("amplo", "manager", { tipo: "ORGANIZATION" })).headers;
    adminSemAlcance = (await pessoa("admin", "tenant_admin")).headers;

    prestador = (await admin.supplier.create({ data: { tenant_id: org, name: "Prestador dos dois pátios" } })).id;
    for (const yard_id of [patioA, patioB]) {
      await admin.supplierAccessScope.create({
        data: { tenant_id: org, supplier_id: prestador, scope_type: "YARD", yard_id, created_by: deAUserId, updated_by: deAUserId },
      });
    }
    for (const [chave, nome, yard_id] of [["a", "Guincheiro A", patioA], ["b", "Guincheiro B", patioB], ["semPatio", "Guincheiro sem pátio", null]] as const) {
      guincheiro[chave] = (await admin.towDriver.create({ data: { tenant_id: org, supplier_id: prestador, full_name: nome, yard_id } })).id;
    }
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  const nomes = (corpo: Json): string[] => (corpo.items as Json[]).map((item) => item.fullName as string).sort();

  test("GET: quem é de um pátio só vê os guincheiros dele; outro pátio e sem pátio são 404", async () => {
    const lista = await chamar(deA, "GET", "/tow-drivers?limit=100");
    assert.equal(lista.status, 200);
    assert.deepEqual(nomes(lista.corpo), ["Guincheiro A"]);
    assert.equal((await chamar(deA, "GET", `/tow-drivers/${guincheiro.a}`)).status, 200);
    assert.equal((await chamar(deA, "GET", `/tow-drivers/${guincheiro.b}`)).status, 404);
    assert.equal((await chamar(deA, "GET", `/tow-drivers/${guincheiro.semPatio}`)).status, 404);
  });

  test("GET: quem vê a empresa inteira vê todos; /me diz quem vê", async () => {
    const lista = await chamar(amplo, "GET", "/tow-drivers?limit=100");
    assert.deepEqual(nomes(lista.corpo), ["Guincheiro A", "Guincheiro B", "Guincheiro sem pátio"]);
    assert.equal((await chamar(amplo, "GET", `/tow-drivers/${guincheiro.b}`)).status, 200);
    const meAdmin = await chamar(adminSemAlcance, "GET", "/me");
    assert.equal(meAdmin.corpo.data.accessScope.organizationWide, true, "administrador sem alcance gravado vale como empresa inteira");
    const meA = await chamar(deA, "GET", "/me");
    assert.equal(meA.corpo.data.accessScope.organizationWide, false);
  });

  test("escrita: quem é de um pátio é recusado; quem vê tudo cria, edita e não grava pátio inexistente", async () => {
    const corpo = { fullName: "Guincheiro Novo", supplierId: prestador, yardId: patioA };
    const recusado = await chamar(deA, "POST", "/tow-drivers", corpo);
    assert.equal(recusado.status, 403);
    assert.equal((await chamar(deA, "PATCH", `/tow-drivers/${guincheiro.a}`, { fullName: "Outro" })).status, 403);

    const criado = await chamar(amplo, "POST", "/tow-drivers", corpo);
    assert.equal(criado.status, 201, JSON.stringify(criado.corpo));
    const id = criado.corpo.data.id as string;

    const semPatio = await chamar(amplo, "PATCH", `/tow-drivers/${id}`, { yardId: randomUUID() });
    assert.equal(semPatio.status, 404);
    assert.equal(semPatio.corpo.error.reason, "yard_not_found");
    const movido = await chamar(amplo, "PATCH", `/tow-drivers/${id}`, { yardId: patioB });
    assert.equal(movido.status, 200);
    assert.equal((await h!.admin.towDriver.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org, id } } })).yard_id, patioB);
    assert.equal((await chamar(deA, "GET", `/tow-drivers/${id}`)).status, 404, "movido para o pátio B, sai do alcance do pátio A");
  });

  test("from-user (sem filial) exige a organização: o pátio A é recusado no portão de filial", async () => {
    const { TowDriverService } = await import("../src/modules/tow-drivers/tow-driver.service.js");
    const { RlsPrismaTowDriverRepository } = await import("../src/modules/tow-drivers/tow-driver-prisma.repository.js");
    const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
    const { RlsYardBranchReader } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
    const admin = h!.admin;
    const vinculado = await novoUsuario(h!, org, "vinculado", "manager");
    await admin.towDriver.create({ data: { tenant_id: org, supplier_id: prestador, user_id: vinculado.userId, full_name: "Vinculado em B", yard_id: patioB } });
    const service = new TowDriverService(new RlsPrismaTowDriverRepository(h!.client), undefined, undefined, undefined, new RlsUserAccessScopeRepository(h!.client), new RlsYardBranchReader(h!.client));
    await assert.rejects(
      () => service.linkUserToDriver(
        { tenantId: org, userId: deAUserId, roles: ["manager"], permissions: ["tow_drivers:create"] },
        { userId: vinculado.userId, fullName: "Vinculado em B", supplierId: prestador, yardId: patioA },
      ),
      (error: any) => error.statusCode === 403 && error.reason === "branch_scope_forbidden",
    );
  });

  test("P-VOTOS-2512-6: o repositório confere o pátio informado antes de gravar o PATCH", async () => {
    const { RlsPrismaTowDriverRepository } = await import("../src/modules/tow-drivers/tow-driver-prisma.repository.js");
    const { TowDriverError } = await import("../src/modules/tow-drivers/tow-driver.types.js");
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const { admin, client } = h!;
    const actor = await novoUsuario(h!, org, "gestor-filial", "manager");
    const { branch_id: filial } = await admin.yard.findUniqueOrThrow({ where: { id: patioA }, select: { branch_id: true } });
    assert.ok(filial);
    await admin.userAccessScope.create({
      data: { tenant_id: org, user_id: actor.userId, scope_type: "BRANCH", branch_id: filial, created_by: actor.userId, updated_by: actor.userId },
    });
    const outraFilial = await insertFilialSql(admin, org);
    const outroPatio = await admin.yard.create({
      data: { tenant_id: org, branch_id: outraFilial, name: "Pátio da segunda filial", address: "Endereço sintético" },
    });
    const { id: driverId } = await admin.towDriver.create({
      data: { tenant_id: org, branch_id: filial, supplier_id: prestador, full_name: "Guincheiro da primeira filial", yard_id: patioA },
    });
    const repository = new RlsPrismaTowDriverRepository(client);
    const input = { tenantId: org, driverId, updatedBy: actor.userId };
    const queries: string[] = [];
    updateQueries = queries;
    try {
      const nominal = await repository.update({ ...input, yardId: patioA, fullName: "Nome confirmado" });
      assert.equal(nominal?.fullName, "Nome confirmado");
    } finally {
      updateQueries = undefined;
    }
    assert.deepEqual(queries.filter((query) => query.startsWith("SELECT id FROM tow_drivers")), [
      "SELECT id FROM tow_drivers WHERE tenant_id = $1::uuid AND id = $2::uuid AND yard_id IS NOT DISTINCT FROM $3::uuid FOR UPDATE",
    ], "a escrita deve travar a linha ainda no pátio lido");


    const persisted = () => admin.towDriver.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org, id: driverId } } });
    const before = await persisted();
    await assert.rejects(
      () => repository.update({ ...input, yardId: outroPatio.id, fullName: "Nome que seria gravado" }),
      (error: unknown) => error instanceof TowDriverError && error.statusCode === 404 && error.reason === "yard_not_found",
    );
    assert.deepEqual(await persisted(), before, "a recusa não altera nenhum campo do guincheiro");
  });
}
