// B-LEG-M04-08 C/08c — porta de decisão de contas (primeiro recorte). Sem efeito financeiro: a decisão não
// grava título, baixa nem ajuste. Só é candidato a obrigação quem tem estado aberto comprovado pelo mapa do
// extrator, conta competente com vínculo do produtor e valor exato em centavos. O estado nunca é inferido por
// nome ou valor, e a decisão não preenche justificativa nem autor de uma baixa.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileLegacyM04ColumnPlan, m04HoldDraft } from "../src/modules/legacy-import/importers/m04.js";

const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
const rows = lines.map((line) => {
  const [itemId, , origin, description, , usage] = line.split(";");
  return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
});
const plan = compileLegacyM04ColumnPlan(rows);

const origem = { table: "contas", sourceKey: "42" };
const contaAberta = {
  ct_id: "42", ct_valor: "1234,56", ct_banco: "001", ct_cliente_forn: "9",
  ct_emissao: "2020-01-01", ct_vencto: "2020-02-01", ct_receber_pagar: "R",
};
const provaAberto = {
  accountState: { state: "open", isTest: false },
  accountProducer: { table: "bancos", sourceKey: "001" },
};

async function porta() {
  const { decideM04AccountCandidate } = await import("../src/modules/legacy-import/importers/m04.import.js");
  return decideM04AccountCandidate;
}

test("T-08C-CANDIDATO aberto comprovado com conta competente e valor exato vira candidato, sem autor ou justificativa de baixa", async () => {
  const decide = await porta();
  const decision = decide(plan, origem, contaAberta, provaAberto);
  assert.equal(decision.kind, "candidate");
  if (decision.kind !== "candidate") return;
  assert.equal(decision.sourceKey, "42");
  assert.equal(decision.cents, 123456n);
  assert.equal(decision.amountOriginal, "1234,56");
  assert.equal(decision.accountSourceKey, "001");
  assert.equal(decision.values.ct_valor, "1234,56");
  // Forma fechada: a porta mantém sourceKey e centavos e não preenche justificativa nem autor de uma baixa.
  assert.deepEqual(Object.keys(decision).sort(), ["accountSourceKey", "amountOriginal", "cents", "kind", "sourceKey", "values"]);
  assert.ok(!Object.keys(decision).some((key) => /autor|justific|baixa/i.test(key)));
});

test("T-08C-CANDIDATO estado terminal na primeira carga permanece histórico", async () => {
  const decide = await porta();
  for (const state of ["closed", "cancelled", "deleted"]) {
    const decision = decide(plan, origem, contaAberta, { accountState: { state, isTest: false } });
    assert.equal(decision.kind, "history", state);
    if (decision.kind === "history") assert.equal(decision.sourceKey, "42");
  }
  const divergente = decide(plan, origem, { ...contaAberta, ct_id: "43" }, { accountState: { state: "closed", isTest: false } });
  assert.deepEqual(divergente, { kind: "hold", sourceKey: "42", motive: "par_incompleto", unprovenKey: true });
  for (const state of ["closed", "open"]) {
    for (const sourceKey of ["", "   "]) {
      const decision = decide(plan, { ...origem, sourceKey }, { ...contaAberta, ct_id: sourceKey },
        { ...provaAberto, accountState: { state, isTest: false } });
      assert.deepEqual(decision, { kind: "hold", sourceKey, motive: "par_incompleto", unprovenKey: true });
    }
  }
  // Encerrado que continua encerrado num retrato novo não é reapresentação: permanece histórico.
  const replays = decide(plan, origem, contaAberta, { accountState: { state: "closed", isTest: false } }, { recordClass: "historical" });
  assert.equal(replays.kind, "history");
});

test("T-08C-CANDIDATO histórico reapresentado como aberto sem rito de revisão aprovado fica em espera", async () => {
  const decide = await porta();
  const decision = decide(plan, origem, contaAberta, provaAberto, { recordClass: "historical" });
  assert.equal(decision.kind, "hold");
  if (decision.kind === "hold") {
    assert.equal(decision.motive, "encerrado_reaparece_aberto");
    assert.equal(decision.sourceKey, "42");
  }
});

