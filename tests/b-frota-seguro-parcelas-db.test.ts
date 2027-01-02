import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// clseguro-2812 · B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — variante PostgreSQL.
// RODA SÓ NO GITHUB (CI com DATABASE_URL); local sem Postgres o arquivo pula inteiro, sem falhar.
// O que só o banco real prova:
//  1) soma EXATA em centavos com Decimal(12,2) de verdade e uma conta por parcela (source_installment);
//  2) "UMA VEZ SÓ" sob duas requisições SIMULTÂNEAS — o índice parcial por parcela
//     (financial_titles_source_installment_active_key) fecha a corrida com 409, e a porta única
//     (NULL) continua fechada por financial_titles_source_single_active_key;
//  3) parcela PAGA não muda e cancelar o seguro retira só as não pagas (soft-delete real);
//  4) mês fechado recusa sem gravar NADA (transação de verdade, zero linhas);
//  5) isolamento: locatário vizinho não vê nem toca a agenda do outro (RLS).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";
import { deriveCompetencia } from "../src/config/business-time.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const databaseUrl = process.env.DATABASE_URL;
const SEGURO = [
  "insurance_policies:read", "insurance_policies:update", "screen:fleet.insurance",
  "financial_titles:create", "financial_titles:read", "financial_titles:update",
] as const;
type Actor = { userId: string; token: string };

