import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

import {
  aceitarRevisado, COMPLETO, desmontarMundoTriagem, linhasDa, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, novaUnidade, pedir, pessoa,
} from "./helpers/triagem-mundo.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("F2 alarme exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  test("F2 HTTP: alarme OPEN recorta o alcance, preserva o GET comum e drena uma janela com mais de 200 novidades", async (t) => {
    const m = await montarMundoTriagem(connectionString);
    t.after(() => desmontarMundoTriagem(m));

    const leitor = await pessoa(m, "operator", { patios: [m.p1] });
    const credencial = await novaCredencial(m, m.unidade);
    // F13 (credential_unit_not_null): a credencial de fora nasce com unidade da MESMA organização (outraOrg);
    // o caso medido é o isolamento entre organizações, não a ausência de unidade (dado de fixture).
    const credencialFora = await novaCredencial({ h: m.h, org: m.outraOrg }, await novaUnidade(m.h.admin, m.outraOrg, m.fora));
    const placa = novaPlaca();
    const primeiro = await pedir(m, credencial, { ...COMPLETO, plate: placa });
    assert.equal(primeiro.status, 200, JSON.stringify(primeiro.body));
    const antigo = (await linhasDa(m, credencial))[0];

    // created_at é o mesmo para o lote inteiro e conserva os microssegundos no cursor.
    const inserir = (org: string, cred: string, patio: string, total: number, status = "OPEN") =>
      m.h.admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_removal_requests (tenant_id, credential_id, yard_id, status, requested_at)
        SELECT ${org}::uuid, ${cred}::uuid, ${patio}::uuid, ${status}, '2020-01-01T00:00:00Z'::timestamptz
        FROM generate_series(1, ${total}::int)
        RETURNING id`;

    const comuns = "?status=OPEN&limit=200";
    const ler = async (sufixo: string, quem = leitor) => {
      const resposta = await noConsole(m, quem, "GET", comuns + sufixo);
      assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
      return resposta.body as {
        data: Array<{ id: string }>;
        pagination: { total: number; limit: number; offset: number };
        alarm: { newIds: string[]; cursor: string; hasMore: boolean };
      };
    };
    const novidades = (cursor: string, quem = leitor) => ler(`&alarm=true&alarmCursor=${encodeURIComponent(cursor)}`, quem);

    await inserir(m.org, credencial, m.p1, 200);
    const comum = await ler("");
    assert.equal(comum.pagination.total, 201);
    assert.equal(comum.data.length, 200);
    assert.ok(!comum.data.some(({ id }) => id === antigo.id));
    const { alarm: baseline, ...mesmaPagina } = await ler("&alarm=true");
    assert.deepEqual(mesmaPagina, comum);
    assert.deepEqual([baseline.newIds, baseline.hasMore], [[], false]);
    const baselineGestor = (await ler("&alarm=true", m.gestor)).alarm;

    const complemento = await pedir(m, credencial, { ...COMPLETO, plate: placa, freeText: "Complemento sintético" });
    assert.equal(complemento.status, 200, JSON.stringify(complemento.body));
    const reordenado = await novidades(baseline.cursor);
    assert.equal(reordenado.data[0].id, antigo.id);
    assert.deepEqual(reordenado.alarm.newIds, []);

    const recebido = await aceitarRevisado(m, m.gestor, antigo.id);
    assert.equal(recebido.status, 200, JSON.stringify(recebido.body));
    assert.equal(recebido.body.data.status, "RECEIVED");
    const aposAceite = await novidades(reordenado.alarm.cursor);
    assert.deepEqual(aposAceite.alarm.newIds, []);

    const placaNova = novaPlaca();
    const novo = await pedir(m, credencial, { ...COMPLETO, plate: placaNova });
    assert.equal(novo.status, 200, JSON.stringify(novo.body));
    const novoId = (await linhasDa(m, credencial)).find(({ plate }) => plate === placaNova)?.id;
    assert.ok(novoId);

    const lote = (await inserir(m.org, credencial, m.p1, 201)).map(({ id }) => id).sort();
    const [outroPatio] = await inserir(m.org, credencial, m.p2, 1);
    await inserir(m.outraOrg, credencialFora, m.fora, 1);
    await inserir(m.org, credencial, m.p1, 1, "CANCELLED");

    const primeira = await novidades(aposAceite.alarm.cursor);
    const esperados = [novoId, ...lote];
    assert.deepEqual(primeira.alarm.newIds, esperados.slice(0, 200));
    assert.equal(primeira.alarm.hasMore, true);
    assert.ok(!primeira.data.some(({ id }) => id === novoId));
    assert.deepEqual(primeira.data, (await ler("")).data);

    const [doProximoIntervalo] = await inserir(m.org, credencial, m.p1, 1);
    const segunda = await novidades(primeira.alarm.cursor);
    assert.deepEqual(segunda.alarm.newIds, esperados.slice(200));
    assert.equal(segunda.alarm.hasMore, false);
    const terceira = await novidades(segunda.alarm.cursor);
    assert.deepEqual(terceira.alarm.newIds, [doProximoIntervalo.id]);
    assert.deepEqual((await novidades(terceira.alarm.cursor)).alarm.newIds, []);

    const gestor1 = await novidades(baselineGestor.cursor, m.gestor);
    const gestor2 = await novidades(gestor1.alarm.cursor, m.gestor);
    assert.deepEqual(
      [...gestor1.alarm.newIds, ...gestor2.alarm.newIds].sort(),
      [...esperados, outroPatio.id, doProximoIntervalo.id].sort(),
    );

    const invalido = await noConsole(m, leitor, "GET", comuns + "&alarm=true&alarmCursor=invalido");
    assert.deepEqual([invalido.status, invalido.body.error.reason], [400, "alarm_cursor_invalid"]);
  });
}
