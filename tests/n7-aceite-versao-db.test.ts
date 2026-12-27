import assert from "node:assert/strict";
import test, { after } from "node:test";

import { assertApplicationNamePropagated, buildApplicationName, waitForOwnAdvisoryWaiters, withApplicationName } from "./helpers/pg-barrier.js";
import {
  COMPLETO, desmontarMundoTriagem, linha, linhasDa, montarMundoTriagem, noConsole,
  novaCredencial, novaPlaca, pedir, pessoa, totalDeOs, type MundoTriagem, type Resposta,
} from "./helpers/triagem-mundo.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "Defina DATABASE_URL para um PostgreSQL migrado.");
const appName = buildApplicationName("n7-aceite-versao");
const connectionString = withApplicationName(databaseUrl, appName);
process.env.DATABASE_URL = connectionString;
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

let promessa: Promise<MundoTriagem> | undefined;
const mundo = () => (promessa ??= montarMundoTriagem(connectionString));
after(async () => {
  const m = await promessa?.catch(() => undefined);
  if (m) await desmontarMundoTriagem(m);
});

async function entrar(m: MundoTriagem) {
  const credencial = await novaCredencial(m, m.unidade);
  const pedido = await pedir(m, credencial, { ...COMPLETO, plate: novaPlaca() });
  assert.equal(pedido.status, 200, JSON.stringify(pedido.body));
  const [gravado] = await linhasDa(m, credencial);
  assert.ok(gravado?.plate);
  return { id: gravado.id, plate: gravado.plate };
}

test("T10 detalhe serializa timestamptz(6) no mesmo milissegundo usado no aceite", async () => {
  const m = await mundo();
  const { id } = await entrar(m);
  await m.h.admin.$executeRaw`
    UPDATE authority_removal_requests SET updated_at = '2026-12-26T18:00:00.123987Z'::timestamptz
    WHERE tenant_id = ${m.org}::uuid AND id = ${id}::uuid`;
  const lido = await noConsole(m, m.gestor, "GET", `/${id}`);
  assert.equal(lido.status, 200, JSON.stringify(lido.body));
  assert.equal(lido.body.data.updatedAt, "2026-12-26T18:00:00.123Z");
  const osAntes = await totalDeOs(m);

  const aceito = await noConsole(m, m.gestor, "POST", `/${id}/receive`, { expectedUpdatedAt: lido.body.data.updatedAt });
  assert.equal(aceito.status, 200, JSON.stringify(aceito.body));
  assert.equal((await linha(m, id)).status, "RECEIVED");
  assert.equal(await totalDeOs(m), osAntes + 1);
});

test("T11 triagem de outra pessoa na fila da placa invalida o aceite antes da escrita", async () => {
  const m = await mundo();
  await assertApplicationNamePropagated(m.h.client, appName);
  const editor = await pessoa(m, "manager", "empresa");
  const { id, plate } = await entrar(m);
  const lido = await noConsole(m, m.gestor, "GET", `/${id}`);
  assert.equal(lido.status, 200, JSON.stringify(lido.body));
  const expectedUpdatedAt = lido.body.data.updatedAt;
  const osAntes = await totalDeOs(m);
  const { acquireNamedLockExclusive } = await import("../src/database/financial-period-lock.js");
  const lockKey = `authority_removal_plate:${m.org}:${plate}`;
  const esperar = (minWaiters: number) => waitForOwnAdvisoryWaiters(m.h.admin, {
    applicationName: appName, lockKey, minWaiters, label: "edição antes do aceite",
  });
  let edicao: Promise<Resposta> | undefined;
  let aceite: Promise<Resposta> | undefined;
  try {
    await m.h.admin.$transaction(async (tx) => {
      await acquireNamedLockExclusive(tx, lockKey);
      edicao = noConsole(m, editor, "PATCH", `/${id}/triage`, { expectedUpdatedAt, vehicleColor: "Azul" });
      await esperar(1);
      aceite = noConsole(m, m.gestor, "POST", `/${id}/receive`, { expectedUpdatedAt });
      await esperar(2);
    }, { timeout: 30_000 });
  } finally {
    await Promise.allSettled([edicao, aceite]);
  }
  const editado = await edicao;
  const recusado = await aceite;
  assert.ok(editado && recusado);
  assert.equal(editado.status, 200, JSON.stringify(editado.body));
  assert.notEqual(editado.body.data.updatedAt, expectedUpdatedAt);
  assert.deepEqual([recusado.status, recusado.body.error?.reason, recusado.body.error?.current?.updatedAt],
    [409, "request_changed", editado.body.data.updatedAt]);
  const gravado = await linha(m, id);
  assert.deepEqual([gravado.status, gravado.vehicle_color, gravado.work_order_id], ["OPEN", "Azul", null]);
  assert.equal(gravado.updated_at.toISOString(), editado.body.data.updatedAt);
  assert.equal(await totalDeOs(m), osAntes);
  const recebimentos = await m.h.admin.auditLog.count({
    where: { tenant_id: m.org, entity_id: id, action: "authority_removal.received" },
  });
  assert.equal(recebimentos, 0);
});