test("T-08C-CANDIDATO linha de teste nunca é candidata", async () => {
  const decide = await porta();
  const decision = decide(plan, origem, contaAberta, {
    accountState: { state: "open", isTest: true },
    accountProducer: { table: "bancos", sourceKey: "001" },
  });
  assert.equal(decision.kind, "hold");
  if (decision.kind === "hold") assert.equal(decision.motive, "linha_de_teste");
});

test("T-08C-CANDIDATO prova ou estado ausentes preservam a origem em espera, sem inferir por nome ou valor", async () => {
  const decide = await porta();
  // Prova ausente: o extrator não comprovou nada.
  const semProva = decide(plan, origem, contaAberta, null);
  assert.equal(semProva.kind, "hold");
  if (semProva.kind === "hold") assert.equal(semProva.motive, "status_desconhecido");
  // Prova sem a classificação do estado legada.
  const semEstado = decide(plan, origem, contaAberta, { accountProducer: { table: "bancos", sourceKey: "001" } });
  assert.equal(semEstado.kind, "hold");
  if (semEstado.kind === "hold") assert.equal(semEstado.motive, "status_desconhecido");
  // Estado não canônico: a porta não traduz "ABERTA" nem "quitado" por conta própria.
  const naoCanonico = decide(plan, origem, contaAberta, { accountState: { state: "ABERTA", isTest: false } });
  assert.equal(naoCanonico.kind, "hold");
  if (naoCanonico.kind === "hold") assert.equal(naoCanonico.motive, "status_desconhecido");
  // Nome e marca de cancelamento não decidem estado: linha com cara de encerrada e estado aberto comprovado é candidata.
  const caraDeEncerrada = decide(plan, origem, { ...contaAberta, ct_nome: "CANCELADA", ct_canc: "S" }, provaAberto);
  assert.equal(caraDeEncerrada.kind, "candidate");
  if (caraDeEncerrada.kind === "candidate") assert.equal(caraDeEncerrada.cents, 123456n);
});

test("T-08C-CANDIDATO preserva os centavos exatos do candidato e recusa valor que não é exato", async () => {
  const decide = await porta();
  for (const ct_valor of ["0,00", "-0,01", "10000000000,00", "9007199254740993,21"]) {
    assert.deepEqual(decide(plan, origem, { ...contaAberta, ct_valor }, provaAberto),
      { kind: "hold", sourceKey: "42", motive: "valor_invalido" }, ct_valor);
  }
  for (const [ct_valor, cents] of [["0,01", 1n], ["0,05", 5n], ["9999999999,99", 999999999999n]] as const) {
    const decision = decide(plan, origem, { ...contaAberta, ct_valor }, provaAberto);
    assert.equal(decision.kind, "candidate");
    if (decision.kind === "candidate") assert.equal(decision.cents, cents);
  }
  // Sujeira de milhar não é valor exato.
  const sujo = decide(plan, origem, { ...contaAberta, ct_valor: "1,234" }, provaAberto);
  assert.equal(sujo.kind, "hold");
  if (sujo.kind === "hold") assert.equal(sujo.motive, "valor_invalido");
  // Aberto sem valor, valor vazio ou valor nulo: sem valor exato não há candidato.
  for (const variante of [undefined, "", null]) {
    const { ct_valor: _descartado, ...semValor } = contaAberta;
    const row = variante === undefined ? semValor : { ...semValor, ct_valor: variante };
    const decision = decide(plan, origem, row, provaAberto);
    assert.equal(decision.kind, "hold", JSON.stringify(variante));
    if (decision.kind === "hold") assert.equal(decision.motive, "valor_invalido");
  }
});

