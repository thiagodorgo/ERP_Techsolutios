import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  BASE_ANTI_ABUSE,
  buildMobileHarness,
  closeServer,
  getBaseUrl,
  LOG_SECRET,
  mintAuthoritySession,
  request,
  seedCredential,
  withComposedApps,
} from "./b-app-autoridade-a-harness.js";
import {
  AuthorityMyRequestsService,
  InMemoryAuthorityMyRequestsRepository,
} from "../src/modules/authority/authority-mobile-my-requests.js";
import { createAuthorityMobileRouter } from "../src/modules/authority/authority-mobile.routes.js";
import { AuthorityRemovalConsumptionAdapter, InMemoryAuthorityRemovalRepository } from "../src/modules/authority/authority-removal.repository.js";
import { AuthorityRemovalService } from "../src/modules/authority/authority-removal.service.js";
import { AntiAbuse, type AntiAbuseConfig } from "../src/modules/portal-shared/index.js";
import { InMemoryWorkOrderRepository } from "../src/modules/work-orders/work-order.repository.js";
import { createPortalApp } from "../src/portal-app.js";

// B-APP-AUTORIDADE, fatia b (servidor): contrato HTTP de pedir remoção e de "Meus pedidos", em memória. Isolamento no
// banco, corrida e papel sem bypass ficam em b-app-autoridade-b-db.

const ROTA = "/portal/v1/authority-mobile/removals";
const COMPLETO = { plate: "ABC1D23", reason: "Art. 230", location: "Rua do Fato, 10", ownerName: "Pessoa Sintética", vehicle: { model: "Modelo", color: "Prata" } };
const SENHA = "senha-sintetica-longa";

test("virada · autoridade reenvia o mesmo pedido depois da recusa sem duplicar", async () => {
  const h = buildMobileHarness({ minLatencyMs: 0 });
  const workOrders = new InMemoryWorkOrderRepository();
  const removals = new InMemoryAuthorityRemovalRepository(workOrders);
  const requests = new AuthorityRemovalService({
    tenantId: h.tenantId, accessLog: h.accessLog, logSecret: LOG_SECRET, removals,
    antiAbuse: new AntiAbuse(BASE_ANTI_ABUSE), sessionSecret: "fixture-portal", minLatencyMs: 0,
    consumption: new AuthorityRemovalConsumptionAdapter(h.repo, async () => randomUUID()),
  });
  const myRequests = new AuthorityMyRequestsService({
    tenantId: h.tenantId, accessLog: h.accessLog, logSecret: LOG_SECRET,
    credentials: h.repo, antiAbuse: new AntiAbuse(BASE_ANTI_ABUSE),
    requests: new InMemoryAuthorityMyRequestsRepository(removals, workOrders),
  });
  let frozen = true;
  const portal = createPortalApp({
    authorityMobileRouter: createAuthorityMobileRouter(
      async () => h.service, async () => requests, async () => myRequests, undefined, {
        async begin(tenantId) { assert.equal(tenantId, h.tenantId); return frozen ? undefined : null; },
        async complete() { throw new Error("baixa sem recibo"); },
      },
    ),
  }).listen(0, "127.0.0.1");
  try {
    const base = await getBaseUrl(portal);
    await seedCredential(h.repo, h.tenantId, { username: "orgao.virada", password: SENHA });
    const session = await mintAuthoritySession(h.service, { username: "orgao.virada", password: SENHA, ip: "203.0.113.7" });
    const body = { ...COMPLETO, client_action_id: randomUUID() };
    const send = () => request(base, ROTA, { method: "POST", headers: { "x-authority-session": session }, body });
    const rejected = await send();
    assert.deepEqual([rejected.status, rejected.body.error.reason, removals.readForTests().length], [409, "cutover_in_progress", 0]);
    frozen = false;
    const accepted = await send();
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.data.request.client_action_id, body.client_action_id);
    assert.equal(accepted.body.data.request.location_note, body.location);
    assert.equal((await send()).body.data.result, "already_applied");
    assert.equal(removals.readForTests().length, 1);
  } finally {
    await closeServer(portal);
  }
});

