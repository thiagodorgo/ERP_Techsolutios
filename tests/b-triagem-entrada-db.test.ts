import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { buildApplicationName, waitForOwnAdvisoryWaiters, withApplicationName } from "./helpers/pg-barrier.js";
import {
  aceitarRevisado, juntarRevisados, COMPLETO, desmontarMundoTriagem, linha, linhasDa, linhasDaPlaca, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, novaUnidade, novoServico, pedir,
  totalDeOs, type MundoTriagem,
} from "./helpers/triagem-mundo.js";

// O pedido do policial NUNCA é recusado por falta de dado (decisoes-dono.md:3034): grava ou junta, e a empresa completa.
// Nas corridas, a ordem é provada pela fila da trava no banco, nunca por espera fixa.

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  test("TRI entrada exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  const APP = buildApplicationName("triagem-entrada");
  const connectionString = withApplicationName(databaseUrl, APP);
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

  const RECEBIDO = { data: { received: true, joined: false } };
  const JUNTADO = { data: { received: true, joined: true } };
  const chaveDaPlaca = (m: MundoTriagem, placa: string) => `authority_removal_plate:${m.org}:${placa}`;
  const LONGO = "á".repeat(5000);

  test("postura: papel sem superusuário e sem bypass de RLS", async () => {
    const m = await mundo();
    assert.deepEqual(await m.h.client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`, [{ rolsuper: false, rolbypassrls: false }]);
  });

  // [caso, corpo a mais, coluna que fica vazia, campo do original, texto guardado]
  const INVALIDOS: ReadonlyArray<readonly [string, Record<string, unknown>, string, string | null, string | null]> = [
    ["sem placa", { plate: undefined }, "plate", null, null],
    ["placa curta", { plate: "A1" }, "plate", "plate", "A1"],
    ["placa que não é texto", { plate: 1234567 }, "plate", "plate", "1234567"],
    ["fundamento longo", { legalBasis: LONGO }, "legal_basis", "legalBasis", LONGO.slice(0, 4000)],
    ["proprietário longo", { ownerName: LONGO }, "owner_name", "ownerName", LONGO.slice(0, 4000)],
    ["endereço longo", { location: { address: "r".repeat(501) } }, "address", "address", "r".repeat(501)],
    ["cidade longa", { city: "c".repeat(81) }, "city", "city", "c".repeat(81)],
    ["modelo longo", { vehicle: { model: "m".repeat(31) } }, "vehicle_model", "vehicleModel", "m".repeat(31)],
    ["cor longa", { vehicle: { color: "c".repeat(31) } }, "vehicle_color", "vehicleColor", "c".repeat(31)],
    ["veículo que não é objeto", { vehicle: "gol prata" }, "vehicle_model", "vehicle", "gol prata"],
    ["coordenada fora da faixa", { location: { lat: 91, lng: 10 } }, "latitude", "latitude", "91"],
    ["coordenada pela metade", { location: { lat: 10 } }, "latitude", "latitude", "10"],
    ["estado inválido", { state: "Pernambuco" }, "state", "state", "Pernambuco"],
    ["quantidade inválida", { quantity: 99 }, "vehicle_quantity", "quantity", "99"],
  ];
  for (const [caso, corpo, coluna, campo, guardado] of INVALIDOS) {
    test(`TRI entrada: ${caso} entra, com a coluna vazia e o original guardado`, async () => {
      const m = await mundo();
      const c = await novaCredencial(m, m.unidade);
      const r = await pedir(m, c, { plate: novaPlaca(), ...corpo });
      assert.deepEqual([r.status, r.body], [200, RECEBIDO]);
      const [pedido, ...resto] = await linhasDa(m, c);
      assert.equal(resto.length, 0);
      assert.equal(pedido!.status, "OPEN");
      assert.equal((pedido as unknown as Record<string, unknown>)[coluna], null);
      if (campo) assert.equal(pedido!.raw_input.fields[campo], guardado);
      assert.deepEqual(pedido!.raw_input.truncated, guardado?.length === 4000 ? [campo] : []);
    });
  }

  test("TRI entrada: caractere nulo e metade de par UTF-16 saem, e o pedido entra", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const r = await pedir(m, c, { plate: novaPlaca(), ownerName: "Pes\u0000soa \ud800Sintética", freeText: "ok \udc00 fim 🚓" });
    assert.equal(r.status, 200);
    const [pedido] = await linhasDa(m, c);
    assert.equal(pedido!.owner_name, "Pessoa Sintética");
    assert.equal(pedido!.raw_input.fields.freeText, "ok  fim 🚓");
  });

  test("TRI entrada: unidade sem pátio ativo e empresa sem serviço único entram pendentes; credencial sem unidade não nasce", async () => {
    const m = await mundo();
    // Órgão e unidade são obrigatórios na credencial (D-DONO-1812-CREDENCIAL-AUTORIDADE; 20270118090000): o banco recusa na origem.
    await assert.rejects(m.h.admin.$executeRaw`
      INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash)
      VALUES (${m.org}::uuid, 'Órgão sintético', ${`sem-unidade-${randomUUID().slice(0, 8)}`}, 'sintetico')`, /23502|null value/i);
    for (const unidade of [await novaUnidade(m.h.admin, m.org, null), await novaUnidade(m.h.admin, m.org, m.inativo)]) {
      const c = await novaCredencial(m, unidade);
      assert.deepEqual((await pedir(m, c, { plate: novaPlaca() })).body, RECEBIDO);
      assert.equal((await linhasDa(m, c))[0]!.yard_id, null);
    }
    const segundo = await novoServico(m.h.admin, m.org, m.perfil);
    try {
      const c = await novaCredencial(m, m.unidade);
      assert.equal((await pedir(m, c, { plate: novaPlaca() })).status, 200);
      const [pedido] = await linhasDa(m, c);
      assert.deepEqual([pedido!.service_catalog_id, pedido!.yard_id], [null, m.p1]);
    } finally {
      await m.h.admin.$executeRaw`UPDATE service_catalog SET is_active = false WHERE id = ${segundo}::uuid`;
    }
  });

  test("TRI entrada: pátio alheio, desativado ou inexistente vira o padrão da unidade, sem revelar o caso", async () => {
    const m = await mundo();
    const { PrismaAuthorityRemovalRepository } = await import("../src/modules/authority/authority-removal.repository.js");
    const repositorio = new PrismaAuthorityRemovalRepository(m.h.client);
    for (const yardId of [m.fora, m.inativo, randomUUID()]) {
      const c = await novaCredencial(m, m.unidade);
      const r = await repositorio.createRemoval({ tenantId: m.org, credentialId: c, plate: novaPlaca(), authorityUnitId: m.unidade, yardId, removalServiceCatalogId: null, requestedAt: new Date() });
      assert.equal((await linha(m, r.requestId)).yard_id, m.p1);
      const semUnidade = await repositorio.createRemoval({ tenantId: m.org, credentialId: c, plate: novaPlaca(), authorityUnitId: null, yardId, removalServiceCatalogId: null, requestedAt: new Date() });
      assert.equal((await linha(m, semUnidade.requestId)).yard_id, null);
    }
  });

  test("TRI entrada: corpo que não é objeto segue 400 e nada é gravado", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    assert.equal((await pedir(m, c, ["ABC1D23"])).status, 400);
    assert.equal((await linhasDa(m, c)).length, 0);
  });

  test("TRI entrada: pedido completo não cria OS", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const antes = await totalDeOs(m);
    assert.equal((await pedir(m, c, { ...COMPLETO, plate: novaPlaca() })).status, 200);
    const [pedido] = await linhasDa(m, c);
    assert.deepEqual([pedido!.work_order_id, pedido!.service_catalog_id, pedido!.yard_id], [null, m.servico, m.p1]);
    assert.equal(await totalDeOs(m), antes);
  });

  test("TRI entrada: segundo pedido da placa se junta ao que está em triagem, e nada se perde", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const placa = novaPlaca();
    assert.deepEqual((await pedir(m, c, { plate: placa })).body, RECEBIDO);
    assert.deepEqual((await pedir(m, c, { plate: placa, ownerName: "Pessoa Dois" })).body, JUNTADO);
    const linhas = await linhasDaPlaca(m, placa);
    assert.equal(linhas.length, 1);
    assert.deepEqual([linhas[0]!.status, linhas[0]!.joined_entries.length, linhas[0]!.joined_entries[0].fields.ownerName], ["OPEN", 1, "Pessoa Dois"]);
    assert.ok(linhas[0]!.new_info_at);
  });

  test("TRI entrada: pedido da placa já aceita, com a OS em andamento, se junta e não cria segunda OS; com a OS terminada, entra um novo", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const placa = novaPlaca();
    await pedir(m, c, { ...COMPLETO, plate: placa });
    const [primeiro] = await linhasDaPlaca(m, placa);
    assert.equal((await aceitarRevisado(m, m.gestor, primeiro!.id)).status, 200);
    const os = await totalDeOs(m);
    for (const status of ["open", "in_progress"]) {
      await m.h.admin.$executeRaw`UPDATE work_orders SET status = ${status} WHERE id = ${(await linha(m, primeiro!.id)).work_order_id}::uuid`;
      assert.deepEqual((await pedir(m, c, { plate: placa, freeText: status })).body, JUNTADO);
    }
    assert.equal((await linhasDaPlaca(m, placa)).length, 1);
    assert.equal((await linha(m, primeiro!.id)).joined_entries.length, 2);
    assert.equal(await totalDeOs(m), os);
    await m.h.admin.$executeRaw`UPDATE work_orders SET status = 'completed' WHERE id = ${(await linha(m, primeiro!.id)).work_order_id}::uuid`;
    assert.deepEqual((await pedir(m, c, { plate: placa })).body, RECEBIDO);
    assert.deepEqual((await linhasDaPlaca(m, placa)).map((l) => l.status), ["RECEIVED", "OPEN"]);
  });

  test("TRI entrada: de outro órgão, linha própria juntada, cópia no principal e resposta de pedido novo", async () => {
    const m = await mundo();
    const [a, b] = [await novaCredencial(m, m.unidade), await novaCredencial(m, m.unidade)];
    const placa = novaPlaca();
    await pedir(m, a, { plate: placa });
    const segundo = await pedir(m, b, { plate: placa, freeText: "do segundo" });
    assert.deepEqual(segundo.body, RECEBIDO);
    const [principal] = await linhasDa(m, a);
    const [propria] = await linhasDa(m, b);
    assert.deepEqual([propria!.status, propria!.merged_into_id, propria!.plate], ["CANCELLED", principal!.id, placa]);
    assert.equal(segundo.fotos, propria!.photo_target_ref, "as fotos vão para a linha de quem pediu");
    assert.notEqual(segundo.fotos, principal!.photo_target_ref, "a resposta não aponta para o pedido do outro órgão");
    assert.equal(principal!.joined_entries[0].fields.freeText, "do segundo");
    assert.deepEqual((await pedir(m, b, { plate: placa, freeText: "outra vez" })).body, JUNTADO);
    assert.equal((await linhasDa(m, b)).length, 1);
    assert.equal((await linhasDa(m, a))[0]!.joined_entries.length, 2);
  });

  test("TRI entrada: dez pares simultâneos da mesma placa dão um pedido com os dois conteúdos", async () => {
    const m = await mundo();
    for (let volta = 0; volta < 10; volta += 1) {
      const c = await novaCredencial(m, m.unidade);
      const placa = novaPlaca();
      const r = await Promise.all(["um", "dois"].map((texto) => pedir(m, c, { plate: placa, freeText: texto })));
      assert.deepEqual(r.map((item) => item.status), [200, 200]);
      const linhas = await linhasDaPlaca(m, placa);
      assert.equal(linhas.length, 1);
      assert.deepEqual([linhas[0]!.raw_input.fields.freeText, linhas[0]!.joined_entries[0]?.fields.freeText].sort(), ["dois", "um"]);
    }
  });

  // Segura a trava da placa numa transação à parte: quem precisar dela espera, na ordem em que chegou.
  async function comPlacaPresa(m: MundoTriagem, placa: string, dentro: (esperar: (quantos: number) => Promise<void>) => Promise<void>): Promise<void> {
    const { acquireNamedLockExclusive } = await import("../src/database/financial-period-lock.js");
    await m.h.admin.$transaction(async (tx) => {
      await acquireNamedLockExclusive(tx, chaveDaPlaca(m, placa));
      await dentro((quantos) => waitForOwnAdvisoryWaiters(m.h.admin, { applicationName: APP, lockKey: chaveDaPlaca(m, placa), minWaiters: quantos, label: "fila da placa" }));
    }, { timeout: 30_000, maxWait: 30_000 });
  }

  const triar = async (m: MundoTriagem, id: string, corpo: Record<string, unknown>) =>
    noConsole(m, m.gestor, "PATCH", `/${id}/triage`, { expectedUpdatedAt: (await linha(m, id)).updated_at.toISOString(), ...corpo });

  test("TRI entrada: (a) contra a triagem que grava a mesma placa num pedido sem placa", async () => {
    const m = await mundo();
    for (let volta = 0; volta < 10; volta += 1) {
      const c = await novaCredencial(m, m.unidade);
      const placa = novaPlaca();
      await pedir(m, c, { freeText: "sem placa" });
      const [semPlaca] = await linhasDa(m, c);
      let entrada: Promise<{ status: number }>; let triagem: Promise<{ status: number; body: any }>;
      await comPlacaPresa(m, placa, async (esperar) => {
        const primeiro = volta % 2 === 0;
        if (primeiro) triagem = triar(m, semPlaca!.id, { plate: placa }); else entrada = pedir(m, c, { plate: placa, freeText: "com placa" });
        await esperar(1);
        if (primeiro) entrada = pedir(m, c, { plate: placa, freeText: "com placa" }); else triagem = triar(m, semPlaca!.id, { plate: placa });
        await esperar(2);
      });
      const [e, t] = await Promise.all([entrada!, triagem!]);
      assert.equal(e.status, 200, "a entrada nunca é recusada");
      const abertos = (await linhasDaPlaca(m, placa)).filter((l) => l.status === "OPEN");
      assert.equal(abertos.length, 1);
      const guardado = JSON.stringify(await linhasDa(m, c));
      assert.ok(guardado.includes("sem placa") && guardado.includes("com placa"));
      if (volta % 2 === 0) assert.equal(t.status, 200);
      else assert.deepEqual([t.status, t.body.error?.reason], [409, "open_request_same_plate"]);
    }
  });

  test("TRI entrada: (b) contra o aceite da mesma placa: uma OS e o conteúdo juntado", async () => {
    const m = await mundo();
    for (let volta = 0; volta < 10; volta += 1) {
      const c = await novaCredencial(m, m.unidade);
      const placa = novaPlaca();
      await pedir(m, c, { ...COMPLETO, plate: placa });
      const [primeiro] = await linhasDa(m, c);
      const os = await totalDeOs(m);
      const rota = `/${primeiro!.id}/receive`;
      const revisao = primeiro!.updated_at.toISOString();
      const [e, primeiroAceite] = await Promise.all([
        pedir(m, c, { plate: placa, freeText: "novo" }),
        noConsole(m, m.gestor, "POST", rota, { expectedUpdatedAt: revisao }),
      ]);
      assert.equal(e.status, 200, JSON.stringify(e.body));
      let aceite = primeiroAceite;
      if (primeiroAceite.status === 409) {
        assert.equal(primeiroAceite.body.error.reason, "request_changed");
        assert.equal((await linha(m, primeiro!.id)).status, "OPEN");
        assert.equal(await totalDeOs(m), os);
        aceite = await aceitarRevisado(m, m.gestor, primeiro!.id);
      }
      assert.equal(aceite.status, 200, JSON.stringify(aceite.body));
      const linhas = await linhasDa(m, c);
      assert.deepEqual([linhas.length, linhas[0]!.status, linhas[0]!.joined_entries.length], [1, "RECEIVED", 1]);
      assert.equal(await totalDeOs(m), os + 1);
    }
  });

  test("TRI entrada: (c) contra a triagem que troca a placa: grava um pedido da placa do policial, nunca 409", async () => {
    const m = await mundo();
    for (let volta = 0; volta < 10; volta += 1) {
      const c = await novaCredencial(m, m.unidade);
      const [x, y] = [novaPlaca(), novaPlaca()];
      await pedir(m, c, { plate: x });
      const [primeiro] = await linhasDa(m, c);
      let entrada: Promise<{ status: number }>; let triagem: Promise<{ status: number; body: any }>;
      await comPlacaPresa(m, x, async (esperar) => {
        triagem = triar(m, primeiro!.id, { plate: y });
        await esperar(1);
        entrada = pedir(m, c, { plate: x, freeText: "do policial" });
        await esperar(2);
      });
      const [e, t] = await Promise.all([entrada!, triagem!]);
      assert.deepEqual([e.status, t.status], [200, 200]);
      const deX = await linhasDaPlaca(m, x);
      assert.deepEqual([deX.length, deX[0]!.status, deX[0]!.raw_input.fields.freeText], [1, "OPEN", "do policial"]);
      assert.deepEqual([(await linha(m, primeiro!.id)).plate, (await linha(m, primeiro!.id)).joined_entries.length], [y, 0]);
    }
  });

  test("TRI entrada: (c2) a linha muda de placa por fora da trava, entre a procura e a releitura: a entrada refaz", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const [x, y] = [novaPlaca(), novaPlaca()];
    await pedir(m, c, { plate: x });
    const [primeiro] = await linhasDa(m, c);
    const { waitForOwnBlockedStatement } = await import("./helpers/pg-barrier.js");
    let entrada: Promise<{ status: number }>;
    await m.h.admin.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE authority_removal_requests SET plate = ${y} WHERE id = ${primeiro!.id}::uuid`;
      entrada = pedir(m, c, { plate: x, freeText: "do policial" });
      await waitForOwnBlockedStatement(m.h.admin, { applicationName: APP, fragment: "FOR UPDATE", label: "entrada à espera da linha" });
    }, { timeout: 30_000 });
    assert.equal((await entrada!).status, 200);
    assert.deepEqual((await linhasDaPlaca(m, x)).map((l) => l.raw_input.fields.freeText), ["do policial"]);
    assert.equal((await linha(m, primeiro!.id)).joined_entries.length, 0);
  });

  // Faz o INSERT da credencial bater na chave da placa aberta nas N primeiras vezes (a sequência não volta com a transação).
  async function comViolacao(m: MundoTriagem, credencial: string, vezes: number, dentro: () => Promise<void>): Promise<void> {
    const s = `tri_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const { withRoleCatalogLock } = await import("./helpers/auth-identity-fixture.js");
    await withRoleCatalogLock(m.h.admin, async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SEQUENCE ${s}_seq`);
      await tx.$executeRawUnsafe(`CREATE FUNCTION ${s}_fn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $f$ BEGIN
      IF NEW.credential_id = '${credencial}'::uuid AND nextval('public.${s}_seq') <= ${vezes} THEN
        RAISE EXCEPTION 'duplicate key value violates unique constraint "authority_removal_requests_open_plate_key"' USING ERRCODE = '23505', CONSTRAINT = 'authority_removal_requests_open_plate_key';
      END IF; RETURN NEW; END $f$`);
      await tx.$executeRawUnsafe(`CREATE TRIGGER ${s}_tg BEFORE INSERT ON authority_removal_requests FOR EACH ROW EXECUTE FUNCTION ${s}_fn()`);
    });
    try {
      await dentro();
    } finally {
      await withRoleCatalogLock(m.h.admin, async (tx) => {
        await tx.$executeRawUnsafe(`DROP TRIGGER ${s}_tg ON authority_removal_requests`);
        await tx.$executeRawUnsafe(`DROP FUNCTION ${s}_fn()`);
        await tx.$executeRawUnsafe(`DROP SEQUENCE ${s}_seq`);
      });
    }
  }

  test("TRI entrada: (d) violação do índice na primeira tentativa refaz; nas três, falha técnica sem gravar, e o reenvio grava uma vez", async () => {
    const m = await mundo();
    const c1 = await novaCredencial(m, m.unidade);
    await comViolacao(m, c1, 1, async () => assert.deepEqual((await pedir(m, c1, { plate: novaPlaca(), freeText: "x" })).body, RECEBIDO));
    assert.equal((await linhasDa(m, c1))[0]!.raw_input.fields.freeText, "x");

    const c2 = await novaCredencial(m, m.unidade);
    const corpo = { plate: novaPlaca(), clientActionId: randomUUID() };
    await comViolacao(m, c2, 3, async () => assert.ok((await pedir(m, c2, corpo)).status >= 500));
    assert.equal((await linhasDa(m, c2)).length, 0);
    assert.deepEqual([(await pedir(m, c2, corpo)).body, (await pedir(m, c2, corpo)).body], [RECEBIDO, RECEBIDO]);
    assert.deepEqual((await linhasDa(m, c2)).map((l) => l.joined_entries.length), [0]);
  });

  test("TRI entrada: (e) duas junções cruzadas com uma terceira linha apontando para a primeira", async () => {
    const m = await mundo();
    for (let volta = 0; volta < 10; volta += 1) {
      const [ca, cb, cc] = [await novaCredencial(m, m.unidade), await novaCredencial(m, m.unidade), await novaCredencial(m, m.unidade)];
      const placa = novaPlaca();
      await pedir(m, ca, { plate: placa });
      await pedir(m, cc, { plate: placa });
      await pedir(m, cb, { freeText: "sem placa" });
      const [[a], [b], [terceira]] = [await linhasDa(m, ca), await linhasDa(m, cb), await linhasDa(m, cc)];
      await triar(m, a!.id, { plate: null });
      const r = await Promise.all([
        juntarRevisados(m, m.gestor, a!.id, b!.id),
        juntarRevisados(m, m.gestor, b!.id, a!.id),
      ]);
      assert.deepEqual(r.map((item) => item.status).sort(), [200, 409], JSON.stringify(r.map((item) => item.body.error)));
      const [fa, fb, fc] = [await linha(m, a!.id), await linha(m, b!.id), await linha(m, terceira!.id)];
      const vencedor = r[0]!.status === 200 ? fb : fa;
      const juntado = r[0]!.status === 200 ? fa : fb;
      assert.deepEqual([vencedor.status, vencedor.merged_into_id, juntado.status, juntado.merged_into_id], ["OPEN", null, "CANCELLED", vencedor.id]);
      assert.equal(fc.merged_into_id, vencedor.id, "ninguém aponta para pedido juntado");
    }
  });

  test("TRI entrada: o mesmo envio repetido tem um efeito só", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const corpo = { plate: novaPlaca(), clientActionId: randomUUID() };
    assert.deepEqual([(await pedir(m, c, corpo)).body, (await pedir(m, c, corpo)).body], [RECEBIDO, RECEBIDO]);
    assert.deepEqual((await linhasDa(m, c)).map((l) => l.joined_entries.length), [0]);
    const semPlaca = { freeText: "sem placa", clientActionId: randomUUID() };
    await Promise.all([pedir(m, c, semPlaca), pedir(m, c, semPlaca)]);
    assert.equal((await linhasDa(m, c)).filter((l) => l.plate === null).length, 1);
  });

  test("TRI entrada: o mesmo identificador com conteúdo diferente é juntado, uma vez", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const corpo = { plate: novaPlaca(), clientActionId: randomUUID() };
    await pedir(m, c, corpo);
    const outro = { ...corpo, ownerName: "Pessoa Dois" };
    assert.deepEqual([(await pedir(m, c, outro)).body, (await pedir(m, c, outro)).body], [JUNTADO, JUNTADO]);
    assert.deepEqual((await linhasDa(m, c)).map((l) => l.joined_entries.length), [1]);
  });

  test("TRI entrada: reenvio depois da OS terminada: igual não cria linha; diferente grava pedido novo sem repetir o identificador", async () => {
    const m = await mundo();
    const c = await novaCredencial(m, m.unidade);
    const corpo = { ...COMPLETO, plate: novaPlaca(), clientActionId: randomUUID() };
    await pedir(m, c, corpo);
    const [primeiro] = await linhasDa(m, c);
    assert.equal((await aceitarRevisado(m, m.gestor, primeiro!.id)).status, 200);
    await m.h.admin.$executeRaw`UPDATE work_orders SET status = 'completed' WHERE id = ${(await linha(m, primeiro!.id)).work_order_id}::uuid`;
    assert.deepEqual((await pedir(m, c, corpo)).body, RECEBIDO);
    assert.equal((await linhasDa(m, c)).length, 1);
    const outro = { ...corpo, freeText: "diferente" };
    assert.deepEqual([(await pedir(m, c, outro)).body, (await pedir(m, c, outro)).body], [RECEBIDO, RECEBIDO]);
    const linhas = await linhasDa(m, c);
    assert.deepEqual([linhas.length, linhas[1]!.client_action_id, linhas[1]!.joined_entries.length], [2, null, 0]);
  });
}