if (!databaseUrl) {
  test("B-FROTA-INTERLIGADA F4-SEGURO-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl: string;
  const tenants: string[] = [];

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(databaseUrl);
    role = await createEphemeralRole(admin, databaseUrl);

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const { env } = await import("../src/config/env.js");
    (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    const [{ createApp }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  after(async () => {
    try {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      if (!admin) return;
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      for (const tenantId of tenants) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
          await sweepTenant(tx, tenantId, []);
        }, { timeout: 60_000 });
      }
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin?.$disconnect();
        delete (globalThis as { prisma?: unknown }).prisma;
      }
    }
  });

  async function seedTenant(modules: string[] = ["vehicles", "finance"]) {
    const slug = `seg-parc-${randomUUID()}`;
    const tenant = await admin.tenant.create({ data: { name: slug, slug, modules } });
    const tenantId = tenant.id;
    tenants.push(tenantId);
    const operatorRole = await admin.role.create({
      data: { tenant_id: tenantId, key: "tenant_admin", name: "Administração", scope: "tenant" },
    });
    const vehicle = await admin.vehicle.create({
      data: { tenant_id: tenantId, plate: `TST${slug.slice(-6).toUpperCase()}`, model: "Viatura de teste" },
    });

    async function seedActor(name: string, permissions: readonly Permission[]): Promise<Actor> {
      const { signAccessToken } = await import("../src/modules/auth/index.js");
      const email = `${randomUUID()}@example.invalid`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name, email, status: "active" } });
      await admin.userRoleAssignment.create({
        data: { tenant_id: tenantId, user_id: user.id, role_id: operatorRole.id },
      });
      for (const key of permissions) {
        const permission = await ensurePermission(admin, key);
        await admin.userPermissionGrant.create({
          data: {
            tenant_id: tenantId, user_id: user.id, permission_id: permission.id, effect: "allow",
            starts_at: new Date(Date.now() - 60_000), expires_at: new Date(Date.now() + 86_400_000),
            reason: "Fixture seguro parcelas", created_by: user.id, updated_by: user.id,
          },
        });
      }
      return {
        userId: user.id,
        token: await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["tenant_admin"] }),
      };
    }

    const author = await seedActor("Autor", SEGURO);
    await concederOrganizacao(admin, tenantId, author.userId);
    return { tenantId, vehicle, author, seedActor };
  }

  function call(actor: Actor, path: string, method = "GET", body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function json(expectedStatus: number, pending: Promise<Response>) {
    const response = await pending;
    const text = await response.text();
    assert.equal(response.status, expectedStatus, `${response.url}: ${text}`);
    return JSON.parse(text);
  }

  async function criarApolice(tenantId: string, vehicleId: string, valor: number, inicio: Date) {
    return admin.insurancePolicy.create({
      data: {
        tenant_id: tenantId,
        vehicle_id: vehicleId,
        seguradora: "Seguradora sintética",
        numero_apolice: `AP-${randomUUID().slice(0, 8).toUpperCase()}`,
        vigencia_inicio: inicio,
        vigencia_fim: new Date(inicio.getTime() + 365 * 86_400_000),
        valor,
        status: "vigente",
        is_active: true,
      },
    });
  }

  const agendaAtiva = async (tenantId: string, apoliceId: string) => admin.financialTitle.findMany({
    where: { tenant_id: tenantId, source_type: "insurance_policy", source_id: apoliceId, deleted_at: null },
    orderBy: { source_installment: "asc" },
  });
  const centavos = (valor: { toString(): string }) => Math.round(Number(valor) * 100);
  const dia = (data: Date) => data.toISOString().slice(0, 10);
  const schedulePath = (id: string) => `/insurance-policies/${id}/payable/installments`;

  test("T-F4-SEGURO-db 1 — R$ 1.000,00 em 3: centavos exatos, uma conta por parcela, UMA VEZ SÓ sob corrida", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const inicio = new Date("2026-12-10T12:00:00Z");
    const apolice = await criarApolice(tenantId, vehicle.id, 1000, inicio);

    const preview = await json(200, call(author, `${schedulePath(apolice.id)}/preview?first_due_date=2027-01-31&installment_count=3`));
    assert.deepEqual(preview.data.installments.map((i: { amount: number }) => i.amount), [333.34, 333.33, 333.33]);

    // Duas requisições SIMULTÂNEAS: o índice parcial por parcela decide — uma grava, a outra leva 409.
    const corpo = { first_due_date: "2027-01-31", installment_count: 3 };
    const [ra, rb] = await Promise.all([
      call(author, schedulePath(apolice.id), "POST", corpo),
      call(author, schedulePath(apolice.id), "POST", corpo),
    ]);
    const statuses = [ra.status, rb.status].sort((x, y) => x - y);
    assert.deepEqual(statuses, [201, 409], "exatamente uma grava; a concorrente é recusada");
    const recusada = ra.status === 409 ? ra : rb;
    assert.equal((await recusada.json()).error.reason, "source_already_launched");

    const titulos = await agendaAtiva(tenantId, apolice.id);
    assert.equal(titulos.length, 3, "nem a corrida duplicou parcela");
    assert.deepEqual(titulos.map((t) => t.source_installment), [1, 2, 3]);
    assert.deepEqual(titulos.map((t) => centavos(t.amount)), [33334, 33333, 33333], "resíduo na 1ª (convenção do seguro)");
    assert.equal(titulos.reduce((soma, t) => soma + centavos(t.amount), 0), 100_000, "soma = prêmio, em centavos");
    assert.deepEqual(titulos.map((t) => dia(t.due_date!)), ["2027-01-31", "2027-02-28", "2027-03-31"], "31 cai no fim de mês curto");
    assert.deepEqual(titulos.map((t) => t.status), ["open", "open", "open"]);
    assert.ok(titulos.every((t) => t.direction === "payable" && t.competencia === deriveCompetencia(inicio)));
    assert.ok(titulos.every((t) => /parcela 0[123]\/03/.test(t.description)), "descrição identifica a parcela");

    // Prova no metal: o índice por parcela barra duplicata ativa da MESMA parcela...
    const clone = (installment: string) => admin.$executeRawUnsafe(
      `INSERT INTO financial_titles
         (tenant_id, direction, party_type, party_name, description, amount, issue_date, due_date, status,
          competencia, source_type, source_id, source_installment, created_by, updated_by)
       SELECT tenant_id, direction, party_type, party_name, description, amount, issue_date, due_date, status,
              competencia, source_type, source_id, ${installment}, created_by, updated_by
         FROM financial_titles WHERE id = $1`,
      titulos[0]!.id,
    );
    // O SQL cru do Prisma traz o código e o índice na mensagem, não em `code`/`constraint` como o `pg` puro.
    const barradaPor = (indice: string) => (e: Error) => e.message.includes("`23505`") && e.message.includes(`"${indice}"`);
    await assert.rejects(clone("1"), barradaPor("financial_titles_source_installment_active_key"));
    // ...e a porta única (NULL) continua fechada pela segunda metade do par de índices.
    await clone("NULL");
    await assert.rejects(clone("NULL"), barradaPor("financial_titles_source_single_active_key"));
    await admin.$executeRawUnsafe(
      `DELETE FROM financial_titles WHERE source_id = $1 AND source_installment IS NULL`, apolice.id);
    assert.equal((await agendaAtiva(tenantId, apolice.id)).length, 3);

    // Nova tentativa pela API, agora sequencial: 409 sem gravar nada.
    const deNovo = await json(409, call(author, schedulePath(apolice.id), "POST", corpo));
    assert.equal(deNovo.error.reason, "source_already_launched");
    assert.equal((await agendaAtiva(tenantId, apolice.id)).length, 3);
  });

  test("T-F4-SEGURO-db 2 — parcela paga não muda; cancelar o seguro retira só as não pagas", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const apolice = await criarApolice(tenantId, vehicle.id, 600, new Date("2026-12-10T12:00:00Z"));
    await json(201, call(author, schedulePath(apolice.id), "POST", { first_due_date: "2027-01-15", installment_count: 2 }));

    const antes = await agendaAtiva(tenantId, apolice.id);
    assert.deepEqual(antes.map((t) => centavos(t.amount)), [30000, 30000]);
    // Parcela 2 paga (dinheiro entrou): imutável para a Frota.
    await admin.financialTitle.update({
      where: { id: antes[1]!.id },
      data: { paid_amount: "300.00", status: "paid" },
    });

    await json(200, call(author, `/insurance-policies/${apolice.id}`, "PATCH", { status: "cancelada" }));

    const depois = await admin.financialTitle.findMany({
      where: { tenant_id: tenantId, source_type: "insurance_policy", source_id: apolice.id },
      orderBy: { source_installment: "asc" },
    });
    assert.equal(depois.length, 2);
    assert.ok(depois[0]!.deleted_at !== null, "parcela 1 (não paga) saiu com o cancelamento");
    assert.equal(depois[1]!.deleted_at, null, "parcela 2 (paga) fica intocada");
    assert.equal(centavos(depois[1]!.paid_amount), 30000);
    assert.equal(depois[1]!.status, "paid");
  });

  test("T-F4-SEGURO-db 3 — retirada da agenda: todas as não pagas ou nenhuma; tudo pago recusa", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const apolice = await criarApolice(tenantId, vehicle.id, 300, new Date("2026-12-10T12:00:00Z"));
    await json(201, call(author, schedulePath(apolice.id), "POST", { first_due_date: "2027-01-15", installment_count: 2 }));
    const titulos = await agendaAtiva(tenantId, apolice.id);
    for (const t of titulos) {
      await admin.financialTitle.update({
        where: { id: t.id }, data: { paid_amount: t.amount, status: "paid" },
      });
    }

    const tudoPago = await json(409, call(author, `/insurance-policies/${apolice.id}/payable`, "DELETE"));
    assert.equal(tudoPago.error.reason, "fleet_cost_already_paid");
    assert.equal((await agendaAtiva(tenantId, apolice.id)).length, 2, "nada mudou");

    // Estorna a parcela 1: agora a retirada tira SÓ ela e preserva a paga.
    await admin.financialTitle.update({
      where: { id: titulos[0]!.id }, data: { paid_amount: "0", status: "open" },
    });
    const retirada = await json(200, call(author, `/insurance-policies/${apolice.id}/payable`, "DELETE"));
    assert.deepEqual(retirada.data.removed.map((t: { id: string }) => t.id), [titulos[0]!.id]);
    assert.deepEqual(retirada.data.kept.map((t: { id: string }) => t.id), [titulos[1]!.id]);
    const resto = await agendaAtiva(tenantId, apolice.id);
    assert.equal(resto.length, 1);
    assert.equal(resto[0]!.source_installment, 2);
    assert.equal(resto[0]!.status, "paid");
  });

  test("T-F4-SEGURO-db 3b — pessoa de um pátio não retira a agenda, com a mesma resposta de apólice inexistente", async () => {
    const { tenantId, vehicle, author, seedActor } = await seedTenant();
    const apolice = await criarApolice(tenantId, vehicle.id, 300, new Date("2026-12-10T12:00:00Z"));
    await json(201, call(author, schedulePath(apolice.id), "POST", { first_due_date: "2027-01-15", installment_count: 2 }));

    const filial = await admin.branch.create({ data: { tenant_id: tenantId, code: "NORTE", name: "Filial Norte" } });
    const patio = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: filial.id, name: "Pátio Norte", address: "Rua de teste" } });
    const limitado = await seedActor("Pessoa de um pátio", SEGURO);
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: limitado.userId, scope_type: "YARD", yard_id: patio.id, created_by: author.userId, updated_by: author.userId },
    });
    const { createDefaultInsurancePolicyService } = await import("../src/modules/insurance-policies/insurance-policy.service.js");
    const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");
    const servico = await createDefaultInsurancePolicyService(await createCoreSaasService());
    const recusa = (id: string) => servico.removePayableSchedule({ tenantId, userId: limitado.userId, roles: ["tenant_admin"], permissions: [...SEGURO] }, id).then(
      () => assert.fail("a retirada deveria ser recusada"),
      (error: { statusCode: number; reason: string; message: string }) => [error.statusCode, error.reason, error.message],
    );
    assert.deepEqual(await recusa(apolice.id), await recusa(randomUUID()));
    assert.equal((await recusa(apolice.id))[0], 404);
    assert.equal((await agendaAtiva(tenantId, apolice.id)).length, 2, "nenhuma parcela saiu");
    assert.equal((await call(limitado, `/insurance-policies/${apolice.id}/payable`, "DELETE")).ok, false, "a rota também recusa");
    assert.equal((await agendaAtiva(tenantId, apolice.id)).length, 2);
  });

  test("T-F4-SEGURO-db 3c — alcance de pátio ao cancelar, desativar e mudar o valor da apólice com parcelas", async () => {
    const { tenantId, author, seedActor } = await seedTenant();
    const filial = await admin.branch.create({ data: { tenant_id: tenantId, code: "SUL", name: "Filial Sul" } });
    const patio = (name: string) => admin.yard.create({ data: { tenant_id: tenantId, branch_id: filial.id, name, address: "Rua de teste" } });
    const [patioA, patioB] = [await patio("Pátio A"), await patio("Pátio B")];
    const limitado = await seedActor("Pessoa do pátio A", SEGURO);
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: limitado.userId, scope_type: "YARD", yard_id: patioA.id, created_by: author.userId, updated_by: author.userId },
    });
    // O gatilho grava o pátio da viatura no cadastro: a vigência começa depois dele.
    const inicio = new Date(Date.now() + 86_400_000);
    const viatura = (base_yard_id: string) => admin.vehicle.create({
      data: { tenant_id: tenantId, plate: `T${randomUUID().slice(0, 6).toUpperCase()}`, model: "Viatura de teste", base_yard_id },
    });
    const [daA, daB] = [await viatura(patioA.id), await viatura(patioB.id)];
    const lancar = async (vehicleId: string) => {
      const apolice = await criarApolice(tenantId, vehicleId, 300, inicio);
      await admin.insurancePolicy.update({ where: { id: apolice.id }, data: { cobertura: "Colisão" } });
      await json(201, call(author, schedulePath(apolice.id), "POST", { first_due_date: "2027-01-15", installment_count: 2 }));
      return apolice;
    };

    const { createDefaultInsurancePolicyService } = await import("../src/modules/insurance-policies/insurance-policy.service.js");
    const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");
    const servico = await createDefaultInsurancePolicyService(await createCoreSaasService());
    const mudar = (id: string, body: Record<string, unknown>) =>
      servico.update({ tenantId, userId: limitado.userId, roles: ["tenant_admin"], permissions: [...SEGURO] }, id, body).then(
        (policy) => policy,
        (error: { statusCode: number; reason: string; message: string }) => [error.statusCode, error.reason, error.message],
      );

    const outra = await lancar(daB.id);
    const inexistente = await mudar(randomUUID(), { status: "cancelada" });
    assert.equal((inexistente as unknown[])[0], 404);
    for (const body of [{ status: "cancelada" }, { is_active: false }, { valor: 200 }]) {
      assert.deepEqual(await mudar(outra.id, body), inexistente, JSON.stringify(body));
    }
    assert.equal((await agendaAtiva(tenantId, outra.id)).length, 2, "nenhuma parcela saiu");
    const atual = await admin.insurancePolicy.findUniqueOrThrow({ where: { id: outra.id } });
    assert.deepEqual([atual.status, atual.is_active, Number(atual.valor)], ["vigente", true, 300], "a apólice não mudou");

    const minha = await lancar(daA.id);
    assert.equal((await mudar(minha.id, { status: "cancelada" }) as { status: string }).status, "cancelada");
    assert.equal((await agendaAtiva(tenantId, minha.id)).length, 0);

    // Sem parcela a regra é a do cadastro: a apólice da viatura de B também é inexistente para quem é de A.
    const semParcela = await criarApolice(tenantId, daB.id, 300, inicio);
    assert.deepEqual(await mudar(semParcela.id, { status: "cancelada" }), inexistente);
    assert.equal((await admin.insurancePolicy.findUniqueOrThrow({ where: { id: semParcela.id } })).status, "vigente");
  });

  test("T-F4-SEGURO-db 4 — mês fechado recusa sem gravar nada; reaberto, lança no mês aberto preserving vencimentos", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const agora = deriveCompetencia(new Date());
    const ano = Number(agora.slice(0, 4));
    const mes = Number(agora.slice(5, 7));
    const anterior = mes === 1 ? `${ano - 1}-12` : `${ano}-${String(mes - 1).padStart(2, "0")}`;
    const apolice = await criarApolice(tenantId, vehicle.id, 900, new Date(`${anterior}-10T12:00:00Z`));

    const fechar = (period: string) => admin.financialPeriodClose.create({
      data: { tenant_id: tenantId, period, status: "closed", closed_at: new Date(), closed_by: author.userId },
    });
    const fechamentoAnterior = await fechar(anterior);
    const fechamentoAtual = anterior === agora ? fechamentoAnterior : await fechar(agora);

    const recusado = await json(422, call(author, schedulePath(apolice.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }));
    assert.equal(recusado.error.reason, "period_closed");
    assert.equal(await admin.financialTitle.count({ where: { tenant_id: tenantId, source_type: "insurance_policy", source_id: apolice.id } }), 0, "zero linhas, até deletadas");

    await admin.financialPeriodClose.update({ where: { id: fechamentoAtual.id }, data: { status: "reopened" } });
    await json(201, call(author, schedulePath(apolice.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }));
    const titulos = await agendaAtiva(tenantId, apolice.id);
    assert.equal(titulos.length, 3);
    assert.ok(titulos.every((t) => t.competencia === agora), "lança no mês aberto seguinte");
    assert.deepEqual(titulos.map((t) => dia(t.due_date!)), ["2027-01-31", "2027-02-28", "2027-03-31"], "vencimentos da pessoa não mudam");
    assert.equal(titulos.reduce((soma, t) => soma + centavos(t.amount), 0), 90_000);
  });

  test("T-F4-SEGURO-db 5 — isolamento: locatário vizinho não vê nem toca a agenda (RLS)", async () => {
    const { tenantId, vehicle, author } = await seedTenant();
    const apolice = await criarApolice(tenantId, vehicle.id, 450, new Date("2026-12-10T12:00:00Z"));
    await json(201, call(author, schedulePath(apolice.id), "POST", { first_due_date: "2027-01-10", installment_count: 3 }));

    const vizinho = await seedTenant();
    assert.equal((await call(vizinho.author, schedulePath(apolice.id), "POST", { first_due_date: "2027-05-10", installment_count: 2 })).status, 404);
    assert.equal((await call(vizinho.author, schedulePath(apolice.id), "GET")).status, 404);
    assert.equal((await call(vizinho.author, `${schedulePath(apolice.id)}/preview?first_due_date=2027-05-10&installment_count=2`, "GET")).status, 404);
    assert.equal((await call(vizinho.author, `/insurance-policies/${apolice.id}/payable`, "DELETE")).status, 404);
    assert.equal((await call(vizinho.author, `/insurance-policies/${apolice.id}`, "PATCH", { status: "cancelada" })).status, 404);

    const intacta = await agendaAtiva(tenantId, apolice.id);
    assert.equal(intacta.length, 3, "a agenda do dono segue exatamente como estava");
    assert.equal(await admin.financialTitle.count({ where: { tenant_id: vizinho.tenantId } }), 0, "vizinho não ganhou linha nenhuma");
  });
}
