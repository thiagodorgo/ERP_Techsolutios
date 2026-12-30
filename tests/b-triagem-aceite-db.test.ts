import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { novaPessoa } from "./helpers/work-order-yard.js";
import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import {
  aceitarRevisado, COMPLETO, desmontarMundoTriagem, linha, linhasDa, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, novaUnidade, novoServico, pedir, pessoa, totalDeOs, type MundoTriagem,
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
  const aceitar = (m: MundoTriagem, id: string) => aceitarRevisado(m, m.gestor, id);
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

  test("T-36' · admin nominal recebe e a concessão individual habilita Receber", async () => {
    const m = await mundo();
    const admin = await pessoa(m, "tenant_admin", "empresa");
    const viewer = await novaPessoa(m.h, m.org, "viewer", "empresa");
    const adminCall = await entrar(m);
    const viewerCall = await entrar(m);
    const initialOrders = await totalDeOs(m);

    const nominal = await aceitarRevisado(m, admin, adminCall.id);
    assert.equal(nominal.status, 200, JSON.stringify(nominal.body));
    const denied = await noConsole(m, viewer, "POST", `/${viewerCall.id}/receive`);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.error.reason, "permission_required");
    assert.equal((await linha(m, viewerCall.id)).status, "OPEN");
    assert.equal(await totalDeOs(m), initialOrders + 1);

    const grant = await fetch(`${m.h.baseUrl}/api/v1/users/${viewer.userId}/permission-grants`, {
      method: "POST",
      headers: { ...admin.headers, "content-type": "application/json" },
      body: JSON.stringify({
        permission: "authority_removals:receive",
        effect: "allow",
        reason: "Atendimento na triagem",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    });
    assert.equal(grant.status, 200, await grant.text());
    const revoked = await noConsole(m, viewer, "POST", `/${viewerCall.id}/receive`);
    assert.equal(revoked.status, 401, JSON.stringify(revoked.body));
    assert.equal(revoked.body.error.reason, "session_inactive");
    const received = await aceitarRevisado(m, await viewer.entrarNovamente(), viewerCall.id);
    assert.equal(received.status, 200, JSON.stringify(received.body));
    for (const call of [adminCall, viewerCall]) {
      const stored = await linha(m, call.id);
      assert.equal(stored.status, "RECEIVED");
      assert.ok(stored.work_order_id);
    }
    assert.equal(await totalDeOs(m), initialOrders + 2);
  });

  test("TRI fila: o filtro de pendências concorda com o detalhe para textos invisíveis herdados", async () => {
    const m = await mundo();
    const pedido = await entrar(m);
    const invisible = "\u200B\u007F\u3164\u{E0100}";
    const legacy = { owner_name: invisible, address: invisible, location_note: invisible, latitude: null, longitude: null };
    await m.h.admin.authorityRemovalRequest.update({ where: { id: pedido.id }, data: legacy });

    const detail = await noConsole(m, m.gestor, "GET", `/${pedido.id}`);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.data.pendingFields, ["owner_name", "location"]);
    const pending = await noConsole(m, m.gestor, "GET", "?pending=true&limit=200");
    assert.equal(pending.status, 200);
    assert.ok(pending.body.data.some((row: { id: string }) => row.id === pedido.id));

    const fixed = await triar(m, pedido.id, { ownerName: "João", address: "Praça São João", vehicleColor: "🩶" });
    assert.equal(fixed.status, 200);
    assert.deepEqual(fixed.body.data.pendingFields, []);
    const ready = await noConsole(m, m.gestor, "GET", "?pending=false&limit=200");
    assert.equal(ready.status, 200);
    assert.ok(ready.body.data.some((row: { id: string }) => row.id === pedido.id));
  });

  test("TRI aceite: local invisível impede a OS até a triagem completar o local", async () => {
    const m = await mundo();
    const pedido = await entrar(m, { location: "\u200B" });
    const os = await totalDeOs(m);
    const detalhe = await noConsole(m, m.gestor, "GET", `/${pedido.id}`);
    assert.deepEqual(detalhe.body.data.pendingFields, ["location"]);
    const recusado = await aceitar(m, pedido.id);
    assert.deepEqual([recusado.status, recusado.body.error.reason, recusado.body.error.pendingFields],
      [422, "triage_incomplete", ["location"]]);
    assert.deepEqual([(await linha(m, pedido.id)).status, await totalDeOs(m)], ["OPEN", os]);
    assert.equal((await triar(m, pedido.id, { latitude: 0, longitude: 0 })).status, 200);
    assert.equal((await aceitar(m, pedido.id)).status, 200);
    assert.equal(await totalDeOs(m), os + 1);
  });

  test("TRI aceite: serviço inativo ou sem perfil de custódia e pátio desativado contam como falta", async () => {
    const m = await mundo();
    const semCustodia = await novoServico(m.h.admin, m.org, null, false);
    const pedido = await entrar(m, {});
    await m.h.admin.$executeRaw`UPDATE authority_removal_requests SET service_catalog_id = ${semCustodia}::uuid, yard_id = ${m.inativo}::uuid WHERE id = ${pedido.id}::uuid`;
    const r = await aceitar(m, pedido.id);
    assert.deepEqual([r.status, r.body.error.pendingFields], [422, ["yard", "service"]]);
  });

  test("TRI aceite: operadores recebem apenas pedidos completos do próprio pátio", async () => {
    const m = await mundo();
    const operadores = [await pessoa(m, "operator", { patios: [m.p1] }), await pessoa(m, "operator", { patios: [m.p2] })];
    const credenciais = [await novaCredencial(m, m.unidade), await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2))];
    const pedidos = [];
    for (const credencial of credenciais) {
      const criado = await pedir(m, credencial, { ...COMPLETO, plate: novaPlaca() });
      assert.equal(criado.status, 200, JSON.stringify(criado.body));
      pedidos.push((await linhasDa(m, credencial))[0]!);
    }
    const inicial = await totalDeOs(m);
    const outroTenant = await novaPessoa(m.h, m.outraOrg, "operator", "empresa");
    const semPermissao = [await pessoa(m, "viewer", "empresa"), await pessoa(m, "field_technician", "empresa")];
    for (const quem of semPermissao) {
      assert.equal((await noConsole(m, quem, "POST", `/${pedidos[0]!.id}/receive`)).status, 403);
    }
    for (const quem of [operadores[1]!, outroTenant]) {
      const oculto = await noConsole(m, quem, "POST", `/${pedidos[0]!.id}/receive`);
      const inexistente = await noConsole(m, quem, "POST", `/${randomUUID()}/receive`);
      assert.equal(oculto.status, 404);
      assert.deepEqual(oculto, inexistente);
      const fila = await noConsole(m, quem, "GET", "?status=OPEN&limit=100");
      assert.equal(fila.status, 200);
      assert.ok(!fila.body.data.some((item: { id: string }) => item.id === pedidos[0]!.id));
    }
    assert.equal(await totalDeOs(m), inicial);
    for (const pedido of pedidos) {
      const atual = await linha(m, pedido.id);
      assert.deepEqual([atual.status, atual.work_order_id], ["OPEN", null]);
    }
    for (const [i, pedido] of pedidos.entries()) {
      const operador = operadores[i]!;
      const antes = await noConsole(m, operador, "GET", "?status=OPEN&limit=100");
      assert.equal(antes.status, 200);
      assert.ok(antes.body.data.some((item: { id: string }) => item.id === pedido.id));
      const recebido = await aceitarRevisado(m, operador, pedido.id);
      assert.equal(recebido.status, 200, JSON.stringify(recebido.body));
      assert.equal(recebido.body.data.id, pedido.id);
      assert.equal(recebido.body.data.status, "RECEIVED");
      const gravado = await linha(m, pedido.id);
      assert.equal(gravado.status, "RECEIVED");
      assert.ok(gravado.work_order_id);
      assert.equal(await totalDeOs(m), inicial + i + 1);
      const repetido = await aceitarRevisado(m, operador, pedido.id);
      assert.deepEqual([repetido.status, repetido.body.error.reason], [409, "call_already_received"]);
      assert.equal((await linha(m, pedido.id)).work_order_id, gravado.work_order_id);
      assert.equal(await totalDeOs(m), inicial + i + 1);
      const depois = await noConsole(m, operador, "GET", "?status=OPEN&limit=100");
      assert.equal(depois.status, 200);
      assert.ok(!depois.body.data.some((item: { id: string }) => item.id === pedido.id));
    }
  });

  test("TRI aceite: preferências de alarme são pessoais nas rotas GET e PUT", async () => {
    const m = await mundo();
    const usuarios = [await pessoa(m, "operator", { patios: [m.p1] }), await pessoa(m, "operator", { patios: [m.p2] })];
    for (const usuario of usuarios) {
      const inicial = await noConsole(m, usuario, "GET", "/preferences");
      assert.deepEqual([inicial.status, inicial.body], [200, { data: { alarmSound: false } }]);
    }
    const salvo = await noConsole(m, usuarios[0]!, "PUT", "/preferences", { alarmSound: true });
    assert.deepEqual([salvo.status, salvo.body], [200, { data: { alarmSound: true } }]);
    for (const [i, usuario] of usuarios.entries()) {
      const relido = await noConsole(m, usuario, "GET", "/preferences");
      assert.deepEqual([relido.status, relido.body], [200, { data: { alarmSound: i === 0 } }]);
    }
    const outro = await noConsole(m, usuarios[1]!, "PUT", "/preferences", { alarmSound: true });
    assert.deepEqual([outro.status, outro.body], [200, { data: { alarmSound: true } }]);
    const primeiro = await noConsole(m, usuarios[0]!, "PUT", "/preferences", { alarmSound: false });
    assert.deepEqual([primeiro.status, primeiro.body], [200, { data: { alarmSound: false } }]);
    const relido = await noConsole(m, usuarios[1]!, "GET", "/preferences");
    assert.deepEqual([relido.status, relido.body], [200, { data: { alarmSound: true } }]);
  });

  test("T-C04-db: reenvio com a mesma chave devolve a mesma OS; outra chave recebe 409", async () => {
    const m = await mundo();
    const pedido = await entrar(m);
    const path = `/${pedido.id}/receive`;
    const os = await totalDeOs(m);
    const key = randomUUID();
    const body = { client_action_id: key, expectedUpdatedAt: pedido.updated_at.toISOString() };

    const first = await noConsole(m, m.gestor, "POST", path, body);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.data.workOrderId);
    const received = await linha(m, pedido.id);
    assert.equal(received.work_order_id, first.body.data.workOrderId);

    const replay = await noConsole(m, m.gestor, "POST", path, body);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.data.workOrderId, first.body.data.workOrderId);
    assert.equal(replay.body.data.receivedAt, first.body.data.receivedAt);

    const conflict = await noConsole(m, m.gestor, "POST", path, { ...body, client_action_id: randomUUID() });
    assert.deepEqual([conflict.status, conflict.body.error.reason], [409, "call_already_received"]);
    assert.deepEqual(await linha(m, pedido.id), received);
    assert.equal(await totalDeOs(m), os + 1);
    const audits = await m.h.admin.auditLog.count({
      where: { tenant_id: m.org, entity_id: pedido.id, action: "authority_removal.received" },
    });
    assert.equal(audits, 1);
  });

  test("P-TRIAGEM-VERSAO: aceite exige revisão e preserva pedido e OS quando a revisão ficou antiga", async () => {
    const m = await mundo();
    const pedido = await entrar(m);
    const os = await totalDeOs(m);
    const rota = `/${pedido.id}/receive`;
    const ausente = await noConsole(m, m.gestor, "POST", rota, {});
    assert.deepEqual([ausente.status, ausente.body.error.reason], [400, "expected_updated_at_required"]);
    const revisao = pedido.updated_at.toISOString();
    const salvo = await triar(m, pedido.id, { vehicleColor: "Verde" });
    assert.equal(salvo.status, 200);
    assert.equal(salvo.body.data.updatedAt, (await linha(m, pedido.id)).updated_at.toISOString());
    const antigo = await noConsole(m, m.gestor, "POST", rota, { expectedUpdatedAt: revisao });
    assert.deepEqual([antigo.status, antigo.body.error.reason], [409, "request_changed"]);
    assert.equal((await linha(m, pedido.id)).status, "OPEN");
    assert.equal(await totalDeOs(m), os);
    assert.equal((await noConsole(m, m.gestor, "POST", rota, { expectedUpdatedAt: salvo.body.data.updatedAt })).status, 200);
    assert.equal(await totalDeOs(m), os + 1);
  });

  test("P-TRIAGEM-VERSAO: juntar exige as duas revisões antes de mudar a origem", async () => {
    const m = await mundo();
    const origem = await entrar(m, { plate: null });
    const destino = await entrar(m);
    const rota = `/${origem.id}/merge`;
    const revisaoDaOrigem = origem.updated_at.toISOString();
    const revisaoDoDestino = destino.updated_at.toISOString();
    for (const revisoes of [{ expectedUpdatedAt: revisaoDaOrigem }, { targetExpectedUpdatedAt: revisaoDoDestino }]) {
      const resultado = await noConsole(m, m.gestor, "POST", rota, { targetCallId: destino.id, ...revisoes });
      assert.deepEqual([resultado.status, resultado.body.error.reason], [400, "expected_updated_at_required"]);
    }
    const antes = await linha(m, origem.id);
    assert.deepEqual([antes.status, antes.merged_into_id], ["OPEN", null]);
    const resultado = await noConsole(m, m.gestor, "POST", rota, {
      targetCallId: destino.id, expectedUpdatedAt: revisaoDaOrigem, targetExpectedUpdatedAt: revisaoDoDestino,
    });
    assert.equal(resultado.status, 200);
    assert.equal((await linha(m, origem.id)).merged_into_id, destino.id);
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