async function cenario(
  run: (c: {
    entrar: (usuario: string, orgao?: string) => Promise<{ sessao: string; id: string }>;
    pedir: (sessao: string | undefined, body: unknown) => Promise<{ status: number; text: string; body: any }>;
    listar: (sessao: string | undefined, query?: string) => Promise<{ status: number; text: string; body: any }>;
    portal: string;
    removals: InMemoryAuthorityRemovalRepository;
    h: ReturnType<typeof buildMobileHarness>;
  }) => Promise<void>,
  limites: Partial<AntiAbuseConfig> = {},
  falharLeituraRecibo = false,
): Promise<void> {
  const h = buildMobileHarness({ minLatencyMs: 0 });
  const workOrders = new InMemoryWorkOrderRepository();
  const removals = new InMemoryAuthorityRemovalRepository(workOrders);
  const comum = { tenantId: h.tenantId, accessLog: h.accessLog, logSecret: LOG_SECRET };
  const abuso = () => new AntiAbuse({ ...BASE_ANTI_ABUSE, readBucket: { capacity: 200, refillTokens: 200, refillIntervalMs: 60_000 }, ...limites });
  const pedidos = new AuthorityRemovalService({
    ...comum, removals, antiAbuse: abuso(), sessionSecret: "segredo-do-portal-web", minLatencyMs: 0,
    consumption: new AuthorityRemovalConsumptionAdapter(h.repo, async () => randomUUID()),
  });
  const requests = new InMemoryAuthorityMyRequestsRepository(removals, workOrders);
  const meus = new AuthorityMyRequestsService({
    ...comum, credentials: h.repo, antiAbuse: abuso(),
    requests: {
      async findRows(query) {
        if (falharLeituraRecibo && query.requestId) {
          falharLeituraRecibo = false;
          throw new Error("Falha simulada na leitura do recibo");
        }
        return requests.findRows(query);
      },
    },
  });
  const deps = { ...h.deps, resolveRemovalService: async () => pedidos, resolveMyRequestsService: async () => meus };
  await withComposedApps(deps, async ({ portal }) => {
    const headers = (sessao: string | undefined): Record<string, string> => (sessao ? { "x-authority-session": sessao } : {});
    await run({
      portal, removals, h,
      entrar: async (username, authorityName) => {
        const id = await seedCredential(h.repo, h.tenantId, { username, password: SENHA, authorityName });
        return { id, sessao: await mintAuthoritySession(h.service, { username, password: SENHA, ip: "203.0.113.7" }) };
      },
      pedir: (sessao, body) => request(portal, ROTA, { method: "POST", headers: headers(sessao), body }),
      listar: (sessao, query = "") => request(portal, `${ROTA}${query}`, { headers: headers(sessao) }),
    });
  });
}

