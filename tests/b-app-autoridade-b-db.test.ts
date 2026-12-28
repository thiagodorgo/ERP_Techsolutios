import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import {
  COMPLETO, desmontarMundoTriagem, linha, linhasDa, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, novaUnidade, pedir, type MundoTriagem,
} from "./helpers/triagem-mundo.js";

// B-APP-AUTORIDADE, fatia b (servidor), no Postgres e sob papel sem superusuário e sem bypass de RLS: reenvio e corrida da
// mesma ação dão um pedido só, e "Meus pedidos" não cruza credencial, unidade nem organização.

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  test("AUTB exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  const SEGREDO = "segredo-sintetico-da-sessao-do-app";

  type Mundo = MundoTriagem & { readonly app: string; readonly servidorDoApp: Server };
  let promessa: Promise<Mundo> | undefined;
  const mundo = () => (promessa ??= montar());
  after(async () => {
    const m = await promessa?.catch(() => undefined);
    if (!m) return;
    await closeServer(m.servidorDoApp);
    await desmontarMundoTriagem(m);
  });

  async function montar(): Promise<Mundo> {
    const m = await montarMundoTriagem(databaseUrl!);
    const { composeRuntimeApps } = await import("../src/runtime-apps.js");
    const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
    const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
    const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
    // As rotas do app com os serviços PADRÃO: o que se prova aqui é a ligação de produção.
    const { portalApp } = composeRuntimeApps(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), { sessionSecret: SEGREDO, tenantId: m.org });
    const servidorDoApp = portalApp.listen(0);
    return { ...m, servidorDoApp, app: await getBaseUrl(servidorDoApp) };
  }

  async function sessaoDe(m: Mundo, credentialId: string, tenantId = m.org): Promise<string> {
    const { PrismaAuthorityMobileSessionRepository } = await import("../src/modules/authority/authority-mobile-session.repository.js");
    const { signAuthorityMobileSession } = await import("../src/modules/authority/authority-mobile.session.js");
    const jti = randomUUID();
    await new PrismaAuthorityMobileSessionRepository(m.h.client).create({ tenantId, jti });
    return signAuthorityMobileSession({ jti, tenantId, credentialId }, { secret: SEGREDO });
  }

  async function noApp(m: Mundo, sessao: string, body?: unknown, query = ""): Promise<{ status: number; text: string; data: any }> {
    const r = await fetch(`${m.app}/portal/v1/authority-mobile/removals${query}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-authority-session": sessao },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    return { status: r.status, text, data: JSON.parse(text).data };
  }

  const acoesDe = (lista: { data: any }): string[] => lista.data.items.map((item: any) => item.client_action_id);

  test("AUTB postura: papel sem superusuário e sem bypass de RLS", async () => {
    const m = await mundo();
    assert.deepEqual(await m.h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`, [{ rolsuper: false, rolbypassrls: false }]);
  });

  test("AUTB reenvio: a mesma ação devolve o mesmo pedido e fica uma linha só", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const sessao = await sessaoDe(m, c);
    const corpo = { ...COMPLETO, plate: novaPlaca(), client_action_id: randomUUID() };
    const [um, dois] = [await noApp(m, sessao, corpo), await noApp(m, sessao, corpo)];
    assert.deepEqual([um.status, um.data.result, dois.status, dois.data.result], [200, "applied", 200, "already_applied"]);
    assert.deepEqual(dois.data.request, um.data.request);
    assert.deepEqual([um.data.request.client_action_id, um.data.request.situation, um.data.request.missing_fields], [corpo.client_action_id, "sent", []]);
    assert.deepEqual((await linhasDa(m, c)).map((l) => l.joined_entries.length), [0]);
  });

  test("AUTB corrida: a mesma ação em paralelo, com e sem placa, dá um pedido e um só applied", async () => {
    const m = await mundo();
    for (let volta = 0; volta < 10; volta += 1) {
      const c = await novaCredencial(m, m.unidade);
      const sessao = await sessaoDe(m, c);
      // Sem placa não há trava de placa: quem segura é a chave única da ação.
      const corpo = { ...COMPLETO, plate: volta % 2 === 0 ? novaPlaca() : undefined, client_action_id: randomUUID() };
      const r = await Promise.all([1, 2, 3].map(() => noApp(m, sessao, corpo)));
      assert.deepEqual(r.map((item) => item.status), [200, 200, 200]);
      assert.deepEqual(r.map((item) => item.data.result).sort(), ["already_applied", "already_applied", "applied"]);
      assert.deepEqual((await linhasDa(m, c)).map((l) => [l.client_action_id, l.joined_entries.length]), [[corpo.client_action_id, 0]]);
    }
  });

  test("AUTB isolamento: a mesma ação com outra credencial da mesma unidade cria o pedido dela e não toca o da primeira", async () => {
    const m = await mundo();
    const [a, b] = [await novaCredencial(m, m.unidade), await novaCredencial(m, m.unidade)];
    const [sa, sb] = [await sessaoDe(m, a), await sessaoDe(m, b)];
    const acao = randomUUID();
    await noApp(m, sa, { ...COMPLETO, plate: novaPlaca(), client_action_id: acao });
    const [antes] = await linhasDa(m, a);
    const r = await noApp(m, sb, { client_action_id: acao });
    assert.deepEqual([r.data.result, r.data.joined, r.data.request.plate], ["applied", false, null]);
    assert.ok(!r.text.includes("Rua do Fato"));
    assert.deepEqual(await linhasDa(m, a), [antes]);
    assert.equal((await linhasDa(m, b)).length, 1);
  });

  test("AUTB meus pedidos: outra credencial, outra unidade e outra organização não aparecem", async () => {
    const m = await mundo();
    const outraUnidade = await novaUnidade(m.h.admin, m.org, m.p2);
    const unidadeDeFora = await novaUnidade(m.h.admin, m.outraOrg, m.fora);
    const credenciais = [await novaCredencial(m, m.unidade), await novaCredencial(m, m.unidade), await novaCredencial(m, outraUnidade)];
    const sessoes: string[] = [];
    for (const c of credenciais) {
      const sessao = await sessaoDe(m, c);
      await noApp(m, sessao, { plate: novaPlaca(), client_action_id: `acao-${c}` });
      sessoes.push(sessao);
    }
    const deFora = await novaCredencial({ h: m.h, org: m.outraOrg }, unidadeDeFora);
    await m.h.admin.authorityRemovalRequest.create({ data: { tenant_id: m.outraOrg, credential_id: deFora, plate: novaPlaca(), client_action_id: "de-fora" } });

    for (const [i, c] of credenciais.entries()) assert.deepEqual(acoesDe(await noApp(m, sessoes[i]!)), [`acao-${c}`]);
    // Sessão cunhada com a organização ou a credencial de fora: inválida, sem gravar.
    for (const sessao of [await sessaoDe(m, deFora, m.outraOrg), await sessaoDe(m, deFora)]) {
      assert.equal((await noApp(m, sessao)).status, 401);
      assert.equal((await noApp(m, sessao, { plate: novaPlaca() })).status, 401);
    }
    // A consulta sozinha, com os pares trocados, também não atravessa.
    const { PrismaAuthorityMyRequestsRepository } = await import("../src/modules/authority/authority-mobile-my-requests.js");
    const repositorio = new PrismaAuthorityMyRequestsRepository(m.h.client);
    assert.equal((await repositorio.findRows({ tenantId: m.outraOrg, credentialId: deFora, take: 50 })).length, 1);
    assert.equal((await repositorio.findRows({ tenantId: m.org, credentialId: deFora, take: 50 })).length, 0);
    assert.equal((await repositorio.findRows({ tenantId: m.outraOrg, credentialId: credenciais[0]!, take: 50 })).length, 0);
    const [alheio] = await linhasDa(m, credenciais[1]!);
    assert.equal((await repositorio.findRows({ tenantId: m.org, credentialId: credenciais[0]!, requestId: alheio!.id, take: 1 })).length, 0);
  });

  test("AUTB meus pedidos: Enviado, Recebido no aceite e Encerrado com a OS cancelada, sem OS nem pátio, também para quem foi juntado", async () => {
    const m = await mundo();
    const [a, b] = [await novaCredencial(m, m.unidade), await novaCredencial(m, m.unidade)];
    const [sa, sb] = [await sessaoDe(m, a), await sessaoDe(m, b)];
    const placa = novaPlaca();
    // O primeiro veio pelo portal web: a lista é da credencial, não do aparelho.
    await pedir(m, a, { ...COMPLETO, plate: placa });
    await noApp(m, sb, { plate: placa, client_action_id: randomUUID() });
    const situacoes = async () => [(await noApp(m, sa)).data.items[0].situation, (await noApp(m, sb)).data.items[0].situation];
    assert.deepEqual(await situacoes(), ["sent", "sent"]);
    assert.deepEqual((await noApp(m, sb)).data.items[0].missing_fields, ["owner_name", "vehicle_model", "vehicle_color", "location"]);

    const [pedido] = await linhasDa(m, a);
    assert.equal((await noConsole(m, m.gestor, "POST", `/${pedido!.id}/receive`)).status, 200);
    assert.deepEqual(await situacoes(), ["received", "received"]);
    const os = (await linha(m, pedido!.id)).work_order_id!;
    const { text } = await noApp(m, sb);
    for (const proibido of [os, m.p1, m.org, a, b, pedido!.id, m.unidade]) assert.ok(!text.includes(proibido));

    await m.h.admin.$executeRaw`UPDATE work_orders SET status = 'cancelled', financial_cancellation_decision = 'zero' WHERE id = ${os}::uuid`;
    assert.deepEqual(await situacoes(), ["closed", "closed"]);
  });

  test("AUTB meus pedidos: a paginação não pula nem repete pedidos do mesmo milissegundo", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    for (let i = 0; i < 5; i += 1) {
      await m.h.admin.$executeRaw`
        INSERT INTO authority_removal_requests (tenant_id, credential_id, client_action_id, requested_at)
        VALUES (${m.org}::uuid, ${c}::uuid, ${`acao-${i}`}, '2026-12-01T10:00:00.000100Z'::timestamptz + ${i % 4} * interval '1 microsecond')`;
    }
    const sessao = await sessaoDe(m, c);
    const vistos: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const pagina = await noApp(m, sessao, undefined, `?limit=2&cursor=${cursor}`);
      vistos.push(...acoesDe(pagina));
      cursor = pagina.data.next_cursor;
      assert.ok(vistos.length <= 5);
    }
    assert.deepEqual([...vistos].sort(), ["acao-0", "acao-1", "acao-2", "acao-3", "acao-4"]);
  });
}
