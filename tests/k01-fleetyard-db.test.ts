import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// Quem é de um pátio não lança seguro, abastecimento, pedido nem cotação em viatura de outro pátio. Pela ROTA, com sessão
// real e Postgres sob papel sem superusuário e sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;
type Pessoa = { headers: Record<string, string>; userId: string };

if (!connectionString) {
  test("frota por pátio na gravação exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let org = "";
  let outraOrg = "";
  let patioA = "";
  let patioB = "";
  let fornecedor = "";
  let sequencia = 0;
  const viatura = { a: "", b: "", semBase: "", fora: "" };
  const gente = {} as Record<"deA" | "deAeB" | "administrador" | "gestor", Pessoa>;

  const PERMISSOES = [
    "insurance_policies:read", "insurance_policies:create", "insurance_policies:update", "screen:fleet.insurance",
    "fuel_logs:read", "fuel_logs:create", "fuel_logs:update", "screen:fleet.fuel", "work_orders:read",
    "purchase_orders:read", "purchase_orders:create", "purchase_orders:update",
    "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:update",
  ];

  async function chamar(quem: Pessoa, metodo: string, caminho: string, corpo?: Json) {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...quem.headers, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: (texto ? JSON.parse(texto) : {}) as Json };
  }

  async function pessoa(nome: string, papel: string, patios: readonly string[] | "organizacao"): Promise<Pessoa> {
    const admin = h!.admin;
    const novo = await novoUsuario(h!, org, nome, papel);
    const role = (await admin.role.findFirst({ where: { tenant_id: org, key: papel } }))!;
    for (const chave of PERMISSOES) {
      const permission = await ensurePermission(admin, chave);
      await admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
    const alcances = patios === "organizacao"
      ? [{ scope_type: "ORGANIZATION" as const }]
      : patios.map((yard_id) => ({ scope_type: "YARD" as const, yard_id }));
    for (const alcance of alcances) {
      await admin.userAccessScope.create({ data: { tenant_id: org, user_id: novo.userId, created_by: novo.userId, updated_by: novo.userId, ...alcance } });
    }
    const sessao = await entrar(h!, { tenantId: org, email: novo.email, password: novo.password });
    return { headers: portador(sessao.accessToken), userId: novo.userId };
  }

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    const admin = h.admin;
    ({ tenantId: org } = await novaOrganizacao(h, "frota-patio"));
    ({ tenantId: outraOrg } = await novaOrganizacao(h, "frota-outra"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    const filial = await admin.branch.create({ data: { tenant_id: org, name: "Filial", code: `F-${randomUUID().slice(0, 8)}` } });
    const novoPatio = async (name: string) =>
      (await admin.yard.create({ data: { tenant_id: org, branch_id: filial.id, name, address: "Endereço sintético" } })).id;
    patioA = await novoPatio("Pátio A");
    patioB = await novoPatio("Pátio B");
    const semear = async (tenant_id: string, base_yard_id: string | null) =>
      (await admin.vehicle.create({ data: { tenant_id, plate: `FYD${String(1000 + (sequencia += 1)).slice(-4)}`, model: "Guincho", base_yard_id } })).id;
    viatura.a = await semear(org, patioA);
    viatura.b = await semear(org, patioB);
    viatura.semBase = await semear(org, null);
    viatura.fora = await semear(outraOrg, null);
    fornecedor = (await admin.supplier.create({ data: { tenant_id: org, name: "Fornecedor sintético" } })).id;
    gente.deA = await pessoa("de-patio-a", "tenant_admin", [patioA]);
    gente.deAeB = await pessoa("de-dois-patios", "tenant_admin", [patioA, patioB]);
    gente.administrador = await pessoa("administrador", "tenant_admin", "organizacao");
    const autor = gente.administrador.userId;
    for (const yard_id of [patioA, patioB]) {
      await admin.supplierAccessScope.create({ data: { tenant_id: org, supplier_id: fornecedor, scope_type: "YARD", yard_id, created_by: autor, updated_by: autor } });
    }
    gente.gestor = await pessoa("gestor-do-grupo", "manager", "organizacao");
  });

  after(async () => {
    if (!h) return;
    const filtro = { where: { tenant_id: { in: [org, outraOrg] } } };
    for (const tabela of ["insurancePolicy", "fuelLog", "purchaseOrder", "purchaseQuote", "workOrder", "vehicle", "supplierAccessScope", "supplier"] as const) {
      await (h.admin[tabela] as any).deleteMany(filtro);
    }
    await desmontarSessaoReal(h);
  });

  const registros = {
    seguro: {
      caminho: "/insurance-policies", tabela: "insurancePolicy", recusa: [400, "invalid_vehicle_reference"],
      corpo: (_: Pessoa, vehicle_id: string): Json => ({
        vehicle_id, seguradora: "Seguradora sintética", numero_apolice: `AP-${randomUUID().slice(0, 8)}`,
        vigencia_inicio: "2026-12-01T00:00:00.000Z", vigencia_fim: "2027-12-01T00:00:00.000Z", valor: 1200, cobertura: "Casco",
      }),
    },
    abastecimento: {
      caminho: "/fuel-logs", tabela: "fuelLog", recusa: [400, "invalid_vehicle_reference"],
      corpo: (quem: Pessoa, vehicle_id: string): Json => ({
        vehicle_id, operator_id: quem.userId, odometer: 1000 + (sequencia += 1), liters: 10, total_value: 50, fueled_at: "2026-12-01T10:00:00.000Z",
      }),
    },
    pedido: {
      caminho: "/purchase-orders", tabela: "purchaseOrder", recusa: [404, "reference_not_found"],
      corpo: (_: Pessoa, vehicle_id: string): Json => ({
        vehicle_id, supplier_id: fornecedor, yard_id: patioA, title: "Peças", items: [{ description: "Filtro", quantity: "1", unit_value: "10.00" }],
      }),
    },
    cotacao: {
      caminho: "/purchase-quotes", tabela: "purchaseQuote", recusa: [404, "reference_not_found"],
      corpo: (_: Pessoa, vehicle_id: string): Json => ({
        vehicle_id, supplier_id: fornecedor, yard_id: patioA, title: "Peças", items: [{ description: "Filtro", quantity: "1", unit_value: "10.00" }],
      }),
    },
  } as const;

  for (const [nome, registro] of Object.entries(registros)) {
    const gravados = () => (h!.admin[registro.tabela] as any).count({ where: { tenant_id: org } }) as Promise<number>;
    const lancar = (quem: Pessoa, vehicleId: string) => chamar(quem, "POST", registro.caminho, registro.corpo(quem, vehicleId));

    test(`${nome}: viatura de outro pátio é recusada igual à inexistente, e nada é gravado`, async () => {
      const antes = await gravados();
      for (const vehicleId of [viatura.b, viatura.fora, randomUUID()]) {
        const resposta = await lancar(gente.deA, vehicleId);
        assert.deepEqual([resposta.status, resposta.corpo.error?.reason], registro.recusa, JSON.stringify(resposta.corpo));
      }
      assert.equal(await gravados(), antes);
    });

    test(`${nome}: a viatura do próprio pátio e a ainda sem base seguem valendo`, async () => {
      for (const vehicleId of [viatura.a, viatura.semBase]) {
        const resposta = await lancar(gente.deA, vehicleId);
        assert.equal(resposta.status, 201, JSON.stringify(resposta.corpo));
      }
    });

    test(`${nome}: quem alcança os dois pátios, e quem alcança o grupo inteiro, lançam na viatura de B`, async () => {
      // Dos quatro, o gestor só lança abastecimento por perfil.
      for (const quem of [gente.deAeB, gente.administrador, ...(nome === "abastecimento" ? [gente.gestor] : [])]) {
        const resposta = await lancar(quem, viatura.b);
        assert.equal(resposta.status, 201, JSON.stringify(resposta.corpo));
      }
    });
  }

  test("abastecimento: a viatura emprestada entra pela OS em que rodou, e só por ela", async () => {
    const novaOs = async (yard_id: string, vehicle_id: string) =>
      (await h!.admin.workOrder.create({ data: { tenant_id: org, code: `OSF-${randomUUID().slice(0, 8)}`, title: "OS", yard_id, vehicle_id } })).id;
    const lancar = async (work_order_id: string) =>
      (await chamar(gente.deA, "POST", "/fuel-logs", { ...registros.abastecimento.corpo(gente.deA, viatura.b), work_order_id })).status;
    assert.equal(await lancar(await novaOs(patioA, viatura.b)), 201);
    assert.equal(await lancar(await novaOs(patioA, viatura.a)), 400, "OS de outra viatura");
    assert.equal(await lancar(await novaOs(patioB, viatura.b)), 400, "OS de outro pátio");
    assert.equal(await lancar(randomUUID()), 400, "OS inexistente");
  });

  for (const nome of ["pedido", "cotacao"] as const) {
    test(`${nome}: trocar a viatura no rascunho passa pela mesma regra; o resto do rascunho segue editável`, async () => {
      const { caminho, tabela, corpo } = registros[nome];
      const criado = await chamar(gente.deA, "POST", caminho, corpo(gente.deA, viatura.a));
      assert.equal(criado.status, 201, JSON.stringify(criado.corpo));
      const id = criado.corpo.data.id as string;
      const gravada = async () => (await (h!.admin[tabela] as any).findUniqueOrThrow({ where: { id } })).vehicle_id as string | null;

      const troca = await chamar(gente.deA, "PATCH", `${caminho}/${id}`, { vehicle_id: viatura.b });
      assert.deepEqual([troca.status, troca.corpo.error?.reason], [404, "reference_not_found"], JSON.stringify(troca.corpo));
      assert.equal(await gravada(), viatura.a);

      assert.equal((await chamar(gente.administrador, "PATCH", `${caminho}/${id}`, { vehicle_id: viatura.b })).status, 200);
      assert.equal(await gravada(), viatura.b);
      const resto = await chamar(gente.deA, "PATCH", `${caminho}/${id}`, { vehicle_id: viatura.b, title: "Peças novas" });
      assert.equal(resto.status, 200, JSON.stringify(resto.corpo));
      assert.equal((await chamar(gente.deA, "PATCH", `${caminho}/${id}`, { vehicle_id: null })).status, 200);
      assert.equal(await gravada(), null);
    });
  }
}
