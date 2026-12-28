import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import {
  COMPLETO, desmontarMundoTriagem, linha, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, type MundoTriagem,
} from "./helpers/triagem-mundo.js";

const databaseUrl = process.env.DATABASE_URL;
const SEGREDO = "segredo-sintetico-do-recibo";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

if (!databaseUrl) {
  test("B2 recibo exige PostgreSQL migrado", { skip: "Defina DATABASE_URL." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";

  let mundo: Promise<MundoTriagem> | undefined;
  const montar = () => (mundo ??= montarMundoTriagem(databaseUrl));
  after(async () => {
    const m = await mundo?.catch(() => undefined);
    if (m) await desmontarMundoTriagem(m);
  });

  async function comApp<T>(m: MundoTriagem, rodar: (app: string) => Promise<T>, semDetalhe = false): Promise<T> {
    const { composeRuntimeApps } = await import("../src/runtime-apps.js");
    const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
    const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
    const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
    const { portalApp } = composeRuntimeApps(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
      sessionSecret: SEGREDO, tenantId: m.org,
      ...(semDetalhe ? { resolveMyRequestsService: async () => { throw new Error("Leitura indisponivel no teste"); } } : {}),
    });
    const server = portalApp.listen(0);
    try {
      return await rodar(await getBaseUrl(server));
    } finally {
      await closeServer(server);
    }
  }

  async function sessaoDe(m: MundoTriagem, credentialId: string) {
    const { PrismaAuthorityMobileSessionRepository } = await import("../src/modules/authority/authority-mobile-session.repository.js");
    const { signAuthorityMobileSession } = await import("../src/modules/authority/authority-mobile.session.js");
    const jti = randomUUID();
    await new PrismaAuthorityMobileSessionRepository(m.h.client).create({ tenantId: m.org, jti });
    return signAuthorityMobileSession({ jti, tenantId: m.org, credentialId }, { secret: SEGREDO });
  }

  async function noApp(app: string, sessao: string, body?: unknown) {
    const response = await fetch(`${app}/portal/v1/authority-mobile/removals`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-authority-session": sessao },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return JSON.parse(text).data;
  }

  async function linhaDaRef(m: MundoTriagem, ref: string) {
    const [row] = await m.h.admin.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM authority_removal_requests WHERE tenant_id = ${m.org}::uuid AND photo_target_ref = ${ref}::uuid`;
    assert.ok(row, "O recibo deve apontar para uma linha persistida");
    assert.notEqual(row.id, ref);
    return linha(m, row.id);
  }

  async function unir(m: MundoTriagem, origem: string, destino: string) {
    const r = await noConsole(m, m.gestor, "POST", `/${origem}/merge`, { targetCallId: destino });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  test("T-B2-01/T-B2-05: recibos de A, H2 e B sobrevivem a uniao, encerramento e nova instancia HTTP", async () => {
    const m = await montar();
    const autora = await novaCredencial(m, m.unidade);
    const outra = await novaCredencial(m, m.unidade);
    const [sessao, outraSessao] = [await sessaoDe(m, autora), await sessaoDe(m, outra)];
    const a = { ...COMPLETO, client_action_id: randomUUID() };
    const h2 = { ...a, location: "Informacao complementar de A" };
    const b = { ...COMPLETO, client_action_id: randomUUID(), plate: novaPlaca() };
    const c = { client_action_id: randomUUID(), plate: b.plate };
    const expected = await comApp(m, async (app) => {
      const primeiro = await noApp(app, sessao, a);
      assert.match(primeiro.photo_target_ref, UUID);
      assert.deepEqual(await noApp(app, sessao, a), { ...primeiro, result: "already_applied" });
      const complemento = await noApp(app, sessao, h2);
      assert.deepEqual(
        [complemento.result, complemento.joined, complemento.request.client_action_id, complemento.photo_target_ref],
        ["applied", true, a.client_action_id, primeiro.photo_target_ref],
      );
      const principal = await noApp(app, sessao, b);
      const unida = await noApp(app, outraSessao, c);
      assert.deepEqual(
        [unida.result, unida.joined, unida.request.client_action_id, unida.request.missing_fields],
        ["applied", false, c.client_action_id, ["owner_name", "vehicle_model", "vehicle_color", "location"]],
      );
      const refs = { a: primeiro.photo_target_ref, b: principal.photo_target_ref, c: unida.photo_target_ref };
      const outroComplemento = { ...c, location: "Complemento da outra credencial" };
      const reciboComplemento = await noApp(app, outraSessao, outroComplemento);
      assert.deepEqual([reciboComplemento.joined, reciboComplemento.photo_target_ref], [true, refs.c]);
      assert.equal(new Set(Object.values(refs)).size, 3);
      const [linhaA, linhaB, linhaC] = await Promise.all(Object.values(refs).map((ref) => linhaDaRef(m, ref)));
      assert.deepEqual([linhaA!.credential_id, linhaB!.credential_id, linhaC!.credential_id, linhaC!.merged_into_id], [autora, autora, outra, linhaB!.id]);
      assert.equal(linhaA!.plate, null);
      assert.equal(linhaC!.joined_entries.find((e) => e.fields.address === outroComplemento.location)?.photoTargetRef, refs.c);
      assert.equal(linhaA!.joined_entries.find((e) => e.fields.address === h2.location)?.photoTargetRef, refs.a);

      // Data explicitamente anterior para que a copia mais nova venha primeiro na busca antiga.
      await m.h.admin.$executeRaw`
        UPDATE authority_removal_requests SET requested_at = '2026-12-01T10:00:00Z'
        WHERE tenant_id = ${m.org}::uuid AND id = ${linhaA!.id}::uuid`;
      await unir(m, linhaA!.id, linhaB!.id);
      const detalhe = await noConsole(m, m.gestor, "GET", `/${linhaB!.id}`);
      assert.equal(detalhe.status, 200, JSON.stringify(detalhe.body));
      for (const ref of Object.values(refs)) assert.ok(!JSON.stringify(detalhe.body).includes(ref));

      const aceite = await noConsole(m, m.gestor, "POST", `/${linhaB!.id}/receive`);
      assert.equal(aceite.status, 200, JSON.stringify(aceite.body));
      const os = (await linha(m, linhaB!.id)).work_order_id;
      assert.ok(os);
      await m.h.admin.$executeRaw`
        UPDATE work_orders SET status = 'cancelled', financial_cancellation_decision = 'zero'
        WHERE tenant_id = ${m.org}::uuid AND id = ${os}::uuid`;
      return refs;
    });
    await comApp(m, async (app) => {
      for (const [token, corpo, ref, joined] of [
        [sessao, a, expected.a, false], [sessao, h2, expected.a, true], [sessao, b, expected.b, false], [outraSessao, c, expected.c, false],
      ] as const) {
        const recibo = await noApp(app, token, corpo);
        assert.deepEqual(
          [recibo.received, recibo.result, recibo.joined, recibo.photo_target_ref, recibo.request.situation],
          [true, "already_applied", joined, ref, "closed"],
        );
        if (corpo !== h2) assert.equal(recibo.request.client_action_id, corpo.client_action_id);
      }
      const lista = (await noApp(app, sessao)).items;
      assert.deepEqual(lista.map((item: { photo_target_ref: string }) => item.photo_target_ref).sort(), [expected.a, expected.b].sort());
      assert.deepEqual((await noApp(app, outraSessao)).items.map((item: { photo_target_ref: string }) => item.photo_target_ref), [expected.c]);
    });
  });

  test("T-B2-01 / M-B2-01: detalhe indisponivel conserva a mesma referencia da criacao e do reenvio", async () => {
    const m = await montar();
    const credential = await novaCredencial(m, m.unidade);
    const sessao = await sessaoDe(m, credential);
    const corpo = { client_action_id: randomUUID() };
    await comApp(m, async (app) => {
      const primeiro = await noApp(app, sessao, corpo);
      assert.match(primeiro.photo_target_ref, UUID);
      assert.deepEqual(primeiro, {
        received: true, result: "applied", joined: false, request: null, photo_target_ref: primeiro.photo_target_ref,
      });
      const pedido = await linhaDaRef(m, primeiro.photo_target_ref);
      assert.equal(pedido.credential_id, credential);
      assert.deepEqual(await noApp(app, sessao, corpo), { ...primeiro, result: "already_applied" });
    }, true);
  });

  test("T-B2-05 legado: primeira resolucao sobrevive a nova uniao e identifica o mesmo anexo", async () => {
    const m = await montar();
    const sessao = await sessaoDe(m, await novaCredencial(m, m.unidade));
    const b = { client_action_id: randomUUID() };
    const a = { client_action_id: randomUUID(), location: "Rua de A" };
    const h2 = { ...a, location: "Complemento legado de A" };
    const h3 = { ...a, location: "Complemento ainda sem reenvio" };
    const c = { client_action_id: randomUUID() };

    await comApp(m, async (app) => {
      const bRef = (await noApp(app, sessao, b)).photo_target_ref;
      const aRef = (await noApp(app, sessao, a)).photo_target_ref;
      assert.notEqual(aRef, bRef);
      assert.equal((await noApp(app, sessao, h2)).photo_target_ref, aRef);
      assert.equal((await noApp(app, sessao, h3)).photo_target_ref, aRef);
      const cRef = (await noApp(app, sessao, c)).photo_target_ref;
      const [linhaB, linhaA, linhaC] = await Promise.all([bRef, aRef, cRef].map((ref) => linhaDaRef(m, ref)));
      await unir(m, linhaA!.id, linhaB!.id);
      // Reproduz o JSON anterior a b2 na origem e na copia, com B mais antigo que A.
      await m.h.admin.$executeRaw`
        UPDATE authority_removal_requests r SET
          requested_at = CASE WHEN r.id = ${linhaB!.id}::uuid THEN '2026-12-01T10:00:00Z'::timestamptz ELSE r.requested_at END,
          joined_entries = (SELECT jsonb_agg(item - 'photoTargetRef' ORDER BY ord)
            FROM jsonb_array_elements(r.joined_entries) WITH ORDINALITY AS e(item, ord))
        WHERE r.tenant_id = ${m.org}::uuid AND r.id IN (${linhaA!.id}::uuid, ${linhaB!.id}::uuid)`;

      const primeiro = await noApp(app, sessao, h2);
      const ref = primeiro.photo_target_ref;
      assert.equal((await linhaDaRef(m, ref)).id, linhaA!.id);
      assert.equal((await linha(m, linhaA!.id)).joined_entries.find((e) => e.fields.address === h2.location)?.photoTargetRef, ref);

      // Estado gravado apos o upload, cuja porta HTTP chega na fatia seguinte.
      const anexo = await m.h.admin.attachment.create({ data: {
        tenant_id: m.org, entity_type: "authority_removal_photo", entity_id: (await linhaDaRef(m, ref)).id,
        file_url: "https://example.invalid/foto.jpg", content_type: "image/jpeg", status: "stored",
        client_action_id: randomUUID(), metadata: {},
      } });

      await unir(m, linhaB!.id, linhaC!.id);
      // H3 ainda nao teve replay. A uniao deve resolver e persistir antes da copia.
      assert.equal((await linha(m, linhaA!.id)).joined_entries.find((e) => e.fields.address === h3.location)?.photoTargetRef, ref);
      assert.equal((await linha(m, linhaC!.id)).joined_entries.find((e) => e.fields.address === h3.location)?.photoTargetRef, ref);
      const repetido = await noApp(app, sessao, h2);
      assert.deepEqual([repetido.result, repetido.joined, repetido.photo_target_ref], ["already_applied", true, ref]);
      const linhaDoRecibo = await linhaDaRef(m, repetido.photo_target_ref);
      assert.deepEqual(await m.h.admin.attachment.findMany({
        where: { tenant_id: m.org, entity_type: "authority_removal_photo", entity_id: linhaDoRecibo.id, status: "stored" },
        select: { id: true },
      }), [{ id: anexo.id }]);
      assert.equal((await linha(m, linhaC!.id)).joined_entries.find((e) => e.fields.address === h2.location)?.photoTargetRef, ref);
    });
  });
}