test("T-08C-CANDIDATO exige sourceKey exata e conta competente vinculada ao produtor", async () => {
  const decide = await porta();
  // ct_id divergente da chave exata da origem.
  const chave = decide(plan, { table: "contas", sourceKey: "43" }, contaAberta, provaAberto);
  assert.equal(chave.kind, "hold");
  if (chave.kind === "hold") {
    assert.equal(chave.motive, "par_incompleto");
    assert.equal(chave.unprovenKey, true);
  }
  // ct_id numérico que confere com a chave segue a disciplina do acervo: valor não textual é inválido.
  const numerico = decide(plan, origem, { ...contaAberta, ct_id: 42 }, provaAberto);
  assert.equal(numerico.kind, "hold");
  if (numerico.kind === "hold") assert.equal(numerico.motive, "valor_invalido");
  // Conta ausente: sem referência de banco não há conta competente.
  const { ct_banco: _descartado, ...semBanco } = contaAberta;
  const semConta = decide(plan, origem, semBanco, provaAberto);
  assert.equal(semConta.kind, "hold");
  if (semConta.kind === "hold") assert.equal(semConta.motive, "par_incompleto");
  // Vínculo do produtor ausente: a conta referenciada ainda não está comprovada.
  const semProdutor = decide(plan, origem, contaAberta, { accountState: { state: "open", isTest: false } });
  assert.equal(semProdutor.kind, "hold");
  if (semProdutor.kind === "hold") assert.equal(semProdutor.motive, "conta_bancaria_a_confirmar");
  // Produtor de outra fonte não é conta competente.
  const outraFonte = decide(plan, origem, contaAberta, {
    accountState: { state: "open", isTest: false },
    accountProducer: { table: "financeiras", sourceKey: "001" },
  });
  assert.equal(outraFonte.kind, "hold");
  if (outraFonte.kind === "hold") assert.equal(outraFonte.motive, "conta_bancaria_a_confirmar");
  // Produtor vinculado a outra conta.
  const outraConta = decide(plan, origem, contaAberta, {
    accountState: { state: "open", isTest: false },
    accountProducer: { table: "bancos", sourceKey: "002" },
  });
  assert.equal(outraConta.kind, "hold");
  if (outraConta.kind === "hold") assert.equal(outraConta.motive, "conta_bancaria_a_confirmar");
  // A porta é de contas: outra origem é erro técnico, não espera.
  assert.throws(() => decide(plan, { table: "conta_corrente", sourceKey: "1" }, {}, provaAberto), /legacy_m04_candidate_table_invalid:conta_corrente/);
});

test("T-08C-CANDIDATO mantém os fatos de baixa crus nos valores e retém linha suja", async () => {
  const decide = await porta();
  // Fatos de valor e baixa com fonte nominal no inventário: a porta preserva crus, sem autor nem justificativa.
  const comBaixa = decide(plan, origem, {
    ...contaAberta, ct_pagto: "2020-02-01", ct_valorpago: "1234,56", ct_taxa: "0,00", ct_baixado_por: "7", ct_quitado: "S",
  }, provaAberto);
  assert.equal(comBaixa.kind, "candidate");
  if (comBaixa.kind === "candidate") {
    assert.equal(comBaixa.values.ct_pagto, "2020-02-01");
    assert.equal(comBaixa.values.ct_valorpago, "1234,56");
    assert.equal(comBaixa.values.ct_baixado_por, "7");
    assert.equal(comBaixa.cents, 123456n);
  }
  // Campo estruturalmente vazio preenchido.
  const estrutural = decide(plan, origem, { ...contaAberta, ct_json: "{}" }, provaAberto);
  assert.equal(estrutural.kind, "hold");
  if (estrutural.kind === "hold") assert.equal(estrutural.motive, "campo_estrutural_preenchido");
  // Coluna fora do inventário.
  const desconhecida = decide(plan, origem, { ...contaAberta, coluna_nova: "x" }, provaAberto);
  assert.equal(desconhecida.kind, "hold");
  if (desconhecida.kind === "hold") assert.equal(desconhecida.motive, "campo_desconhecido");
});

test("T-08C-CANDIDATO motivos da porta compõem com os códigos fechados da espera", async () => {
  const motives = [
    "encerrado_reaparece_aberto", "linha_de_teste", "status_desconhecido", "par_incompleto",
    "conta_bancaria_a_confirmar", "campo_desconhecido", "campo_estrutural_preenchido", "valor_invalido",
  ] as const;
  for (const motive of motives) {
    const drafts = m04HoldDraft("contas", "ref-opaca", [motive]);
    assert.equal(drafts.length, 1, motive);
    assert.equal(drafts[0]!.reason, `m04_${motive}`);
  }
  // Matriz E-R4: histórico encerrado que reaparece aberto → AMBIGUOUS_OPEN_STATE blocking.
  assert.deepEqual(m04HoldDraft("contas", "ref-opaca", ["encerrado_reaparece_aberto"]), [
    { sourceTable: "contas", sourceKeyRef: "ref-opaca", issueCode: "AMBIGUOUS_OPEN_STATE", severity: "blocking", reason: "m04_encerrado_reaparece_aberto" },
  ]);
});

