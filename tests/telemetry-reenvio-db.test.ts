import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// Reenvio de telemetria (resposta perdida depois da gravação): o app manda o mesmo lote de novo e o servidor
// tem de responder `already_applied`, gravando o que for novo no mesmo lote. App real, login de verdade, papel
// efêmero NOSUPERUSER NOBYPASSRLS.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("telemetria · reenvio do lote exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<SessaoRealHarness> | undefined;
  const harness = () => (harnessPromise ??= montarSessaoReal(connectionString));

  after(async () => {
    const h = await harnessPromise?.catch(() => undefined);
    if (h) await desmontarSessaoReal(h);
  });

  const evento = () => ({
    client_action_id: randomUUID(),
    eventType: "heartbeat",
    capturedAt: "2026-12-25T12:00:00.000Z",
    lat: -10,
    lng: -40,
  });

  test("telemetria · lote reenviado vira already_applied e o lote misto grava o novo", async () => {
    const h = await harness();
    const postura = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(postura, [{ rolsuper: false, rolbypassrls: false }]);

    const org = await novaOrganizacao(h, "reenvio", { roleKey: "field_technician" });
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    const permission = await ensurePermission(h.admin, "field_location:send");
    await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
    await h.admin.operatorProfile.create({
      data: {
        tenant_id: org.tenantId,
        user_id: org.userId,
        full_name: "Tecnico do reenvio",
      },
    });
    const sessao = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    // O consentimento entra pelo aceite do titular, como no app; o cadastro nunca nasce consentido.
    const aceite = await requestJson(h.baseUrl, "/api/v1/mobile/location-consent", {
      method: "POST",
      headers: portador(sessao.accessToken),
      body: {
        client_action_id: randomUUID(),
        decided_at: new Date(Date.now() + 1_000).toISOString(),
        text_version: "2026-11.b-san3-17.v1",
      },
    });
    assert.equal(aceite.status, 200, JSON.stringify(aceite.body));

    const enviar = async (events: ReturnType<typeof evento>[]) => {
      const response = await requestJson(h.baseUrl, "/api/v1/mobile/telemetry", {
        method: "POST",
        headers: portador(sessao.accessToken),
        body: { client_batch_id: randomUUID(), events },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const body = response.body as { data?: { results: { status: string }[] }; results?: { status: string }[] };
      return (body.data?.results ?? body.results ?? []).map((result) => result.status);
    };
    const gravados = async () => {
      const [row] = await h.admin.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM telemetry_events WHERE tenant_id = ${org.tenantId}::uuid
      `;
      return Number(row?.n ?? -1);
    };

    const primeiro = evento();
    assert.deepEqual(await enviar([primeiro]), ["accepted"]);
    assert.deepEqual(await enviar([primeiro]), ["already_applied"]);
    assert.equal(await gravados(), 1);

    const novo = evento();
    assert.deepEqual(await enviar([primeiro, novo]), ["already_applied", "accepted"]);
    assert.deepEqual(await enviar([primeiro, novo]), ["already_applied", "already_applied"]);
    assert.equal(await gravados(), 2);
  });
}
