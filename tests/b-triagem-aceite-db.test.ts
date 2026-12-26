import "dotenv/config";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import {
  COMPLETO, desmontarMundoTriagem, linha, linhasDa, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, novoServico, pedir, totalDeOs, type MundoTriagem,
} from "./helpers/triagem-mundo.js";

// O chamado nasce completo, uma vez só, com a OS, no aceite; e o processo leva o que a triagem completou.

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  test("TRI aceite exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  const connectionString = withApplicationName(databaseUrl, buildApplicationName("triagem-aceite"));
  process.env.DATABASE_URL = connectionString;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let promessa: Promise<MundoTriagem> | undefined;
  const mundo = () => (promessa ??= montarMundoTriagem(connectionString));
  after(async () => {
    const m = await promessa?.catch(() => undefined);
    if (m) await desmontarMundoTriagem(m);
  });

  const entrar = async (m: MundoTriagem, corpo: Record<string, unknown> = {}) => {
    const c = await novaCredencial(m, m.unidade);
    assert.equal((await pedir(m, c, { ...COMPLETO, plate: novaPlaca(), ...corpo })).status, 200);
    return (await linhasDa(m, c))[0]!;
  };
  const aceitar = (m: MundoTriagem, id: string) => noConsole(m, m.gestor, "POST", `/${id}/receive`);
  const triar = async (m: MundoTriagem, id: string, corpo: Record<string, unknown>) =>
    noConsole(m, m.gestor, "PATCH", `/${id}/triage`, { expectedUpdatedAt: (await linha(m, id)).updated_at.toISOString(), ...corpo });

  const FALTAS = [
    ["ownerName", "owner_name", "Pessoa Sintética"],
    ["plate", "plate", "nova"],
    ["vehicleModel", "vehicle_model", "Modelo Sintético"],
    ["vehicleColor", "vehicle_color", "Prata"],
    ["yardId", "yard", "p1"],
    ["serviceCatalogId", "service", "servico"],
  ] as const;
  for (const [campo, falta, valor] of FALTAS) {
    test(`TRI aceite: sem ${falta} o aceite responde 422 com o nome do que falta e nada nasce; completado, passa`, async () => {
      const m = await mundo();
      const pedido = await entrar(m);
      const os = await totalDeOs(m);
      assert.equal((await triar(m, pedido.id, { [campo]: null })).status, 200);
      const recusado = await aceitar(m, pedido.id);
      assert.deepEqual([recusado.status, recusado.body.error.reason, recusado.body.error.pendingFields], [422, "triage_incomplete", [falta]]);
      assert.deepEqual([(await linha(m, pedido.id)).status, await totalDeOs(m)], ["OPEN", os]);
      const completo = valor === "nova" ? novaPlaca() : valor === "p1" ? m.p1 : valor === "servico" ? m.servico : valor;
      assert.equal((await triar(m, pedido.id, { [campo]: completo })).status, 200);
      const aceito = await aceitar(m, pedido.id);
      assert.equal(aceito.status, 200, JSON.stringify(aceito.body));
      const gravado = await linha(m, pedido.id);
      assert.equal(gravado.status, "RECEIVED");
      const ordem = await m.h.admin.workOrder.findUniqueOrThrow({ where: { id: gravado.work_order_id! } });
      assert.equal(ordem.tenant_id, m.org);
      assert.equal(await totalDeOs(m), os + 1);
    });
  }

  test("TRI aceite: sem local só avisa, e o aceite passa", async () => {
    const m = await mundo();
    const pedido = await entrar(m, { location: undefined });
    const detalhe = await noConsole(m, m.gestor, "GET", `/${pedido.id}`);
    assert.deepEqual(detalhe.body.data.pendingFields, ["location"]);
    assert.equal((await aceitar(m, pedido.id)).status, 200);
  });

  test("TRI aceite: serviço inativo ou sem perfil de custódia e pátio desativado contam como falta", async () => {
    const m = await mundo();
    const semCustodia = await novoServico(m.h.admin, m.org, null, false);
    const pedido = await entrar(m, {});
    await m.h.admin.$executeRaw`UPDATE authority_removal_requests SET service_catalog_id = ${semCustodia}::uuid, yard_id = ${m.inativo}::uuid WHERE id = ${pedido.id}::uuid`;
    const r = await aceitar(m, pedido.id);
    assert.deepEqual([r.status, r.body.error.pendingFields], [422, ["yard", "service"]]);
  });

  test("TRI aceite: dez pares de aceites simultâneos dão uma OS e um só vencedor", async () => {
    const m = await mundo();
    for (let volta = 0; volta < 10; volta += 1) {
      const pedido = await entrar(m);
      const os = await totalDeOs(m);
      const r = await Promise.all([aceitar(m, pedido.id), aceitar(m, pedido.id)]);
      assert.deepEqual(r.map((item) => item.status).sort(), [200, 409], JSON.stringify(r.map((item) => item.body.error)));
      assert.equal(r.find((item) => item.status === 409)!.body.error.reason, "call_already_received");
      assert.equal(await totalDeOs(m), os + 1);
    }
  });

  test("TRI aceite: aceites simultâneos de pedidos diferentes não repetem o número da OS", async () => {
    const m = await mundo();
    const pedidos = [await entrar(m), await entrar(m), await entrar(m)];
    const r = await Promise.all(pedidos.map((pedido) => aceitar(m, pedido.id)));
    assert.deepEqual(r.map((item) => item.status), [200, 200, 200], JSON.stringify(r.map((item) => item.body.error)));
  });

  test("TRI aceite: a triagem com a leitura velha responde 409 com o estado novo, e não grava", async () => {
    const m = await mundo();
    const pedido = await entrar(m);
    const lido = pedido.updated_at.toISOString();
    assert.equal((await triar(m, pedido.id, { vehicleColor: "Azul" })).status, 200);
    const velha = await noConsole(m, m.gestor, "PATCH", `/${pedido.id}/triage`, { expectedUpdatedAt: lido, vehicleColor: "Verde" });
    assert.deepEqual([velha.status, velha.body.error.reason, velha.body.error.current?.vehicleColor], [409, "request_changed", "Azul"]);
    assert.equal((await linha(m, pedido.id)).vehicle_color, "Azul");
  });

  test("TRI aceite: a auditoria da triagem leva só o nome dos campos", async () => {
    const m = await mundo();
    const pedido = await entrar(m);
    await triar(m, pedido.id, { ownerName: "Nome Que Não Vaza" });
    const registros = await m.h.admin.$queryRaw<Array<{ texto: string }>>`SELECT row_to_json(a)::text AS texto FROM audit_logs a WHERE a.tenant_id = ${m.org}::uuid`;
    const daTriagem = registros.filter((r) => r.texto.includes(pedido.id));
    assert.ok(daTriagem.some((r) => r.texto.includes("ownerName")));
    assert.ok(!daTriagem.some((r) => r.texto.includes("Nome Que Não Vaza")));
  });

  test("TRI aceite: pedido antigo que já tem OS é aceito como está e não cria a segunda", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const ordem = await m.h.admin.workOrder.create({ data: { tenant_id: m.org, code: `ANT-${novaPlaca()}`, title: "OS anterior" } });
    const [antigo] = await m.h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_removal_requests (tenant_id, credential_id, plate, yard_id, work_order_id, status)
      VALUES (${m.org}::uuid, ${c}::uuid, ${novaPlaca()}, ${m.p1}::uuid, ${ordem.id}::uuid, 'OPEN') RETURNING id::text`;
    const os = await totalDeOs(m);
    const r = await aceitar(m, antigo!.id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([(await linha(m, antigo!.id)).work_order_id, await totalDeOs(m)], [ordem.id, os]);
  });

  test("TRI aceite: o processo nasce com proprietário, modelo e cor da triagem", async () => {
    const m = await mundo();
    const pedido = await entrar(m, { ownerName: undefined, vehicle: undefined });
    await triar(m, pedido.id, { ownerName: "Pessoa Triada", vehicleModel: "Modelo Triado", vehicleColor: "Vinho" });
    assert.equal((await aceitar(m, pedido.id)).status, 200);
    const os = (await linha(m, pedido.id)).work_order_id!;
    await m.h.admin.$executeRaw`UPDATE work_orders SET status = 'completed', completed_at = now() WHERE id = ${os}::uuid`;
    const { reconcileTenantRemovals } = await import("../src/modules/impound/impound.reconcile.service.js");
    const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
    await reconcileTenantRemovals(m.h.client, m.org, await createDefaultImpoundService(), new Date());
    const [processo] = await m.h.admin.$queryRaw<unknown[]>`
      SELECT owner_name, vehicle_model, vehicle_color, vehicle_plate FROM impound_processes WHERE tenant_id = ${m.org}::uuid AND service_order_id = ${os}::uuid`;
    assert.deepEqual(processo, { owner_name: "Pessoa Triada", vehicle_model: "Modelo Triado", vehicle_color: "Vinho", vehicle_plate: pedido.plate });
  });
}