test("identidade financeira M04 conserva a chave exata, o tipo de efeito e a ordem canônica", async () => {
  const { legacyM04OriginActionId, legacyM04PairOrigin, legacyM04RowOrigin } =
    await import("../src/modules/legacy-import/importers/m04.js");
  const left = legacyM04RowOrigin("contas", "001", "legacy");
  const right = legacyM04RowOrigin("contas", "1", "legacy");
  const origin = legacyM04PairOrigin(left, right);
  assert.equal(legacyM04OriginActionId(origin, "obligation"),
    legacyM04OriginActionId(legacyM04PairOrigin(right, left), "obligation"));
  assert.notEqual(legacyM04OriginActionId(left, "obligation"), legacyM04OriginActionId(right, "obligation"));
  assert.notEqual(legacyM04OriginActionId(left, "obligation"), legacyM04OriginActionId(left, "settlement"));
});


test("T-21/T-30: uma obrigação cria um título e o mesmo destino volta em outro retrato", async () => {
  const { randomUUID } = await import("node:crypto");
  const { createDefaultFinancialUnitOfWork } = await import("../src/modules/financial-uow/financial-uow.js");
  const { applyLegacyM04Finance, buildM04ClaimInput, buildM04MoneyProjection, decideM04AccountCandidate } =
    await import("../src/modules/legacy-import/importers/m04.import.js");
  const { legacyM04RowOrigin } = await import("../src/modules/legacy-import/importers/m04.js");
  const { seedMemoryTitleAccount } = await import("./financial-title-account-fixture.js");
  const tenantId = randomUUID();
  const account = { id: await seedMemoryTitleAccount(tenantId), currency: "BRL" };
  const uow = await createDefaultFinancialUnitOfWork();
  const candidate = decideM04AccountCandidate(plan, origem, contaAberta, provaAberto);
  assert.ok(candidate.kind === "candidate");
  const projection = buildM04MoneyProjection(candidate);
  assert.ok(projection);
  const facts = {
    tenantId, origin: legacyM04RowOrigin("contas", "42", "legacy"), actorUserId: randomUUID(),
    sourceSnapshot: "retrato-um", transformerVersion: "1", projection, account,
    party: { id: randomUUID(), name: "Contraparte sintética" },
  };
  const { getMemoryFinancialPeriodCloseRepositoryForTests } =
    await import("../src/modules/financial-titles/financial-title.service.js");
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(tenantId, "2020-03", "closed");
  const closed = {
    ...facts, origin: legacyM04RowOrigin("contas", "period-closed", "legacy"),
    projection: { ...projection, issueDate: "2020-03-01", dueDate: "2020-04-01" },
  };
  const overpaid = {
    ...facts, origin: legacyM04RowOrigin("contas", "overpaid", "legacy"),
    settlement: { cents: projection.cents + 1n, paidOn: "2020-02-01", historicalAuthorId: randomUUID(), paymentMethod: "pix" as const },
  };
  await uow.run(tenantId, async (ctx) => {
    assert.deepEqual(await applyLegacyM04Finance(ctx, closed, undefined), { kind: "hold", motive: "periodo_fechado" });
    assert.deepEqual(await applyLegacyM04Finance(ctx, overpaid, undefined), { kind: "hold", motive: "sobrepagamento" });
    for (const rejected of [closed, overpaid]) {
      const { claimActorId, actionId } = buildM04ClaimInput({ ...rejected, effect: "obligation" });
      assert.equal(await ctx.launches.findByKey(tenantId, claimActorId, actionId), undefined);
    }
  });
  const created = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, facts, undefined));
  assert.ok(created.kind === "applied", JSON.stringify(created));
  const replay = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, {
    ...facts, actorUserId: randomUUID(), sourceSnapshot: "retrato-dois", transformerVersion: "2",
  }, created.titleId));
  assert.deepEqual(replay, { kind: "replayed", titleId: created.titleId });
  await uow.run(tenantId, async (ctx) => {
    const title = await ctx.titles.findById(tenantId, created.titleId);
    assert.equal(title?.amount, 1234.56);
    assert.equal(title?.status, "open");
    const history = await ctx.titleChanges.listByTitle(tenantId, created.titleId, 10);
    assert.equal(history.length, 1);
    assert.equal(history[0]?.actor.userId, facts.actorUserId);
  });

  const corrected = {
    ...facts, projection: { ...projection, cents: 150000n }, correction: { previousCents: projection.cents },
  };
  const adjustment = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, corrected, created.titleId));
  assert.equal(adjustment.kind, "adjusted");
  assert.ok(adjustment.kind === "adjusted");
  assert.equal(adjustment.titleId, created.titleId);
  const obsolete = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, facts, created.titleId));
  assert.deepEqual(obsolete, { kind: "hold", motive: "ajuste_sem_predecessor" });
  const historicalAuthorId = randomUUID();
  const settledFacts = {
    ...corrected, correction: undefined,
    settlement: { cents: 150000n, paidOn: "2020-02-01", historicalAuthorId, paymentMethod: "pix" as const },
  };
  const settlement = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, settledFacts, created.titleId));
  assert.ok(settlement.kind === "settled", JSON.stringify(settlement));
  const repeatedSettlement = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, {
    ...settledFacts, actorUserId: randomUUID(),
  }, created.titleId, settlement.entryId));
  assert.deepEqual(repeatedSettlement, { kind: "replayed", titleId: created.titleId, entryId: settlement.entryId });
  await uow.run(tenantId, async (ctx) => {
    const title = await ctx.titles.findById(tenantId, created.titleId);
    const changes = await ctx.titleChanges.listByTitle(tenantId, created.titleId, 10);
    assert.equal(title?.paidAmount, 1500);
    assert.equal(changes.length, 2);
    assert.deepEqual(changes.find(({ id }) => id === adjustment.changeId)?.changes.amount, { from: 1234.56, to: 1500, deltaCents: "26544" });
  });
});


