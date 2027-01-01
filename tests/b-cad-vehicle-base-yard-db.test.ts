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
// B-CADASTROS-COMPLETOS (F5, T-09) — viatura com pátio de base, pela ROTA, com sessão real e Postgres
// sob papel sem superusuário e sem bypass de RLS. A viatura nasce com pátio de base; quem é de um pátio
// vê as dele e as ainda sem base; quem vê a empresa inteira vê todas. A OS segue mostrando a
// viatura, seja de que pátio for, e o abastecimento da viatura de outro pátio entra por ela.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;

if (!connectionString) {
  test("viatura com pátio de base exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let org = "";
  let outraOrg = "";
  let patioA = "";
  let patioB = "";
  let patioDeFora = "";
  const viatura: Record<"a" | "b" | "semBase", string> = { a: "", b: "", semBase: "" };
  let deA: Record<string, string> = {};
  let deAUserId = "";
  let deB: Record<string, string> = {};
  let amplo: Record<string, string> = {};
  let sequencia = 0;

  const PERMISSOES = [
    "vehicles:read", "vehicles:create", "vehicles:update", "screen:registry.vehicles",
    "work_orders:read", "work_orders:create", "fuel_logs:read", "fuel_logs:create", "screen:fleet.fuel",
    "maintenance_orders:read", "maintenance_orders:create", "maintenance_orders:update", "screen:fleet.maintenance",
    "fines:read", "fines:create", "fines:update", "screen:fleet.fines",
    "damages:read", "damages:create", "damages:update", "damages:approve_discount", "screen:fleet.damages",
    "financial_titles:read", "financial_titles:create", "financial_titles:update",
  ];

  const placa = () => `VBY${String(1000 + (sequencia += 1)).slice(-4)}`;

  async function chamar(headers: Record<string, string>, metodo: string, caminho: string, corpo?: Json) {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...headers, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: (texto ? JSON.parse(texto) : {}) as Json };
  }

  async function pessoa(nome: string, alcance: { tipo: "ORGANIZATION" } | { tipo: "YARD"; patio: string }) {
    const admin = h!.admin;
    const novo = await novoUsuario(h!, org, nome, "tenant_admin");
    const role = (await admin.role.findFirst({ where: { tenant_id: org, key: "tenant_admin" } }))!;
    for (const chave of PERMISSOES) {
      const permission = await ensurePermission(admin, chave);
      await admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
    await admin.userAccessScope.create({
      data: {
        tenant_id: org, user_id: novo.userId, scope_type: alcance.tipo, created_by: novo.userId, updated_by: novo.userId,
        ...(alcance.tipo === "YARD" ? { yard_id: alcance.patio } : {}),
      },
    });
    const sessao = await entrar(h!, { tenantId: org, email: novo.email, password: novo.password });
    if (alcance.tipo === "YARD" && alcance.patio === patioA) deAUserId = novo.userId;
    return portador(sessao.accessToken);
  }

  const semear = async (yard: string | null) =>
    (await h!.admin.vehicle.create({ data: { tenant_id: org, plate: placa(), model: "Guincho", base_yard_id: yard } })).id;

  const linha = (id: string) => h!.admin.vehicle.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org, id } } });

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    const admin = h.admin;
    ({ tenantId: org } = await novaOrganizacao(h, "viat-patio"));
    ({ tenantId: outraOrg } = await novaOrganizacao(h, "viat-outra"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    const novoPatio = async (tenant_id: string, name: string) => {
      const filial = await admin.branch.create({ data: { tenant_id, name: `Filial ${name}`, code: `F-${randomUUID().slice(0, 8)}` } });
      return (await admin.yard.create({ data: { tenant_id, branch_id: filial.id, name, address: "Endereço sintético" } })).id;
    };
    patioA = await novoPatio(org, "Pátio A");
    patioB = await novoPatio(org, "Pátio B");
    patioDeFora = await novoPatio(outraOrg, "Pátio de fora");

    deA = await pessoa("de-patio-a", { tipo: "YARD", patio: patioA });
    deB = await pessoa("de-patio-b", { tipo: "YARD", patio: patioB });
    amplo = await pessoa("amplo", { tipo: "ORGANIZATION" });

    viatura.a = await semear(patioA);
    viatura.b = await semear(patioB);
    viatura.semBase = await semear(null);
  });

  after(async () => {
    if (!h) return;
    for (const tabela of ["fine", "maintenanceOrder", "damage", "fuelLog", "workOrder", "vehicle"] as const) {
      await (h.admin[tabela] as any).deleteMany({ where: { tenant_id: { in: [org, outraOrg] } } });
    }
    await desmontarSessaoReal(h);
  });

  const recusa = ({ status, corpo }: { status: number; corpo: Json }) => [status, corpo.error?.code, corpo.error?.reason, corpo.error?.message];

  /** Conta a pagar da frota está em área FECHADA (`yard-areas.ts`): quem é de um pátio recebe esta recusa antes de o recurso ser lido. */
  const areaFechada = (resposta: { status: number; corpo: Json }) =>
    assert.deepEqual(recusa(resposta).slice(0, 3), [403, "FORBIDDEN", "area_needs_whole_company"]);

  const ids = (corpo: Json): string[] => (corpo.items as Json[]).map((item) => item.id as string).sort();

  test("T-09a: sem pátio de base não nasce, e nada é gravado", async () => {
    for (const extra of [{}, { base_yard_id: "" }, { base_yard_id: null }]) {
      const plate = placa();
      const recusa = await chamar(amplo, "POST", "/vehicles", { plate, model: "Guincho", ...extra });
      assert.equal(recusa.status, 422, JSON.stringify(recusa.corpo));
      assert.equal(recusa.corpo.error.reason, "base_yard_required");
      assert.equal(await h!.admin.vehicle.count({ where: { tenant_id: org, plate } }), 0);
    }
    const criada = await chamar(deA, "POST", "/vehicles", { plate: placa(), model: "Guincho", baseYardId: patioA });
    assert.equal(criada.status, 201, JSON.stringify(criada.corpo));
    assert.equal(criada.corpo.data.baseYardId, patioA);
    assert.equal((await linha(criada.corpo.data.id)).base_yard_id, patioA);
    await h!.admin.vehicle.delete({ where: { tenant_id_id: { tenant_id: org, id: criada.corpo.data.id } } });
  });

  test("T-09b: pátio de outra organização, inexistente ou fora do alcance responde o mesmo 404 e não grava", async () => {
    const respostas: string[] = [];
    for (const yard of [patioDeFora, randomUUID(), patioB]) {
      const plate = placa();
      const recusa = await chamar(deA, "POST", "/vehicles", { plate, model: "Guincho", base_yard_id: yard });
      assert.equal(recusa.status, 404, JSON.stringify(recusa.corpo));
      assert.equal(recusa.corpo.error.reason, "base_yard_not_found");
      respostas.push(JSON.stringify({ code: recusa.corpo.error.code, message: recusa.corpo.error.message }));
      assert.equal(await h!.admin.vehicle.count({ where: { tenant_id: org, plate } }), 0);
    }
    assert.equal(new Set(respostas).size, 1);
    const inexistente = await chamar(amplo, "POST", "/vehicles", { plate: placa(), model: "Guincho", base_yard_id: patioDeFora });
    assert.equal(inexistente.status, 404);
  });

  test("N1: pátio inativo não é escolhido, mas sua viatura continua editável", async () => {
    await h!.admin.yard.update({ where: { id: patioB }, data: { active: false } });
    try {
      const plate = placa();
      const inativo = await chamar(amplo, "POST", "/vehicles", { plate, model: "Guincho", base_yard_id: patioB });
      const fora = await chamar(amplo, "POST", "/vehicles", { plate, model: "Guincho", base_yard_id: patioDeFora });
      assert.equal(inativo.status, 404);
      assert.deepEqual(inativo.corpo.error, fora.corpo.error);
      assert.equal(await h!.admin.vehicle.count({ where: { tenant_id: org, plate } }), 0);
      const antes = await linha(viatura.a);
      const troca = await chamar(amplo, "PATCH", `/vehicles/${viatura.a}`, { base_yard_id: patioB, model: "Não gravar" });
      assert.equal(troca.status, 404);
      assert.deepEqual(troca.corpo.error, fora.corpo.error);
      assert.deepEqual(await linha(viatura.a), antes);
      const editar = await chamar(amplo, "PATCH", `/vehicles/${viatura.b}`, { model: "Base desativada" });
      assert.equal(editar.status, 200, JSON.stringify(editar.corpo));
      assert.equal((await linha(viatura.b)).base_yard_id, patioB);
    } finally {
      await h!.admin.yard.update({ where: { id: patioB }, data: { active: true } });
      await h!.admin.vehicle.update({ where: { tenant_id_id: { tenant_id: org, id: viatura.b } }, data: { model: "Guincho" } });
    }
  });

  test("T-09c: cada pátio vê as suas na lista, no total, na busca e no detalhe", async () => {
    const lista = await chamar(deA, "GET", "/vehicles?limit=100");
    assert.equal(lista.status, 200, JSON.stringify(lista.corpo));
    assert.deepEqual(ids(lista.corpo), [viatura.a, viatura.semBase].sort());
    assert.equal(lista.corpo.pagination.total, 2);

    const busca = await chamar(deA, "GET", "/vehicles?limit=100&search=Guincho");
    assert.deepEqual(ids(busca.corpo), [viatura.a, viatura.semBase].sort());
    assert.equal(busca.corpo.pagination.total, 2);
    const placaDeB = (await linha(viatura.b)).plate;
    assert.deepEqual(ids((await chamar(deA, "GET", `/vehicles?search=${placaDeB}`)).corpo), []);

    assert.equal((await chamar(deA, "GET", `/vehicles/${viatura.a}`)).status, 200);
    const alheia = await chamar(deA, "GET", `/vehicles/${viatura.b}`);
    const inexistente = await chamar(deA, "GET", `/vehicles/${randomUUID()}`);
    assert.equal(alheia.status, 404);
    assert.deepEqual(
      [alheia.corpo.error.code, alheia.corpo.error.reason, alheia.corpo.error.message],
      [inexistente.corpo.error.code, inexistente.corpo.error.reason, inexistente.corpo.error.message],
    );

    const tudo = await chamar(amplo, "GET", "/vehicles?limit=100");
    assert.deepEqual(ids(tudo.corpo), [viatura.a, viatura.b, viatura.semBase].sort());
    assert.equal(tudo.corpo.pagination.total, 3);
  });

  test("T-21 opções de OS respeitam o pátio persistente", async () => {
    const lista = await chamar(deA, "GET", "/work-orders/vehicle-options?limit=100");
    assert.equal(lista.status, 200, JSON.stringify(lista.corpo));
    assert.deepEqual(ids(lista.corpo), [viatura.a, viatura.semBase].sort());
    assert.equal(lista.corpo.pagination.total, 2);
    const placaDeB = (await linha(viatura.b)).plate;
    assert.deepEqual(ids((await chamar(deA, "GET", `/work-orders/vehicle-options?search=${placaDeB}`)).corpo), []);
    const geral = await chamar(amplo, "GET", "/work-orders/vehicle-options");
    assert.equal(geral.status, 200, JSON.stringify(geral.corpo));
    assert.deepEqual(ids(geral.corpo), [viatura.a, viatura.b, viatura.semBase].sort());
  });

  test("T-09d: viatura ainda sem base aparece para os dois pátios", async () => {
    for (const quem of [deA, deB]) {
      assert.ok(ids((await chamar(quem, "GET", "/vehicles?limit=100")).corpo).includes(viatura.semBase));
      const detalhe = await chamar(quem, "GET", `/vehicles/${viatura.semBase}`);
      assert.equal(detalhe.status, 200);
      assert.equal(detalhe.corpo.data.baseYardId, null);
    }
  });

  test("T-09e: editar respeita o pátio", async () => {
    const antes = await linha(viatura.b);
    const alheia = await chamar(deA, "PATCH", `/vehicles/${viatura.b}`, { model: "Mudado por A" });
    assert.equal(alheia.status, 404, JSON.stringify(alheia.corpo));
    const puxada = await chamar(deA, "PATCH", `/vehicles/${viatura.b}`, { base_yard_id: patioA });
    assert.equal(puxada.status, 404);
    assert.deepEqual(await linha(viatura.b), antes);

    const semBase = await chamar(deA, "PATCH", `/vehicles/${viatura.a}`, { base_yard_id: "" });
    assert.equal(semBase.status, 422, JSON.stringify(semBase.corpo));
    assert.equal(semBase.corpo.error.reason, "base_yard_required");
    const paraFora = await chamar(deA, "PATCH", `/vehicles/${viatura.a}`, { base_yard_id: patioB });
    assert.equal(paraFora.status, 404);
    assert.equal(paraFora.corpo.error.reason, "base_yard_not_found");
    assert.equal((await linha(viatura.a)).base_yard_id, patioA);

    const antiga = await semear(null);
    for (const corpo of [{ model: "Sem base" }, { model: "Sem base", base_yard_id: null }, { is_active: false }]) {
      const recusa = await chamar(deA, "PATCH", `/vehicles/${antiga}`, corpo);
      assert.equal(recusa.status, 422, JSON.stringify(recusa.corpo));
      assert.equal(recusa.corpo.error.reason, "base_yard_required");
    }
    assert.deepEqual([(await linha(antiga)).model, (await linha(antiga)).base_yard_id], ["Guincho", null]);
    const completada = await chamar(deA, "PATCH", `/vehicles/${antiga}`, { model: "Com base", base_yard_id: patioA });
    assert.equal(completada.status, 200, JSON.stringify(completada.corpo));
    assert.deepEqual([(await linha(antiga)).model, (await linha(antiga)).base_yard_id], ["Com base", patioA]);
    await h!.admin.vehicle.delete({ where: { tenant_id_id: { tenant_id: org, id: antiga } } });

    const movida = await chamar(amplo, "PATCH", `/vehicles/${viatura.a}`, { base_yard_id: patioB });
    assert.equal(movida.status, 200);
    assert.equal((await chamar(deA, "GET", `/vehicles/${viatura.a}`)).status, 404);
    assert.equal((await chamar(amplo, "PATCH", `/vehicles/${viatura.a}`, { base_yard_id: patioA })).status, 200);
  });

  test("T-09f: duas pessoas de pátios diferentes assumem a mesma viatura sem base; só uma grava", async () => {
    const admin = h!.admin;
    const id = await semear(null);
    const esperando = async () => {
      const [row] = (await admin.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      )) as Array<{ n: number }>;
      return row!.n;
    };
    let pedidos: Promise<Array<{ status: number; corpo: Json }>> | undefined;
    // A barreira segura a linha até as duas gravações estarem paradas nela.
    await admin.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM vehicles WHERE id = $1::uuid FOR UPDATE`, id);
      pedidos = Promise.all([
        chamar(deA, "PATCH", `/vehicles/${id}`, { base_yard_id: patioA }),
        chamar(deB, "PATCH", `/vehicles/${id}`, { base_yard_id: patioB }),
      ]);
      const limite = Date.now() + 15_000;
      while ((await esperando()) < 2) {
        assert.ok(Date.now() < limite, "as duas gravações não chegaram à linha");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }, { timeout: 30_000, maxWait: 10_000 });

    const respostas = await pedidos!;
    assert.deepEqual(respostas.map((r) => r.status).sort(), [200, 404], JSON.stringify(respostas.map((r) => r.corpo)));
    const vencedor = respostas[0]!.status === 200 ? patioA : patioB;
    assert.equal((await linha(id)).base_yard_id, vencedor);
    await admin.vehicle.delete({ where: { tenant_id_id: { tenant_id: org, id } } });
  });

  test("T-09g: a OS com viatura de outro pátio mostra a placa e leva o abastecimento dela", async () => {
    const placaDeB = (await linha(viatura.b)).plate;
    const os = await h!.admin.workOrder.create({
      data: { tenant_id: org, code: `OSV-${randomUUID().slice(0, 8)}`, title: "OS de A com viatura de B", yard_id: patioA, vehicle_id: viatura.b },
    });
    const detalhe = await chamar(deA, "GET", `/work-orders/${os.id}`);
    assert.equal(detalhe.status, 200, JSON.stringify(detalhe.corpo));
    assert.equal(detalhe.corpo.data.links.vehicle.plate, placaDeB);

    // A viatura emprestada entra pela OS em que rodou; sem a OS, a de outro pátio é recusada (k01-fleetyard-db).
    const corpo = { vehicle_id: viatura.b, operator_id: deAUserId, odometer: 100, liters: 10, total_value: 50, fueled_at: "2026-12-01T10:00:00.000Z" };
    assert.equal((await chamar(deA, "POST", "/fuel-logs", corpo)).status, 400);
    const abastecimento = await chamar(deA, "POST", "/fuel-logs", { ...corpo, work_order_id: os.id });
    assert.equal(abastecimento.status, 201, JSON.stringify(abastecimento.corpo));
  });

  test("T-09h: cada pátio vê as manutenções das suas viaturas; a de fora é igual à inexistente e nada é gravado", async () => {
    const abrir = async (vehicleId: string) => {
      const aberta = await chamar(amplo, "POST", "/maintenance-orders", {
        vehicle_id: vehicleId, type: "corretiva", scheduled_for: "2026-12-10T10:00:00.000Z", supplier: "Oficina de teste", cost: 100,
        description: "Troca de pastilha",
      });
      assert.equal(aberta.status, 201, JSON.stringify(aberta.corpo));
      return aberta.corpo.data.id as string;
    };
    const [dele, alheia, semBase] = [await abrir(viatura.a), await abrir(viatura.b), await abrir(viatura.semBase)];

    const lista = await chamar(deA, "GET", "/maintenance-orders?limit=100");
    assert.equal(lista.status, 200, JSON.stringify(lista.corpo));
    assert.deepEqual(ids(lista.corpo), [dele, semBase].sort());
    assert.equal(lista.corpo.pagination.total, 2);
    const busca = await chamar(deA, "GET", "/maintenance-orders?limit=100&search=pastilha");
    assert.deepEqual(ids(busca.corpo), [dele, semBase].sort());
    assert.deepEqual(ids((await chamar(deA, "GET", `/maintenance-orders?vehicle_id=${viatura.b}`)).corpo), []);
    assert.deepEqual(ids((await chamar(amplo, "GET", "/maintenance-orders?limit=100")).corpo), [dele, alheia, semBase].sort());

    const inexistente = randomUUID();
    const gravada = () => h!.admin.maintenanceOrder.findFirstOrThrow({ where: { tenant_id: org, id: alheia } });
    const antes = await gravada();
    const item = { item_type: "service", description: "Pastilha", quantity: 1, unit_value: 10 };
    for (const [metodo, sufixo, corpo] of [
      ["GET", "", undefined], ["PATCH", "", { description: "Mudada por A" }], ["GET", "/items", undefined], ["POST", "/items", item],
    ] as const) {
      const fora = await chamar(deA, metodo, `/maintenance-orders/${alheia}${sufixo}`, corpo);
      assert.equal(fora.status, 404, `${metodo} ${sufixo}: ${JSON.stringify(fora.corpo)}`);
      assert.deepEqual(recusa(fora), recusa(await chamar(deA, metodo, `/maintenance-orders/${inexistente}${sufixo}`, corpo)));
    }
    assert.deepEqual(await gravada(), antes);
    assert.equal((await chamar(deB, "GET", `/maintenance-orders/${alheia}`)).status, 200);
    assert.equal((await chamar(deA, "PATCH", `/maintenance-orders/${dele}`, { description: "Mudada por A" })).status, 200);

    // Abrir manutenção e pedir a quilometragem: a viatura de fora responde como a inexistente.
    const novaDe = (vehicle_id: string) => ({
      vehicle_id, type: "corretiva", scheduled_for: "2026-12-11T10:00:00.000Z", supplier: "Oficina de teste", cost: 100, description: "Socorro",
    });
    const total = await h!.admin.maintenanceOrder.count({ where: { tenant_id: org } });
    const abertura = await chamar(deA, "POST", "/maintenance-orders", novaDe(viatura.b));
    assert.equal(abertura.status, 400, JSON.stringify(abertura.corpo));
    assert.deepEqual(recusa(abertura), recusa(await chamar(deA, "POST", "/maintenance-orders", novaDe(inexistente))));
    assert.equal(await h!.admin.maintenanceOrder.count({ where: { tenant_id: org } }), total);
    const sugestao = (id: string) => chamar(deA, "GET", `/maintenance-orders/odometer-suggestion?vehicle_id=${id}`);
    assert.equal((await sugestao(viatura.b)).status, 400);
    assert.deepEqual(recusa(await sugestao(viatura.b)), recusa(await sugestao(inexistente)));
    assert.equal((await sugestao(viatura.a)).status, 200);

    // O que a própria pessoa abriu continua à vista dela, mesmo depois que a viatura muda de pátio.
    const mudou = await semear(patioA);
    const propria = await chamar(deA, "POST", "/maintenance-orders", novaDe(mudou));
    assert.equal(propria.status, 201, JSON.stringify(propria.corpo));
    await h!.admin.vehicle.update({ where: { tenant_id_id: { tenant_id: org, id: mudou } }, data: { base_yard_id: patioB } });
    assert.equal((await chamar(deA, "GET", `/maintenance-orders/${propria.corpo.data.id}`)).status, 200);

    for (const metodo of ["GET", "DELETE", "POST"]) {
      const pedir = (quem: typeof deA, id: string) => chamar(quem, metodo, `/maintenance-orders/${id}/payable`, metodo === "POST" ? { amount: 10, due_date: "2026-12-30" } : undefined);
      const fora = await pedir(deA, alheia);
      areaFechada(fora);
      assert.deepEqual(recusa(fora), recusa(await pedir(deA, inexistente)));
      assert.equal((await pedir(amplo, inexistente)).status, 404);
    }
  });

  test("T-09i: cada pátio vê as multas das suas viaturas; a de fora e a de outra organização são iguais à inexistente", async () => {
    const corpoDe = (vehicle_id: string) => ({
      vehicle_id, driver_id: deAUserId, numero_auto: randomUUID().slice(0, 12), data_infracao: "2026-12-01T10:00:00.000Z",
      orgao: "Órgão de teste", valor: 100, prazo_recurso: "2026-12-20T10:00:00.000Z",
    });
    const lancar = async (vehicleId: string) => {
      const nova = await chamar(amplo, "POST", "/fines", corpoDe(vehicleId));
      assert.equal(nova.status, 201, JSON.stringify(nova.corpo));
      return nova.corpo.data.id as string;
    };
    const [dele, alheia, semBase] = [await lancar(viatura.a), await lancar(viatura.b), await lancar(viatura.semBase)];
    const viaturaDeFora = await h!.admin.vehicle.create({ data: { tenant_id: outraOrg, plate: placa(), model: "Guincho" } });
    const deOutraOrg = await h!.admin.fine.create({ data: {
      tenant_id: outraOrg, vehicle_id: viaturaDeFora.id, numero_auto: "OUTRA-1", data_infracao: new Date("2026-12-01T10:00:00Z"), orgao: "Órgão", valor: 1, status: "recebida",
    } });

    const lista = await chamar(deA, "GET", "/fines?limit=100");
    assert.equal(lista.status, 200, JSON.stringify(lista.corpo));
    assert.deepEqual(ids(lista.corpo), [dele, semBase].sort());
    assert.equal(lista.corpo.pagination.total, 2);
    assert.deepEqual(ids((await chamar(deA, "GET", "/fines?limit=100&search=teste&prazo_from=2026-12-02")).corpo), [dele, semBase].sort());
    assert.deepEqual(ids((await chamar(deA, "GET", `/fines?vehicle_id=${viatura.b}`)).corpo), []);
    assert.deepEqual(ids((await chamar(amplo, "GET", "/fines?limit=100")).corpo), [dele, alheia, semBase].sort());

    const linhaDe = (id: string) => h!.admin.fine.findFirstOrThrow({ where: { id } });
    const antes = [await linhaDe(alheia), await linhaDe(deOutraOrg.id)];
    const inexistente = randomUUID();
    const pagar = { amount: 100, due_date: "2026-12-30", party_name: "Órgão", party_type: "other", issue_date: "2026-12-01" };
    for (const [metodo, sufixo, corpo] of [
      ["GET", "", undefined], ["PATCH", "", { orgao: "Mudado por A" }],
      ["GET", "/payable", undefined], ["POST", "/payable", pagar], ["DELETE", "/payable", undefined],
    ] as const) {
      const nada = recusa(await chamar(amplo, metodo, `/fines/${inexistente}${sufixo}`, corpo));
      assert.equal(nada[0], 404, `${metodo} ${sufixo}`);
      const inexistenteParaA = await chamar(deA, metodo, `/fines/${inexistente}${sufixo}`, corpo);
      if (sufixo) areaFechada(inexistenteParaA);
      else assert.deepEqual(recusa(inexistenteParaA), nada);
      assert.deepEqual(recusa(await chamar(deA, metodo, `/fines/${alheia}${sufixo}`, corpo)), recusa(inexistenteParaA));
      assert.deepEqual(recusa(await chamar(amplo, metodo, `/fines/${deOutraOrg.id}${sufixo}`, corpo)), nada);
    }
    assert.deepEqual([await linhaDe(alheia), await linhaDe(deOutraOrg.id)], antes);

    const fora = await chamar(deA, "POST", "/fines", corpoDe(viatura.b));
    assert.equal(fora.status, 400, JSON.stringify(fora.corpo));
    assert.deepEqual(recusa(fora), recusa(await chamar(deA, "POST", "/fines", corpoDe(inexistente))));
    assert.equal((await chamar(deB, "GET", `/fines/${alheia}`)).status, 200);
    assert.equal((await chamar(deA, "PATCH", `/fines/${dele}`, { orgao: "Mudado por A" })).status, 200);

    // O aviso de prazo segue o mesmo recorte.
    const { RlsPrismaFineRepository } = await import("../src/modules/fines/fine-prisma.repository.js");
    const aVencer = async (pessoa?: string) =>
      (await new RlsPrismaFineRepository(h!.client).listDue(org, new Date("2026-12-15T00:00:00Z"), new Date("2026-12-25T00:00:00Z"), pessoa)).map(({ id }) => id).sort();
    assert.deepEqual(await aVencer(deAUserId), [dele, semBase].sort());
    assert.deepEqual(await aVencer(), [dele, alheia, semBase].sort());
  });

  test("T-09j: cada pátio vê as avarias das suas viaturas, com decisão e anexos; viatura emprestada se registra pela OS", async () => {
    const osDe = async (yard_id: string, vehicle_id: string) => (await h!.admin.workOrder.create({
      data: { tenant_id: org, code: `OSD-${randomUUID().slice(0, 8)}`, title: "OS da avaria", yard_id, vehicle_id },
    })).id;
    const corpoDe = (vehicle_id: string, work_order_id: string) => ({
      vehicle_id, work_order_id, in_garage: true, data: "2026-12-01T10:00:00.000Z", gravidade: "moderada", descricao: "Risco na porta",
    });
    const registrar = async (vehicleId: string, yard: string) => {
      const nova = await chamar(amplo, "POST", "/damages", corpoDe(vehicleId, await osDe(yard, vehicleId)));
      assert.equal(nova.status, 201, JSON.stringify(nova.corpo));
      return nova.corpo.data.id as string;
    };
    const [dele, alheia, semBase] = [await registrar(viatura.a, patioA), await registrar(viatura.b, patioB), await registrar(viatura.semBase, patioA)];
    const viaturaDeFora = await h!.admin.vehicle.create({ data: { tenant_id: outraOrg, plate: placa(), model: "Guincho" } });
    const deOutraOrg = await h!.admin.damage.create({ data: {
      tenant_id: outraOrg, vehicle_id: viaturaDeFora.id, data: new Date("2026-12-01T10:00:00Z"), gravidade: "leve", descricao: "Risco", status: "registrado", discount_status: "no_driver",
    } });

    const lista = await chamar(deA, "GET", "/damages?limit=100");
    assert.equal(lista.status, 200, JSON.stringify(lista.corpo));
    assert.deepEqual(ids(lista.corpo), [dele, semBase].sort());
    assert.equal(lista.corpo.pagination.total, 2);
    assert.deepEqual(ids((await chamar(deA, "GET", `/damages?vehicle_id=${viatura.b}`)).corpo), []);
    assert.deepEqual(ids((await chamar(amplo, "GET", "/damages?limit=100")).corpo), [dele, alheia, semBase].sort());

    const linhaDe = (id: string) => h!.admin.damage.findFirstOrThrow({ where: { id } });
    const antes = [await linhaDe(alheia), await linhaDe(deOutraOrg.id)];
    const inexistente = randomUUID();
    const decisao = { client_action_id: randomUUID(), decision: "waive", reason: "Motivo registrado" };
    for (const [metodo, sufixo, corpo] of [
      ["GET", "", undefined], ["PATCH", "", { descricao: "Mudada por A" }], ["POST", "/discount-decision", decisao],
      ["GET", "/attachments", undefined], ["GET", `/attachments/${randomUUID()}/download`, undefined], ["DELETE", `/attachments/${randomUUID()}`, undefined],
    ] as const) {
      const nada = recusa(await chamar(deA, metodo, `/damages/${inexistente}${sufixo}`, corpo));
      assert.equal(nada[0], 404, `${metodo} ${sufixo}`);
      assert.deepEqual(recusa(await chamar(deA, metodo, `/damages/${alheia}${sufixo}`, corpo)), nada);
      assert.deepEqual(recusa(await chamar(amplo, metodo, `/damages/${deOutraOrg.id}${sufixo}`, corpo)), nada);
    }
    assert.deepEqual([await linhaDe(alheia), await linhaDe(deOutraOrg.id)], antes);
    assert.equal((await chamar(deB, "GET", `/damages/${alheia}`)).status, 200);
    assert.equal((await chamar(deA, "PATCH", `/damages/${dele}`, { descricao: "Mudada por A" })).status, 200);

    // Pela OS de outro pátio, ou por uma OS que usa outra viatura, a de fora responde como a inexistente.
    const [osDeB, osComA, osEmprestada] = [await osDe(patioB, viatura.b), await osDe(patioA, viatura.a), await osDe(patioA, viatura.b)];
    const total = await h!.admin.damage.count({ where: { tenant_id: org } });
    for (const os of [osDeB, osComA]) {
      const fora = await chamar(deA, "POST", "/damages", corpoDe(viatura.b, os));
      assert.equal(fora.status, 400, JSON.stringify(fora.corpo));
      assert.deepEqual(recusa(fora), recusa(await chamar(deA, "POST", "/damages", corpoDe(inexistente, os))));
    }
    assert.equal(await h!.admin.damage.count({ where: { tenant_id: org } }), total);
    const emprestada = await chamar(deA, "POST", "/damages", corpoDe(viatura.b, osEmprestada));
    assert.equal(emprestada.status, 201, JSON.stringify(emprestada.corpo));
    assert.equal((await chamar(deA, "GET", `/damages/${emprestada.corpo.data.id}`)).status, 200);
  });
}
