import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

// Alcance por pátio na edição e na leitura do reboque, placa/isenção e cadastro de prestador pelo atalho do título.
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("b-cad-reboque-alcance (-db): exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  let h: SessaoRealHarness;
  let admin: any;
  let w: { org: string; a: { br: string; y: string }; b: { br: string; y: string } };
  let amplo: Record<string, string>;
  let soA: Record<string, string>;
  let soAUserId = "";
  let filialA: Record<string, string>;
  let filialAUserId = "";
  let sAB = "";
  let sB = "";

  async function call(headers: Record<string, string>, method: string, path: string, body?: unknown) {
    const response = await fetch(`${h.baseUrl}/api/v1${path}`, {
      method,
      headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json: any = {};
    try {
      json = JSON.parse(text);
    } catch {
      json = {};
    }
    return { status: response.status, data: json.data ?? json, reason: json.error?.reason ?? json.error?.code, body: json };
  }

  const Y = (y: string) => ({ type: "YARD", resourceId: y });
  const plate = () => `R${randomUUID().replaceAll("-", "").slice(0, 6)}`.toUpperCase();
  const supplier = async (headers: Record<string, string>, scopes: unknown[]) => {
    const created = await call(headers, "POST", "/suppliers", {
      name: `S ${randomUUID().slice(0, 8)}`,
      document: "12345678000190",
      phone: "11999990000",
      accessScopes: scopes,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.data.id as string;
  };
  const reboque = async (supplierId: string, yardId: string, extra: Record<string, unknown> = {}) => {
    const created = await call(amplo, "POST", "/provider-vehicles", { plate: plate(), kind: "RAMPA", supplierId, yardId, authorizedUntil: "2030-01-15", ...extra });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.data as { id: string; plate: string };
  };
  const linha = (id: string) => admin.providerVehicle.findUnique({ where: { id } });
  const snapshot = async (id: string) => {
    const v = await linha(id);
    return [v.yard_id, v.supplier_id, v.plate, v.is_active, v.kind, v.plate_duplicate_exempt];
  };

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    const { PERMISSION_CATALOG } = await import("../src/modules/core-saas/permissions/catalog.js");
    for (const key of ["tenant_admin", "operator"]) {
      const role = await ensureSharedGlobalRole(admin, { key });
      if (role.created) h.createdGlobalRoleIds.push(role.id);
    }
    const { tenantId: org } = await novaOrganizacao(h, "reb-alcance");
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    const local = async (label: string) => {
      const br = await admin.branch.create({ data: { tenant_id: org, name: `F${label}`, code: `F${label}${randomUUID().slice(0, 6)}` } });
      const y = await admin.yard.create({ data: { tenant_id: org, branch_id: br.id, name: `P${label}`, address: "x" } });
      return { br: br.id as string, y: y.id as string };
    };
    w = { org, a: await local("A"), b: await local("B") };
    const pessoa = async (nome: string, scope: Record<string, unknown>) => {
      const novo = await novoUsuario(h, org, nome, "tenant_admin");
      const role = await admin.role.findFirst({ where: { tenant_id: org, key: "tenant_admin" } });
      if ((await admin.rolePermission.count({ where: { role_id: role.id } })) === 0) {
        for (const key of PERMISSION_CATALOG) {
          const permission = await ensurePermission(admin, key);
          await admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
        }
      }
      await admin.userAccessScope.create({ data: { tenant_id: org, user_id: novo.userId, created_by: novo.userId, updated_by: novo.userId, ...scope } });
      const session = await entrar(h, { tenantId: org, email: novo.email, password: novo.password });
      return { headers: portador(session.accessToken), userId: novo.userId };
    };
    amplo = (await pessoa("amplo", { scope_type: "ORGANIZATION" })).headers;
    const restrito = await pessoa("soa", { scope_type: "YARD", yard_id: w.a.y });
    soA = restrito.headers;
    soAUserId = restrito.userId;
    const daFilial = await pessoa("filiala", { scope_type: "BRANCH", branch_id: w.a.br });
    filialA = daFilial.headers;
    filialAUserId = daFilial.userId;
    sAB = await supplier(amplo, [Y(w.a.y), Y(w.b.y)]);
    sB = await supplier(amplo, [Y(w.b.y)]);
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("A-01 pátio atual fora do alcance: PATCH de qualquer campo é 404 como inexistente, nada muda", async () => {
    const rB = await reboque(sAB, w.b.y);
    const before1 = await snapshot(rB.id);
    for (const body of [{ isActive: false }, { supplierId: sAB }, { kind: "MUNK" }, { yardId: w.a.y }, { renewAuthorization: true }]) {
      const got = await call(soA, "PATCH", `/provider-vehicles/${rB.id}`, body);
      assert.equal(got.status, 404, `${JSON.stringify(body)} ${JSON.stringify(got.body)}`);
      assert.equal(got.reason, "not_found");
    }
    assert.deepEqual(await snapshot(rB.id), before1);
  });

  test("A-02 destino fora do alcance ou prestador invisível: 404, nada muda; dentro do alcance funciona", async () => {
    const rA = await reboque(sAB, w.a.y);
    const before1 = await snapshot(rA.id);
    const move = await call(soA, "PATCH", `/provider-vehicles/${rA.id}`, { yardId: w.b.y });
    assert.equal(move.status, 404, JSON.stringify(move.body));
    assert.equal(move.reason, "yard_not_found");
    const swap = await call(soA, "PATCH", `/provider-vehicles/${rA.id}`, { supplierId: sB });
    assert.equal(swap.status, 404, JSON.stringify(swap.body));
    assert.equal(swap.reason, "supplier_not_found");
    assert.deepEqual(await snapshot(rA.id), before1);
    // Decisão do dono de 12/12 ("vê, mas não edita"): quem só tem o pátio não edita a viatura; quem tem a filial edita.
    const soPatio = await call(soA, "PATCH", `/provider-vehicles/${rA.id}`, { kind: "MUNK" });
    assert.deepEqual([soPatio.status, soPatio.reason], [403, "branch_scope_forbidden"], JSON.stringify(soPatio.body));
    assert.deepEqual(await snapshot(rA.id), before1);
    const ok = await call(filialA, "PATCH", `/provider-vehicles/${rA.id}`, { kind: "MUNK" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  test("A-03 leitura: quem é do pátio A não vê o reboque do pátio B na lista nem no detalhe", async () => {
    const rA = await reboque(sAB, w.a.y);
    const rB = await reboque(sAB, w.b.y);
    const detail = await call(soA, "GET", `/provider-vehicles/${rB.id}`);
    assert.equal(detail.status, 404, JSON.stringify(detail.body));
    const list = await call(soA, "GET", "/provider-vehicles?limit=100");
    assert.equal(list.status, 200);
    const ids = (list.body.items as any[]).map((item: any) => item.id);
    assert.ok(ids.includes(rA.id));
    assert.ok(!ids.includes(rB.id));
    assert.equal((await call(amplo, "GET", `/provider-vehicles/${rB.id}`)).status, 200);
    // O antigo sem pátio e sem filial é da organização: o do pátio vê (se vê o prestador), mas só a organização edita.
    const legado = (supplier_id: string) => admin.providerVehicle.create({ data: { tenant_id: w.org, supplier_id, plate: plate(), kind: "RAMPA" } });
    const visivel = await legado(sAB);
    const invisivel = await legado(sB);
    assert.equal((await call(soA, "GET", `/provider-vehicles/${visivel.id}`)).status, 200);
    assert.equal((await call(soA, "PATCH", `/provider-vehicles/${visivel.id}`, { kind: "MUNK" })).status, 403);
    assert.equal((await linha(visivel.id)).kind, "RAMPA");
    assert.equal((await call(amplo, "PATCH", `/provider-vehicles/${visivel.id}`, { kind: "MUNK" })).status, 200);
    assert.equal((await call(soA, "PATCH", `/provider-vehicles/${invisivel.id}`, { kind: "MUNK" })).status, 404);
    assert.equal((await linha(invisivel.id)).kind, "RAMPA");
  });

  test("A-04 serviço de criação: pátio fora do alcance e prestador de fora da organização são 404, nada gravado", async () => {
    const { createDefaultProviderVehicleService } = await import("../src/modules/provider-vehicles/provider-vehicle.service.js");
    const service = await createDefaultProviderVehicleService();
    const actor = { tenantId: w.org, userId: filialAUserId, roles: ["tenant_admin" as const], permissions: ["provider_vehicles:create" as const] };
    const p = plate();
    const base = { plate: p, kind: "RAMPA", authorized_until: "2030-01-15" };
    await assert.rejects(() => service.create(actor, { ...base, supplier_id: sAB, yard_id: w.b.y }), (e: any) => e.statusCode === 404 && e.reason === "yard_not_found");
    await assert.rejects(() => service.create(actor, { ...base, supplier_id: sB, yard_id: w.a.y }), (e: any) => e.statusCode === 404 && e.reason === "supplier_not_found");
    await assert.rejects(() => service.create(actor, { ...base, supplier_id: randomUUID(), yard_id: w.a.y }), (e: any) => e.statusCode === 404 && e.reason === "supplier_not_found");
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.org, plate: p } }), 0);
    await assert.rejects(() => service.create({ ...actor, userId: soAUserId }, { ...base, supplier_id: sAB, yard_id: w.a.y }), (e: any) => e.statusCode === 403 && e.reason === "branch_scope_forbidden");
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.org, plate: p } }), 0);
    const ok = await service.create(actor, { ...base, supplier_id: sAB, yard_id: w.a.y });
    assert.equal(ok.yardId, w.a.y);
  });

  test("A-05 retirar fornecedor ou pátio por null/vazio é recusado; o legado sem eles segue editável", async () => {
    const rA = await reboque(sAB, w.a.y);
    const before1 = await snapshot(rA.id);
    for (const body of [{ supplierId: null }, { yardId: null }, { supplierId: "" }, { yard_id: "  " }]) {
      const got = await call(amplo, "PATCH", `/provider-vehicles/${rA.id}`, body);
      assert.equal(got.status, 422, `${JSON.stringify(body)} ${JSON.stringify(got.body)}`);
      assert.equal(got.reason, "provider_vehicle_incomplete");
    }
    assert.deepEqual(await snapshot(rA.id), before1);
    const legado = await admin.providerVehicle.create({ data: { tenant_id: w.org, plate: plate(), kind: "RAMPA" } });
    const got = await call(amplo, "PATCH", `/provider-vehicles/${legado.id}`, { supplierId: null, yardId: null, kind: "MUNK" });
    assert.equal(got.status, 200, JSON.stringify(got.body));
  });

  test("validade lida divergente e tipo inválido não alteram o reboque no banco", async () => {
    const item = await reboque(sAB, w.a.y);
    const before = (await linha(item.id)).authorized_until.toISOString();
    for (const [expected, status, reason] of [["2030-01-14", 409, "authorization_changed"], [42, 400, "invalid_date"], ["1", 400, "invalid_date"], ["12/25/2026", 400, "invalid_date"], ["2099-02-30", 400, "invalid_date"]] as const) {
      const got = await call(amplo, "PATCH", `/provider-vehicles/${item.id}`, { expected_authorized_until: expected, authorized_until: "2030-03-01" });
      assert.equal(got.status, status, JSON.stringify(got.body));
      assert.equal(got.reason, reason);
      assert.equal((await linha(item.id)).authorized_until.toISOString(), before);
    }
  });
  test("I-04 trocar a placa de um reboque isento derruba a isenção na mesma gravação", async () => {
    const p = plate();
    const base = { tenant_id: w.org, plate: p, kind: "RAMPA", supplier_id: sAB, yard_id: w.a.y, branch_id: w.a.br, plate_duplicate_exempt: true };
    const um = await admin.providerVehicle.create({ data: base });
    await admin.providerVehicle.create({ data: base });
    // Reenviar a MESMA placa (e outro campo) não trava o legado repetido nem muda a isenção.
    const same = await call(amplo, "PATCH", `/provider-vehicles/${um.id}`, { plate: p, kind: "MUNK" });
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.equal((await linha(um.id)).plate_duplicate_exempt, true);
    const next = plate();
    const changed = await call(amplo, "PATCH", `/provider-vehicles/${um.id}`, { plate: next });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await linha(um.id)).plate_duplicate_exempt, false);
    await assert.rejects(admin.providerVehicle.create({ data: { ...base, plate: next, plate_duplicate_exempt: false } }), /P2002|unique|23505/i);
  });

  test("S-01 editar prestador não deixa remover o último pátio/filial; o legado sem vínculo segue editável", async () => {
    const id = await supplier(amplo, [Y(w.a.y)]);
    const links = async () => (await admin.supplierAccessScope.findMany({ where: { supplier_id: id, is_active: true } })).map((l: any) => l.yard_id);
    const authority = await admin.jurisdictionProfile.create({ data: { tenant_id: w.org, name: `Órgão ${randomUUID().slice(0, 6)}`, scope: "MUNICIPAL" } });
    for (const accessScopes of [[], [{ type: "AUTHORITY", resourceId: authority.id }]]) {
      const got = await call(amplo, "PATCH", `/suppliers/${id}`, { notes: "n", accessScopes });
      assert.equal(got.status, 422, JSON.stringify(got.body));
      assert.equal(got.reason, "access_scope_requires_yard_or_branch");
    }
    assert.deepEqual(await links(), [w.a.y]);
    const legado = await admin.supplier.create({ data: { tenant_id: w.org, name: `Legado ${randomUUID().slice(0, 6)}` } });
    const got = await call(amplo, "PATCH", `/suppliers/${legado.id}`, { name: `Legado 2 ${randomUUID().slice(0, 6)}`, accessScopes: [] });
    assert.equal(got.status, 200, JSON.stringify(got.body));
  });

  test("T-01 título com fornecedor novo não cria prestador incompleto; com cadastro completo cria", async () => {
    const account = await admin.financialAccount.create({ data: { tenant_id: w.org, name: "Conta prevista", kind: "bank", currency: "BRL" } });
    const titulo = (party: Record<string, unknown>) =>
      call(amplo, "POST", "/financial-titles", { account_id: account.id, direction: "payable", party_type: "supplier", amount: 10, due_date: "2030-01-01", party });
    const name = `Rápido ${randomUUID().slice(0, 8)}`;
    const count = () => admin.supplier.count({ where: { tenant_id: w.org, name } });
    for (const [party, reason] of [
      [{ name }, "access_scope_required"],
      [{ name, accessScopes: [Y(w.a.y)] }, "supplier_incomplete"],
      [{ name, document: "55444333000100", accessScopes: [Y(w.a.y)] }, "supplier_incomplete"],
      [{ name, document: "55444333000100", phone: "11999990000" }, "access_scope_required"],
    ] as const) {
      const got = await titulo(party);
      assert.equal(got.status, 422, `${JSON.stringify(party)} ${JSON.stringify(got.body)}`);
      assert.equal(got.reason, reason);
    }
    assert.equal(await count(), 0);
    const ok = await titulo({ name, document: "99888777000190", phone: "11999990000", accessScopes: [Y(w.a.y)] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(await count(), 1);
    // Prestador que já existe (mesmo documento) segue sendo vinculado sem pedir cadastro completo.
    const reuso = await titulo({ name: "outro nome", document: "99888777000190" });
    assert.equal(reuso.status, 201, JSON.stringify(reuso.body));
  });

  // P-VOTOS-2512-41 (P1 do voto j1182f-2512, sonda P4) — CORRIDA: outra transação trava a linha do reboque e
  // troca o pátio enquanto o editor restrito ao pátio A faz o PATCH. O editor espera a trava, o serviço
  // RECONFERE o alcance dentro da transação (FOR UPDATE) e responde 404 sem gravar nada. Sem a reconferência
  // dentro da trava (mutação M1 do voto, que sobrevivia à suíte) este teste fica vermelho.
  test("P4-01 corrida: pátio muda enquanto o restrito edita (linha travada) => 404 e nada gravado", async () => {
    const r = await reboque(sAB, w.a.y);
    let pending: Promise<{ status: number; body: unknown }> | undefined;
    let waiting = 0;
    await admin.$transaction(
      async (tx: any) => {
        await tx.$queryRawUnsafe(`SELECT id FROM provider_vehicles WHERE id = $1::uuid FOR UPDATE`, r.id);
        pending = call(soA, "PATCH", `/provider-vehicles/${r.id}`, { kind: "MUNK" });
        // Janela de 25 s para o PATCH CHEGAR à trava: sob carga (CI com 4 arquivos simultâneos) a latência
        // do request varia segundos; com a janela curta da sonda (4 s) a corrida podia não ser exercitada
        // (medido: rodada B5 de n5erro500d-2512, waiting=0 com o servidor saturado). Observou o espera →
        // troca o pátio na hora; a trava fica segurada só o intervalo de uma sondagem (~100 ms).
        for (let i = 0; i < 250 && waiting === 0; i++) {
          await new Promise((res) => setTimeout(res, 100));
          const rows: any[] = await admin.$queryRawUnsafe(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          waiting = rows[0].n;
        }
        await tx.providerVehicle.update({
          where: { tenant_id_id: { tenant_id: w.org, id: r.id } },
          data: { yard_id: w.b.y, branch_id: w.b.br },
        });
      },
      { timeout: 60000 },
    );
    const got = await pending!;
    assert.ok(waiting > 0, "o PATCH do restrito precisa esperar a trava da linha (corrida não exercitada)");
    assert.equal(got.status, 404, JSON.stringify(got.body));
    assert.equal((await linha(r.id)).kind, "RAMPA");
  });
}