test("AUTB pedir: 200 com o pedido, só os campos do contrato, e o reenvio da mesma ação não grava de novo", async () => {
  await cenario(async ({ entrar, pedir, listar, removals }) => {
    const { sessao } = await entrar("orgao.um");
    const corpo = { ...COMPLETO, client_action_id: randomUUID() };
    const primeiro = await pedir(sessao, corpo);
    assert.equal(primeiro.status, 200);
    const { request: pedido, photo_target_ref: ref, ...resto } = primeiro.body.data;
    assert.match(ref, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.deepEqual(resto, { received: true, result: "applied", joined: false });
    assert.deepEqual(Object.keys(pedido).sort(), ["client_action_id", "legal_basis", "location_note", "missing_fields", "plate", "requested_at", "situation"]);
    assert.deepEqual(
      [pedido.client_action_id, pedido.plate, pedido.location_note, pedido.legal_basis, pedido.situation, pedido.missing_fields],
      [corpo.client_action_id, "ABC1D23", "Rua do Fato, 10", "Art. 230", "sent", []],
    );

    const segundo = await pedir(sessao, corpo);
    assert.deepEqual([segundo.status, segundo.body.data], [200, { received: true, result: "already_applied", joined: false, request: pedido, photo_target_ref: ref }]);
    assert.equal(removals.readForTests().length, 1);
    assert.equal(removals.readForTests()[0]!.joinedEntries.length, 0);
    assert.deepEqual((await listar(sessao)).body, { data: { items: [{ ...pedido, photo_target_ref: ref }], next_cursor: null } });
  });
});

test("AUTB G1: falha na leitura do recibo após gravar devolve sucesso e reenvio não duplica", async () => {
  await cenario(async ({ entrar, pedir, listar, removals }) => {
    const { sessao } = await entrar("orgao.um");
    const corpo = { client_action_id: randomUUID(), reason: "Art. 230" };
    const primeiro = await pedir(sessao, corpo);
    const gravados = removals.readForTests().length;
    const { photo_target_ref: ref, ...recibo } = primeiro.body.data;
    assert.match(ref, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    const segundo = await pedir(sessao, corpo);
    assert.deepEqual(
      [primeiro.status, recibo, gravados, segundo.status, segundo.body.data?.result, removals.readForTests().length],
      [200, { received: true, result: "applied", joined: false, request: null }, 1, 200, "already_applied", 1],
    );
    assert.equal(segundo.body.data.photo_target_ref, ref);
    const [item] = (await listar(sessao)).body.data.items;
    assert.equal(item.client_action_id, corpo.client_action_id);
    assert.equal(item.photo_target_ref, ref);
  }, {}, true);
});

test("AUTB G1: ação sem identificador utilizável recebe 400 sem gravar", async () => {
  await cenario(async ({ entrar, pedir, removals }) => {
    const { sessao } = await entrar("orgao.um");
    for (const chave of [{}, { client_action_id: null }, { client_action_id: "  " }, { client_action_id: 123 }, { client_action_id: "x".repeat(101) }, { clientActionId: randomUUID() }]) {
      const r = await pedir(sessao, { ...chave, reason: "Art. 230" });
      assert.deepEqual(
        [r.status, r.body.error?.code, r.body.error?.message, removals.readForTests().length],
        [400, "BAD_REQUEST", "Informe client_action_id com até 100 caracteres.", 0],
      );
    }
  });
});

test("AUTB pedir: falta e formato nunca recusam; entram e aparecem em missing_fields", async () => {
  await cenario(async ({ entrar, pedir }) => {
    const { sessao } = await entrar("orgao.um");
    const casos: ReadonlyArray<readonly [unknown, string | null, readonly string[]]> = [
      [{ client_action_id: randomUUID() }, null, ["owner_name", "plate", "vehicle_model", "vehicle_color", "location"]],
      [{ ...COMPLETO, client_action_id: randomUUID(), plate: "A1" }, "A1", ["plate"]],
      [{ ...COMPLETO, client_action_id: randomUUID(), plate: "AAA0A01", ownerName: "á".repeat(5000) }, "AAA0A01", ["owner_name"]],
      [{ ...COMPLETO, client_action_id: randomUUID(), plate: "AAA0A02", vehicle: "gol prata" }, "AAA0A02", ["vehicle_model", "vehicle_color"]],
      [{ ...COMPLETO, client_action_id: randomUUID(), plate: "AAA0A03", location: { lat: -23.5, lng: -46.6 } }, "AAA0A03", []],
    ];
    for (const [corpo, placa, falta] of casos) {
      const r = await pedir(sessao, corpo);
      assert.equal(r.status, 200, r.text);
      assert.deepEqual([r.body.data.request.plate, r.body.data.request.missing_fields], [placa, falta]);
    }
    for (const corpo of [[COMPLETO], null]) assert.deepEqual([(await pedir(sessao, corpo)).status], [400]);
  });
});

test("AUTB pedir: segundo envio da mesma credencial para a placa se soma, e o que ele trouxe deixa de faltar", async () => {
  await cenario(async ({ entrar, pedir, listar }) => {
    const { sessao } = await entrar("orgao.um");
    const primeira = randomUUID();
    const inicial = await pedir(sessao, { client_action_id: primeira, plate: "ABC1D23", location: "Rua A" });
    const r = await pedir(sessao, { client_action_id: randomUUID(), plate: "ABC1D23", ownerName: "Pessoa", vehicle: { model: "Modelo" } });
    assert.deepEqual([r.body.data.result, r.body.data.joined, r.body.data.request.client_action_id], ["applied", true, primeira]);
    assert.equal(r.body.data.photo_target_ref, inicial.body.data.photo_target_ref);
    assert.deepEqual(r.body.data.request.missing_fields, ["vehicle_color"]);
    assert.equal((await listar(sessao)).body.data.items.length, 1);
  });
});

test("AUTB isolamento: a mesma ação com outra credencial não revela nem altera o pedido da primeira", async () => {
  await cenario(async ({ entrar, pedir, listar, removals }) => {
    const [a, b] = [await entrar("orgao.um"), await entrar("orgao.dois", "Outro órgão")];
    const acao = randomUUID();
    await pedir(a.sessao, { ...COMPLETO, client_action_id: acao });
    const antes = (await listar(a.sessao)).body;
    assert.deepEqual((await listar(b.sessao)).body.data.items, []);

    const r = await pedir(b.sessao, { client_action_id: acao, plate: "ZZZ9Z99" });
    assert.deepEqual([r.body.data.result, r.body.data.joined, r.body.data.request.plate], ["applied", false, "ZZZ9Z99"]);
    assert.deepEqual((await listar(a.sessao)).body, antes);
    assert.deepEqual(removals.readForTests().map((row) => [row.credentialId, row.joinedEntries.length]), [[a.id, 0], [b.id, 0]]);

    // Mesma placa: a segunda credencial recebe resposta de pedido novo e só vê o que ela mesma escreveu.
    const c = await pedir(b.sessao, { client_action_id: randomUUID(), plate: COMPLETO.plate });
    assert.deepEqual([c.body.data.joined, c.body.data.request.situation], [false, "sent"]);
    assert.deepEqual(c.body.data.request.missing_fields, ["owner_name", "vehicle_model", "vehicle_color", "location"]);
    assert.notEqual(c.body.data.photo_target_ref, antes.data.items[0].photo_target_ref);
    assert.ok(!c.text.includes("Pessoa Sintética") && !c.text.includes("Rua do Fato"));
    assert.deepEqual((await listar(a.sessao)).body, antes);
  });
});

test("AUTB meus pedidos: Recebido depois do aceite, sem OS nem pátio; a credencial juntada também vê Recebido", async () => {
  await cenario(async ({ entrar, pedir, listar, removals, h }) => {
    const [a, b] = [await entrar("orgao.um"), await entrar("orgao.dois")];
    await pedir(a.sessao, { ...COMPLETO, client_action_id: randomUUID() });
    await pedir(b.sessao, { client_action_id: randomUUID(), plate: COMPLETO.plate });
    const os = await removals.acceptForTests(h.tenantId, removals.readForTests()[0]!.id);
    for (const { sessao, id } of [a, b]) {
      const r = await listar(sessao);
      assert.deepEqual(r.body.data.items.map((item: any) => [item.situation, item.missing_fields]), [["received", []]]);
      for (const proibido of [os, id, h.tenantId, removals.readForTests()[0]!.id, "work_order", "yard", "tenant", "credential"]) {
        assert.ok(!r.text.includes(proibido), `a resposta não pode levar ${proibido}`);
      }
    }
  });
});

test("AUTB meus pedidos: páginas sem repetir nem pular, limite ajustado e cursor inválido 400", async () => {
  await cenario(async ({ entrar, pedir, listar, removals }) => {
    const { sessao } = await entrar("orgao.um");
    for (let i = 0; i < 5; i += 1) await pedir(sessao, { client_action_id: `acao-${i}`, plate: `AAA0A0${i}` });
    const vistos: string[] = [];
    let cursor = "";
    for (let pagina = 0; pagina < 3; pagina += 1) {
      const { data } = (await listar(sessao, `?limit=2&cursor=${cursor}`)).body;
      vistos.push(...data.items.map((item: any) => item.client_action_id));
      cursor = data.next_cursor ?? "";
      if (cursor) {
        const partes = cursor.split(".").map((parte) => Buffer.from(parte, "base64url").toString("utf8"));
        for (const { id } of removals.readForTests()) {
          assert.ok(!partes.some((parte) => parte.includes(id)), "cursor expôs o identificador interno");
        }
      }
    }
    assert.equal(cursor, "");
    assert.deepEqual([...vistos].sort(), ["acao-0", "acao-1", "acao-2", "acao-3", "acao-4"]);
    for (const [limite, total] of [["0", 1], ["999", 5], ["abc", 5]] as const) {
      assert.equal((await listar(sessao, `?limit=${limite}`)).body.data.items.length, total);
    }
    const invalido = await listar(sessao, "?cursor=lixo");
    assert.deepEqual([invalido.status, invalido.body.error.code], [400, "INVALID_CURSOR"]);
  });
});

test("AUTB acesso: sem sessão, sessão no header do ERP, sessão encerrada e credencial suspensa dão 401 sem gravar", async () => {
  await cenario(async ({ entrar, pedir, listar, portal, removals, h }) => {
    const { sessao, id } = await entrar("orgao.um");
    const recusado = (r: { status: number; body: any }) => assert.deepEqual([r.status, r.body], [401, { error: { code: "SESSION_INVALID" } }]);
    for (const invalida of [undefined, "lixo"]) {
      recusado(await pedir(invalida, COMPLETO));
      recusado(await listar(invalida));
    }
    recusado(await request(portal, ROTA, { method: "POST", headers: { authorization: `Bearer ${sessao}` }, body: COMPLETO }));
    recusado(await request(portal, "/portal/v1/authority/removals", { method: "POST", headers: { authorization: `Bearer ${sessao}` }, body: COMPLETO })
      .then((r) => ({ status: r.status, body: { error: { code: r.body.error.code } } })));

    await h.repo.updateStatus(h.tenantId, id, "SUSPENDED");
    recusado(await pedir(sessao, COMPLETO));
    recusado(await listar(sessao));
    await h.repo.updateStatus(h.tenantId, id, "ACTIVE");
    assert.equal((await listar(sessao)).status, 200);
    await request(portal, "/portal/v1/authority-mobile/logout", { method: "POST", headers: { "x-authority-session": sessao } });
    recusado(await pedir(sessao, COMPLETO));
    recusado(await listar(sessao));
    assert.equal(removals.readForTests().length, 0);
  });
});

test("AUTB acesso: identidade no corpo é ignorada; vale a da sessão", async () => {
  await cenario(async ({ entrar, pedir, removals, h }) => {
    const [a, b] = [await entrar("orgao.um"), await entrar("orgao.dois")];
    const r = await pedir(a.sessao, { ...COMPLETO, client_action_id: randomUUID(), tenant_id: randomUUID(), credential_id: b.id, credentialId: b.id, yardId: randomUUID(), authority_unit_id: randomUUID() });
    assert.equal(r.status, 200);
    const [row] = removals.readForTests();
    assert.deepEqual([row!.tenantId, row!.credentialId, row!.yardId, row!.authorityUnitId], [h.tenantId, a.id, null, null]);
  });
});

test("AUTB acesso: excesso de envios dá 429 sem gravar, e a lista tem contagem própria", async () => {
  await cenario(async ({ entrar, pedir, listar, removals }) => {
    const { sessao } = await entrar("orgao.um");
    for (let i = 0; i < 2; i += 1) assert.equal((await pedir(sessao, { client_action_id: randomUUID(), plate: `AAA0A0${i}` })).status, 200);
    const r = await pedir(sessao, { client_action_id: randomUUID(), plate: "AAA0A09" });
    assert.deepEqual([r.status, r.body.error.code, removals.readForTests().length], [429, "RATE_LIMITED", 2]);
    assert.equal((await listar(sessao)).status, 200);
  }, { readBucket: { capacity: 2, refillTokens: 2, refillIntervalMs: 60_000 } });
});

test("T-14 superfície: caminhos de pátio não existem no app e aprovar ou liberar segue 403", async () => {
  await cenario(async ({ entrar, portal }) => {
    const { sessao } = await entrar("orgao.um");
    const headers = { "x-authority-session": sessao };
    for (const caminho of ["queues", "dashboard", "custodies", "documents", "vehicles", "plates", "approvals", `removals/${randomUUID()}`]) {
      assert.equal((await request(portal, `/portal/v1/authority-mobile/${caminho}`, { headers })).status, 404, caminho);
    }
    for (const acao of ["approve", "reject", "release"]) {
      assert.equal((await request(portal, `/portal/v1/authority-mobile/${acao}`, { method: "POST", headers, body: {} })).status, 403, acao);
    }
  });
});
