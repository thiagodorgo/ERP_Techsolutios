// B-OPERADOR-VE-DEBITOS-LIBERACAO — o Operador de pátio vê o que o veículo deve e conclui a liberação. PostgreSQL, pela rede
// e com SESSÃO REAL (e-mail e senha), perfil, permissão e alcance gravados no banco, aplicação sob papel NOSUPERUSER
// NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento.
//   T-02 lê os débitos do pátio dele, iguais aos que a Liberação vê, em toda situação; fora do pátio, o mesmo 404;
//   T-03 conclui a liberação vendo a dívida, e só depois de paga e autorizada por outra pessoa;
//   T-04 as recusas de dinheiro aqui; o percurso de todas as rotas em -rotas-fatia-<n>-db (arranjo em helpers/operador-ve-debitos-db.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  a,
  approve,
  b,
  call,
  connectionString,
  DENIED,
  montarSuite,
  ok,
  OPERATOR,
  people,
  person,
  type Person,
  query,
  readAll,
  READS,
  reason,
  recipient,
  run,
  settle,
  step,
  vehicle,
} from "./helpers/operador-ve-debitos-db.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

if (!connectionString) {
  test("B-OPERADOR-VE-DEBITOS db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  montarSuite();

  test("operador de patio le os debitos do patio dele, iguais aos da liberacao", async () => {
    const releasing = await vehicle();
    await ok("abrir a liberação", step(people.liberacao, releasing, "start", recipientForStart), 201);
    const paidInPart = await vehicle();
    await run(`UPDATE process_charges SET settled_at = now() WHERE process_id = $1::uuid AND unit_amount = 80`, paidInPart);
    const released = await vehicle();
    await ok("abrir a liberação", step(people.liberacao, released, "start", recipientForStart), 201);
    await ok("quem retira", step(people.liberacao, released, "recipient", recipient));
    await ok("receber", settle(people.liberacao, released, "230.00"));
    await approve(released);
    await ok("concluir", step(people.liberacao, released, "consume"));
    const custody = await vehicle();
    const cases: ReadonlyArray<readonly [string, string, readonly [string, string, string]]> = [
      ["a caminho do pátio", await vehicle({ status: "IN_REMOVAL" }), ["230.00", "0.00", "230.00"]],
      ["na recepção", await vehicle({ status: "RECEPTION" }), ["230.00", "0.00", "230.00"]],
      ["em custódia", custody, ["230.00", "0.00", "230.00"]],
      ["em liberação", releasing, ["230.00", "0.00", "230.00"]],
      ["pago em parte", paidInPart, ["230.00", "80.00", "150.00"]],
      ["liberado", released, ["230.00", "230.00", "0.00"]],
    ];
    for (const [label, processId, amounts] of cases) {
      const mine = await readAll(people.operador, processId);
      for (const route of READS.slice(0, 6)) assert.equal(mine[route]![0], 200, `${label} ${route}: ${JSON.stringify(mine[route])}`);
      const statement = mine["charges/statement"]![1];
      assert.deepEqual([statement.total, statement.paidTotal, statement.balance], amounts, label);
      assert.deepEqual(mine.charges![1].items.map((item: any) => item.totalAmount).sort(), ["150.00", "80.00"], label);
      assert.deepEqual(mine, await readAll(people.liberacao, processId), `${label}: igual, centavo a centavo, ao que a Liberação vê`);
    }
    const done = await readAll(people.operador, released);
    // Concluída, a liberação sai da leitura "em andamento"; o valor dela fica na linha do tempo.
    const releasedAmount = (events: any) => events.items.find((item: any) => item.type === "RELEASE").payload.settledTotal;
    assert.equal(releasedAmount(done.events![1]), "230.00", "o valor da liberação aparece");
    const term = async (who: Person) => (await ok("termo", call(who, "GET", `/impound-processes/${releasing}/release/term`))).data.charges;
    const seen = await term(people.operador);
    assert.deepEqual([seen.total, seen.items.map((item: any) => item.total).sort()], ["230.00", ["150.00", "80.00"]], "os valores do termo aparecem");

    // Fora do alcance: a resposta é a MESMA de um processo que não existe, sem valor nenhum no corpo.
    const inYardY = await vehicle({ yard: a.yardY });
    const inOrgB = await vehicle({ org: b });
    for (const route of READS.slice(0, 4)) {
      const get = (who: Person, processId: string) => call(who, "GET", `/impound-processes/${processId}/${route}`);
      const missing = await get(people.operador, randomUUID());
      assert.equal(missing.status, 404, route);
      for (const [label, who, processId] of [
        ["outro pátio", people.operador, inYardY],
        ["o vizinho no meu pátio", people.operadorY, custody],
        ["outra organização", people.operador, inOrgB],
        ["a outra organização no meu", people.operadorB, custody],
        ["sem pátio nenhum", people.semPatio, custody],
      ] as const) {
        const got = await get(who, processId);
        assert.deepEqual([got.status, got.text], [404, missing.text], `${label}: ${route}`);
      }
      assert.equal((await get(people.operadorY, inYardY)).status, 200, `controle: no próprio pátio abre (${route})`);
      assert.equal((await get(people.operadorB, inOrgB)).status, 200, `controle: na própria organização abre (${route})`);
      assert.deepEqual(reason(await get(people.negado, custody)), DENIED, `negação individual vence o perfil: ${route}`);
    }
    const hidden = await ok("linha do tempo de quem tem a negação", call(people.negado, "GET", `/impound-processes/${released}/events`));
    assert.equal(releasedAmount(hidden), null, "a negação também esconde o valor da liberação");
    const redacted = await term(people.negado);
    assert.deepEqual([redacted.total, redacted.items.map((item: any) => item.total)], [null, [null, null]], "e os valores do termo");
  });

  test("operador conclui a liberacao vendo a divida", async () => {
    const who = people.operador;
    const processId = await vehicle();
    const balance = async () => (await ok("extrato", call(who, "GET", `/impound-processes/${processId}/charges/statement`))).balance;
    await ok("o Operador abre a liberação", step(who, processId, "start", recipientForStart), 201);
    await ok("quem retira", step(who, processId, "recipient", recipient));
    assert.equal(await balance(), "230.00", "ele vê a dívida inteira");
    assert.deepEqual(reason(await settle(who, processId, "230.00")), DENIED, "ele não recebe");
    assert.deepEqual(
      reason(await step(who, processId, "approve", { authority_reference: "OF-1/2026", document_id: randomUUID() })), DENIED, "ele não autoriza");
    assert.equal((await step(who, processId, "consume")).status, 409, "sem pagar e sem autorizar não sai");

    await approve(processId);
    assert.deepEqual(reason(await step(who, processId, "consume")), [409, "release_debts_unsettled"], "autorizado, mas com débito em aberto");
    assert.equal(await balance(), "230.00", "a recusa não mexe na dívida");
    await ok("a Liberação recebe", settle(people.liberacao, processId, "230.00"));
    assert.equal(await balance(), "0.00", "ele vê que está pago");
    assert.equal((await ok("o Operador conclui", step(who, processId, "consume"))).data.status, "COMPLETED");
    const [saved] = await query(`SELECT status::text AS status FROM impound_processes WHERE id = $1::uuid`, processId);
    assert.equal(saved.status, "RELEASED");
  });

  test("nenhuma outra rota se abre para o operador (recebimento, estorno e financeiro recusados sem valor)", async () => {
    const wide = await person(a, OPERATOR);
    const processId = await vehicle();
    const base = `/impound-processes/${processId}`;
    for (const [method, route, body] of [
      ["POST", `${base}/charges/settle`, {}],
      ["POST", `${base}/settlement-receipt/${randomUUID()}/reverse`, {}],
      ["POST", `${base}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount: "1.00" }],
      ["POST", `${base}/charges/removal`, {}],
      ["POST", `${base}/charge-comments`, { body: "Observação" }],
      ["GET", `${base}/charges/statement?asOf=2026-12-31`, undefined],
      ["GET", `${base}/settlement-receipts`, undefined],
      ["GET", `${base}/settlement-receipt/${randomUUID()}`, undefined],
      ["POST", `${base}/release/approve`, {}],
      ["GET", "/financial-titles", undefined],
      ["GET", "/financial-entries", undefined],
      ["GET", "/financial-accounts", undefined],
    ] as const) {
      const got = await call(wide, method, route, body);
      assert.deepEqual(reason(got), DENIED, `${method} ${route}: ${got.text}`);
      assert.equal(/150\.00|230\.00/.test(got.text), false, `${route}: a recusa não traz valor`);
    }
  });
}