test("T-35/T-56: conta sem chave ou prova fica no acervo da unidade sem produção de dinheiro", async () => {
  const { assertM04Manifest, prepareM04Archive } = await import("../src/modules/legacy-import/importers/m04.import.js");
  const tableNames = [...new Set(plan.map(({ table }) => table))];
  const sources = Object.fromEntries(tableNames.map((table) => [table, table === "contas" ? [
    { sourceKey: "", row: { ...contaAberta, ct_id: null } },
    { sourceKey: "42", row: contaAberta },
  ] : []]));
  const manifest = Object.fromEntries(tableNames.map((table) => [table, sources[table]!.length]));
  const input = { financialMoney: true, inventory: rows, rows: sources, manifest } as const;
  assert.doesNotThrow(() => assertM04Manifest(input));
  const prepared = prepareM04Archive("tenant", "legacy", {
    sourceSnapshot: "primeiro", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance",
  }, input, () => null);
  const entries = prepared.units.flat();
  assert.deepEqual(entries.map(({ money }) => money).sort((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right))), [
    { kind: "hold", sourceKey: "42", motive: "status_desconhecido" },
    { kind: "hold", motive: "par_incompleto" },
  ].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))));
  assert.deepEqual(entries.map(({ record }) => record.payload.ct_valor), ["1234,56", "1234,56"]);
});


test("T-26/T-27: totais preservam o centavo acima de 2^53 e excluem linha de teste", async () => {
  const { sumLegacyM04ByTable } = await import("../src/modules/legacy-import/importers/m04.js");
  assert.deepEqual(sumLegacyM04ByTable([
    { table: "contas", amount: "90071992547409,93", isTest: false },
    { table: "contas", amount: "0,01", isTest: false },
    { table: "contas", amount: "500,00", isTest: true },
  ]), { contas: "9007199254740994" });
});
