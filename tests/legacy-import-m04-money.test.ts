// B-LEG-M04-08 C/08c — porta de decisão de contas (primeiro recorte). Sem efeito financeiro: a decisão não
// grava título, baixa nem ajuste. Só é candidato a obrigação quem tem estado aberto comprovado pelo mapa do
// extrator, conta competente com vínculo do produtor e valor exato em centavos. O estado nunca é inferido por
// nome ou valor, e a decisão não preenche justificativa nem autor de uma baixa.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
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
  // O nome não decide estado: linha com cara de encerrada e estado aberto comprovado é candidata.
  const caraDeEncerrada = decide(plan, origem, { ...contaAberta, ct_nome: "CANCELADA", ct_canc: "N" }, provaAberto);
  assert.equal(caraDeEncerrada.kind, "candidate");
  if (caraDeEncerrada.kind === "candidate") assert.equal(caraDeEncerrada.cents, 123456n);
  // D-DONO-3012-CARGA-FINANCEIRA-ESPERA: a marca de cancelada ou apagada é a prova, e a conta só fica no histórico.
  assert.equal(decide(plan, origem, { ...contaAberta, ct_canc: "S" }, provaAberto).kind, "history");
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


test("T-21/T-30/T-62: uma obrigação cria um título e o mesmo destino volta em outro retrato", async () => {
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
  const competeWithConfirmedCorrection = {
    ...corrected, sourceSnapshot: "comprovante-concorrente", actorUserId: randomUUID(),
  };
  const competing = await uow.run(tenantId, (ctx) =>
    applyLegacyM04Finance(ctx, competeWithConfirmedCorrection, created.titleId));
  assert.deepEqual(competing, { kind: "hold", motive: "predecessor_superado" },
    "T-62: valor coincidente não confirma um segundo comprovante");
  const confirmedReplay = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, {
    ...corrected, sourceSnapshot: "repeticao-confirmada", actorUserId: randomUUID(),
    correction: { ...corrected.correction, confirmedChangeId: adjustment.changeId },
  }, created.titleId));
  assert.deepEqual(confirmedReplay, { kind: "replayed", titleId: created.titleId },
    "T-62: comprovante original confirmado pode ser repetido");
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

const origemPatio = { table: "conta_corrente", sourceKey: "9" };
const origemGestor = { table: "conta_corrente", sourceKey: "7" };
const vinculoPar = { patioSourceKey: "9", gestorSourceKey: "7" };

function metadePar(sourceKey: string, row: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) {
  return {
    origin: { table: "conta_corrente", sourceKey },
    row: {
      cc_nome_pessoa: sourceKey === "9" ? "PÁTIO SINTÉTICO" : "GESTOR SINTÉTICO",
      cc_emissao: "2020-01-01", cc_vencto: "2020-02-01", cc_valor: "100,00",
      ...row,
    },
    pair: vinculoPar,
    proof: { accountState: { state: "open", isTest: false } },
    ...patch,
  };
}

async function portaPar() {
  const modulo = await import("../src/modules/legacy-import/importers/m04.import.js");
  return {
    decide: modulo.decideM04PairCandidate,
    collapse: modulo.collapseM04PatioManagerPair,
    originKey: modulo.m04OriginKey,
    prepare: modulo.prepareM04Archive,
    assertPartition: modulo.assertM04UnitPartition,
  };
}

test("T-08D-PAR T-24 par comprovado monta um único candidato: duas origens no mesmo efeito, valor não dobrado", async () => {
  const { decide, collapse } = await portaPar();
  const decision = decide(plan, metadePar("9"), metadePar("7"));
  assert.equal(decision.kind, "candidate");
  if (decision.kind !== "candidate") return;
  // Uma cobrança: os centavos de UMA metade, nunca a soma (plano:172 — importar as duas dobraria o valor).
  assert.equal(decision.cents, 10000n);
  assert.equal(decision.amountOriginal, "100,00");
  // Dois vínculos de origem apontando ao mesmo efeito: as duas chaves exatas em ordem canônica.
  assert.deepEqual(decision.origins, [origemGestor, origemPatio]);
  assert.equal(decision.pairKey, collapse(origemPatio, origemGestor));
  assert.deepEqual(JSON.parse(decision.pairKey), ["m04", "conta_corrente", ["7", "9"]]);
  // Papéis comprovados pelo metadado do extrator, não por nome, valor, data ou placa (errata 1).
  assert.deepEqual(decision.roles, { patio: origemPatio, gestor: origemGestor });
  // Sem prova da baixa: zero entradas (T-51).
  assert.ok(!("entry" in decision));
  // Metade canônica = menor chave exata (determinística sob inversão), não a primeira chegada nem o papel.
  assert.equal(decision.values.cc_nome_pessoa, "GESTOR SINTÉTICO");
  assert.equal(decision.values.cc_valor, "100,00");
  // Forma fechada: sem autor, justificativa, retrato, versão, lote ou operador na decisão.
  assert.deepEqual(Object.keys(decision).sort(), ["amountOriginal", "cents", "kind", "origins", "pairKey", "roles", "values"]);
});

test("T-08D-PAR T-25 ordem invertida conserva chave e decisão; retrato não participa da chave", async () => {
  const { decide, collapse } = await portaPar();
  const ab = decide(plan, metadePar("9"), metadePar("7"));
  const ba = decide(plan, metadePar("7"), metadePar("9"));
  assert.deepEqual(ba, ab);
  assert.equal(collapse(origemPatio, origemGestor), collapse(origemGestor, origemPatio));
  // Replay da mesma porta: decisão idêntica (função pura, sem relógio nem contador).
  assert.deepEqual(decide(plan, metadePar("9"), metadePar("7")), ab);
  // A chave é só o sistema, a tabela e as duas chaves exatas em ordem canônica (plano:948).
  assert.deepEqual(JSON.parse(ab.pairKey).flat(), ["m04", "conta_corrente", "7", "9"]);
  // A porta não recebe retrato, versão, lote nem operador: não há campo por onde entrarem.
  assert.equal(decide.length, 4);
});

test("T-08D-PAR T-25 caso extra: (A,B) aplicado e depois (A,C) vai para par_recombinado sem segundo título", async () => {
  const { decide, collapse, originKey } = await portaPar();
  const parAB = collapse(origemPatio, origemGestor);
  const aplicado = new Map([
    [originKey(origemPatio), parAB],
    [originKey(origemGestor), parAB],
  ]);
  // Replay do par já aplicado: o mesmo candidato, sem duplicar.
  assert.deepEqual(decide(plan, metadePar("9"), metadePar("7"), aplicado), decide(plan, metadePar("9"), metadePar("7")));
  // (A,C): metade A já mapeada sob outra chave → espera par_recombinado.
  const origemC = { table: "conta_corrente", sourceKey: "11" };
  const vinculoAC = { patioSourceKey: "9", gestorSourceKey: "11" };
  const metadeA2 = metadePar("9", {}, { pair: vinculoAC });
  const metadeC = metadePar("11", {}, { pair: vinculoAC });
  const recombinado = decide(plan, metadeA2, metadeC, aplicado);
  assert.deepEqual(recombinado, { kind: "hold", motive: "par_recombinado", origins: [origemC, origemPatio] });
  // Sem segundo título e sem reaproveitar o título de (A,B): a decisão não traz chave de efeito nem centavos.
  assert.ok(!("pairKey" in recombinado) && !("cents" in recombinado));
  // (B,C) também é recombinado: B pertence ao par aplicado (A,B).
  const vinculoBC = { patioSourceKey: "7", gestorSourceKey: "11" };
  const recombinadoBC = decide(plan, metadePar("7", {}, { pair: vinculoBC }), metadePar("11", {}, { pair: vinculoBC }), aplicado);
  assert.equal(recombinadoBC.kind, "hold");
  if (recombinadoBC.kind === "hold") assert.equal(recombinadoBC.motive, "par_recombinado");
  // Sem histórico de aplicação, (A,C) é um par válido: a espera vem só da metade já mapeada.
  assert.equal(decide(plan, metadeA2, metadeC).kind, "candidate");
});

test("T-08D-PAR T-51 metade isolada, metadado ausente e vínculo não comprovado ficam em espera", async () => {
  const { decide } = await portaPar();
  // Metade isolada: retida sem claim, zero efeito (plano:834).
  assert.deepEqual(decide(plan, metadePar("9")), { kind: "hold", motive: "par_incompleto", origins: [origemPatio] });
  // Sem o metadado tipado do extrator em qualquer metade: espera par_incompleto (errata 1).
  assert.deepEqual(decide(plan, metadePar("9"), metadePar("7", {}, { pair: undefined })),
    { kind: "hold", motive: "par_incompleto", origins: [origemGestor, origemPatio] });
  assert.deepEqual(decide(plan, metadePar("9", {}, { pair: undefined }), metadePar("7")),
    { kind: "hold", motive: "par_incompleto", origins: [origemGestor, origemPatio] });
  // Vínculos diferentes entre as metades (papéis trocados): o par não está comprovado.
  assert.equal(decide(plan, metadePar("9"), metadePar("7", {}, { pair: { patioSourceKey: "7", gestorSourceKey: "9" } })).motive, "par_incompleto");
  // Vínculo que não contém a própria chave exata da metade.
  assert.equal(decide(plan, metadePar("9", {}, { pair: { patioSourceKey: "9", gestorSourceKey: "11" } }), metadePar("7")).motive, "par_incompleto");
  // Papéis iguais, chave em branco ou metades com a mesma origem: identidade não comprovada.
  assert.equal(decide(plan, metadePar("9", {}, { pair: { patioSourceKey: "9", gestorSourceKey: "9" } }), metadePar("7")).motive, "par_incompleto");
  const vinculoBranco = { patioSourceKey: "  ", gestorSourceKey: "7" };
  const branca = decide(plan, metadePar("  ", {}, { pair: vinculoBranco }), metadePar("7", {}, { pair: vinculoBranco }));
  assert.deepEqual(branca, { kind: "hold", motive: "par_incompleto", origins: [{ table: "conta_corrente", sourceKey: "  " }, origemGestor], unprovenKey: true });
  assert.equal(decide(plan, metadePar("9"), metadePar("9", {}, { pair: { patioSourceKey: "9", gestorSourceKey: "9" } })).motive, "par_incompleto");
  // A porta é do par de conta_corrente: outra origem é erro técnico, não espera (mesma disciplina de C).
  assert.throws(() => decide(plan, { ...metadePar("9"), origin: { table: "contas", sourceKey: "9" } }, metadePar("7")),
    /legacy_m04_pair_table_invalid:contas/);
  assert.throws(() => decide(plan, metadePar("9"), { ...metadePar("7"), origin: { table: "patio_split", sourceKey: "7" } }),
    /legacy_m04_pair_table_invalid:patio_split/);
});

test("T-08D-PAR T-51/T-23 baixa comprovada produz exatamente uma entrada; prova divergente ou incompleta fica em espera", async () => {
  const { decide } = await portaPar();
  const baixa = { cc_pago: "S", cc_pagto: "2020-02-05", cc_tipo_docto: "PIX" };
  const comBaixa = decide(plan, metadePar("9", baixa), metadePar("7", baixa));
  assert.equal(comBaixa.kind, "candidate");
  if (comBaixa.kind !== "candidate") return;
  // UMA entrada por cobrança: direction 'in', occurred_at de cc_pagto, amount = cc_valor do par (mapa-dinheiro).
  assert.deepEqual(comBaixa.entry, { direction: "in", occurredAt: "2020-02-05", cents: 10000n, paymentMethodOriginal: "PIX" });
  // Sem confirmação nas duas metades: zero entradas (T-51), a cobrança segue aberta.
  const aberto = decide(plan, metadePar("9"), metadePar("7"));
  assert.equal(aberto.kind, "candidate");
  if (aberto.kind === "candidate") assert.ok(!("entry" in aberto));
  // Confirmação divergente entre as metades: quantia não explicada, espera.
  assert.equal(decide(plan, metadePar("9", baixa), metadePar("7")).motive, "valor_invalido");
  assert.equal(decide(plan, metadePar("9", baixa), metadePar("7", { ...baixa, cc_pagto: "2020-02-06" })).motive, "valor_invalido");
  assert.equal(decide(plan, metadePar("9", baixa), metadePar("7", { ...baixa, cc_tipo_docto: "33" })).kind, "candidate");
  // Pago sem data, data sem pagamento confirmado: não inventa entrada — espera.
  assert.equal(decide(plan, metadePar("9", { cc_pago: "S" }), metadePar("7", { cc_pago: "S" })).motive, "valor_invalido");
  assert.equal(decide(plan, metadePar("9", { cc_pagto: "2020-02-05" }), metadePar("7", { cc_pagto: "2020-02-05" })).motive, "valor_invalido");
  assert.equal(decide(plan, metadePar("9", { cc_pago: "S", cc_pagto: "2020-02-05" }), metadePar("7", { cc_pagto: "2020-02-05" })).motive, "valor_invalido");
});

test("T-08D-PAR T-56/57 metades com valores diferentes ficam em espera, nunca soma nem escolha de um lado", async () => {
  const { decide } = await portaPar();
  const divergente = decide(plan, metadePar("9"), metadePar("7", { cc_valor: "99,99" }));
  assert.deepEqual(divergente, { kind: "hold", motive: "valor_invalido", origins: [origemGestor, origemPatio] });
  // A espera não carrega centavos: nenhuma soma (19999) nem escolha de lado (10000/9999) aparece.
  assert.deepEqual(Object.keys(divergente).sort(), ["kind", "motive", "origins"]);
  // Valor inválido em qualquer metade, fora da faixa exata de C, ou ausente: espera valor_invalido.
  for (const cc_valor of ["1,234", "0,00", "-0,01", "10000000000,00", "9007199254740993,21"]) {
    assert.equal(decide(plan, metadePar("9", { cc_valor }), metadePar("7", { cc_valor })).motive, "valor_invalido", cc_valor);
  }
  const { cc_valor: _descartado, ...semValor } = metadePar("7").row;
  assert.equal(decide(plan, metadePar("9"), metadePar("7", { cc_valor: undefined })).motive, "valor_invalido");
  assert.equal(decide(plan, metadePar("9"), { ...metadePar("7"), row: semValor }).motive, "valor_invalido");
  // Centavos exatos preservados nos limites (bigint, nunca number), como em C.
  for (const [cc_valor, cents] of [["0,01", 1n], ["9999999999,99", 999999999999n]] as const) {
    const decision = decide(plan, metadePar("9", { cc_valor }), metadePar("7", { cc_valor }));
    assert.equal(decision.kind, "candidate", cc_valor);
    if (decision.kind === "candidate") assert.equal(decision.cents, cents);
  }
});

test("T-08D-PAR T-62/63 estado do par: terminal vira histórico, divergência de efeito e sujeira ficam em espera", async () => {
  const { decide } = await portaPar();
  const comEstado = (sourceKey: string, state: string, isTest = false) =>
    metadePar(sourceKey, {}, { proof: { accountState: { state, isTest } } });
  // Cobrança encerrada nas duas metades vira histórico (par também), conservando a chave canônica.
  for (const state of ["closed", "cancelled", "deleted"]) {
    const decision = decide(plan, comEstado("9", state), comEstado("7", state));
    assert.equal(decision.kind, "history", state);
    if (decision.kind === "history") {
      assert.deepEqual(Object.keys(decision).sort(), ["kind", "origins", "pairKey"]);
      assert.deepEqual(decision.origins, [origemGestor, origemPatio]);
    }
  }
  // O tipo de efeito tem de ser o mesmo nas duas metades (plano:948): aberto+encerrado → espera.
  assert.equal(decide(plan, comEstado("9", "open"), comEstado("7", "closed")).motive, "par_incompleto");
  // Linha de teste em qualquer metade nunca é candidata.
  assert.equal(decide(plan, comEstado("9", "open", true), comEstado("7", "open", true)).motive, "linha_de_teste");
  assert.equal(decide(plan, comEstado("9", "open"), comEstado("7", "open", true)).motive, "linha_de_teste");
  // Prova ausente ou estado não canônico: espera, sem inferir por nome ou valor (mesma disciplina de C).
  assert.equal(decide(plan, metadePar("9", {}, { proof: null }), metadePar("7")).motive, "status_desconhecido");
  assert.equal(decide(plan, metadePar("9"), metadePar("7", {}, { proof: { accountProducer: { table: "bancos", sourceKey: "1" } } })).motive, "status_desconhecido");
  assert.equal(decide(plan, comEstado("9", "ABERTA"), comEstado("7", "ABERTA")).motive, "status_desconhecido");
  // Marca de cancelamento no texto não decide estado: estado aberto comprovado segue candidato.
  assert.equal(decide(plan, metadePar("9", { cc_canc: "S", cc_nome_pessoa: "CANCELADA" }), metadePar("7", { cc_canc: "S" })).kind, "candidate");
  // Histórico reapresentado como aberto sem o rito §12: espera em qualquer metade; encerrado que segue encerrado é replay.
  const historico = { recordClass: "historical" } as const;
  assert.equal(decide(plan, metadePar("9", {}, { priorArchive: historico }), metadePar("7")).motive, "encerrado_reaparece_aberto");
  assert.equal(decide(plan, metadePar("9"), metadePar("7", {}, { priorArchive: historico })).motive, "encerrado_reaparece_aberto");
  assert.equal(decide(plan, comEstado("9", "closed"), comEstado("7", "closed", false)).kind, "history");
  // Projeção da seleção de 22 colunas: coluna desconhecida, estrutural preenchida e chave alheia ao recorte.
  assert.equal(decide(plan, metadePar("9", { coluna_nova: "x" }), metadePar("7")).motive, "campo_desconhecido");
  assert.equal(decide(plan, metadePar("9", { cc_cart_bandeira: "VISA" }), metadePar("7")).motive, "campo_estrutural_preenchido");
  // cc_id não está nas 191 colunas: identidade é sempre sourceKey (errata 2); cc_id no payload é coluna desconhecida.
  assert.equal(decide(plan, metadePar("9", { cc_id: "9" }), metadePar("7")).motive, "campo_desconhecido");
});

test("T-08D-PAR motivos fechados da porta do par compõem com os códigos da espera", async () => {
  const motives = [
    "par_incompleto", "par_recombinado", "encerrado_reaparece_aberto", "linha_de_teste",
    "status_desconhecido", "campo_desconhecido", "campo_estrutural_preenchido", "valor_invalido",
  ] as const;
  for (const motive of motives) {
    const drafts = m04HoldDraft("conta_corrente", "ref-opaca", [motive]);
    assert.equal(drafts.length, 1, motive);
    assert.equal(drafts[0]!.reason, `m04_${motive}`);
  }
  assert.deepEqual(m04HoldDraft("conta_corrente", "ref-opaca", ["par_recombinado"]), [
    { sourceTable: "conta_corrente", sourceKeyRef: "ref-opaca", issueCode: "ORPHAN_PARENT", severity: "blocking", reason: "m04_par_recombinado" },
  ]);
  assert.deepEqual(m04HoldDraft("conta_corrente", "ref-opaca", ["valor_invalido"]), [
    { sourceTable: "conta_corrente", sourceKeyRef: "ref-opaca", issueCode: "MONEY_UNEXPLAINED", severity: "blocking", reason: "m04_valor_invalido" },
  ]);
});

// --- Agrupamento do par em uma unidade (prepareM04Archive, memória) ---------

const fontesPlano = [...new Set(plan.map((column) => column.table))].sort();
const linhaCorrente = (extra: Record<string, unknown> = {}) => ({
  cc_nome_pessoa: "PAGADOR SINTÉTICO", cc_emissao: "2020-01-01", cc_vencto: "2020-02-01", cc_valor: "100,00", ...extra,
});

function pacotePar(contaCorrente: readonly { sourceKey: string; row: Record<string, unknown>; pair?: { patioSourceKey: string; gestorSourceKey: string } }[]) {
  const tabelas = Object.fromEntries(fontesPlano.map((table) => [table, []])) as Record<string, typeof contaCorrente>;
  tabelas.conta_corrente = contaCorrente;
  return {
    inventory: rows,
    rows: tabelas,
    manifest: Object.fromEntries(fontesPlano.map((table) => [table, tabelas[table]!.length])),
  };
}

const lotePar = { sourceSnapshot: "retrato-1", extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture", scope: "finance" } as const;
const provePar = () => ({});

test("cobrança on-line antiga paga pertence exclusivamente ao histórico", async () => {
  const { prepare } = await portaPar();
  const patio = { sourceKey: "9", row: linhaCorrente({ cc_status_cod: "3", cc_valor: "70,00" }), pair: vinculoPar };
  const gestor = { sourceKey: "7", row: linhaCorrente({ cc_status_cod: 3, cc_valor: "30,00" }), pair: vinculoPar };
  const pacote = { ...pacotePar([patio, gestor]), financialMoney: true as const };
  const build = (source: typeof pacote) =>
    prepare("00000000-0000-4000-8000-000000000000", "synthetic-m04-par", lotePar, source, () => ({}));
  const prepared = build(pacote);
  const [pair] = prepared.units;
  assert.equal(pair?.length, 2);
  assert.deepEqual(pair.map(({ money }) => money?.kind), ["history", undefined]);
  assert.deepEqual(pair.flatMap(({ issues }) => issues), []);
  const { reconcileM04MoneyAllocation, readM04PrivatePayload } = await import("../src/modules/legacy-import/importers/m04.import.js");
  const allocation = reconcileM04MoneyAllocation({
    ...pacote, ...lotePar, sourceSystem: "synthetic-m04-par", prepared,
    importBatchId: "00000000-0000-4000-8000-000000000011",
  }, pair.map(({ origin, record }) => ({
    ...origin, payload: readM04PrivatePayload(rows, record.sourceTable, record.payloadSchemaVersion, record.payload),
    retentionReasons: [],
  })), { source: [], target: [] });
  assert.deepEqual(allocation, { unexplained: 0, totals: [{
    group: '["conta_corrente","cc_valor"]', sourceCents: "10000", importedCents: "0",
    historicalCents: "10000", heldCents: "0", differenceCents: "0",
  }] });
  const onePaid = { ...pacote, rows: { ...pacote.rows, conta_corrente: [patio, {
    ...gestor, row: { ...gestor.row, cc_status_cod: "1" },
  }] } };
  const [incomplete] = build(onePaid).units;
  assert.deepEqual(incomplete?.map(({ money }) => money), [undefined, undefined]);
  assert.equal(incomplete?.every(({ issues }) => issues.some(({ severity }) => severity === "blocking")), true);
});

test("T-51 acervo e candidato retêm ambas as metades com papéis trocados", async () => {
  const { prepare, decide } = await portaPar();
  const invertido = { patioSourceKey: "7", gestorSourceKey: "9" };
  const pacote = pacotePar([
    { sourceKey: "9", row: linhaCorrente(), pair: vinculoPar },
    { sourceKey: "7", row: linhaCorrente(), pair: invertido },
  ]);
  const decision = decide(plan, metadePar("9"), metadePar("7", {}, { pair: invertido }));
  assert.equal(decision.kind, "hold");
  if (decision.kind !== "hold") return;
  assert.equal(decision.motive, "par_incompleto");
  const { units } = prepare("00000000-0000-4000-8000-000000000000", "synthetic-m04-par", lotePar, pacote, provePar);
  assert.deepEqual(units.map(unit => unit.map(entry => [entry.origin.sourceKey, entry.issues.map(issue => issue.reason)])),
    [[["7", ["m04_par_incompleto"]]], [["9", ["m04_par_incompleto"]]]]);
});

test("T-08D-PAR unidade: prepareM04Archive agrupa o par comprovado em uma unidade e retém metade isolada sem claim", async () => {
  const { prepare, originKey } = await portaPar();
  const pacote = pacotePar([
    { sourceKey: "9", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
    { sourceKey: "7", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
    { sourceKey: "11", row: linhaCorrente(), pair: { patioSourceKey: "11", gestorSourceKey: "13" } }, // parceira ausente
    { sourceKey: "15", row: linhaCorrente() }, // sem metadado de par: espera par_incompleto
  ]);
  const preparado = prepare("00000000-0000-4000-8000-000000000000", "synthetic-m04-par", lotePar, pacote, provePar);
  // Três unidades: [11] retida, [15] retida, [7,9] o par em UMA unidade na ordem canônica.
  assert.deepEqual(preparado.units.map((unit) => unit.map(({ origin }) => origin.sourceKey)), [["11"], ["15"], ["7", "9"]]);
  const [isolada, simples, par] = preparado.units;
  // Metade isolada: preservada no acervo e retida com espera blocking par_incompleto (plano:834), sem claim.
  assert.deepEqual(isolada![0]!.issues, [
    { sourceTable: "conta_corrente", sourceKeyRef: legacyIssueKeyRef("synthetic-m04-par", "conta_corrente", "11"),
      issueCode: "ORPHAN_PARENT", severity: "blocking", reason: "m04_par_incompleto" },
  ]);
  assert.deepEqual(simples![0]!.issues, [
    { sourceTable: "conta_corrente", sourceKeyRef: legacyIssueKeyRef("synthetic-m04-par", "conta_corrente", "15"),
      issueCode: "ORPHAN_PARENT", severity: "blocking", reason: "m04_par_incompleto" },
  ]);
  assert.deepEqual(par![0]!.issues, []);
  assert.deepEqual(par![1]!.issues, []);
  // Vínculo não recíproco: A diz (9,7); B diz (7,11); C diz (7,11) → A retida, B+C agrupadas.
  const ambiguo = pacotePar([
    { sourceKey: "9", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
    { sourceKey: "7", row: linhaCorrente(), pair: { patioSourceKey: "7", gestorSourceKey: "11" } },
    { sourceKey: "11", row: linhaCorrente(), pair: { patioSourceKey: "7", gestorSourceKey: "11" } },
  ]);
  const preparadoAmbiguo = prepare("00000000-0000-4000-8000-000000000000", "synthetic-m04-par", lotePar, ambiguo, provePar);
  assert.deepEqual(preparadoAmbiguo.units.map((unit) => unit.map(({ origin }) => origin.sourceKey)), [["11", "7"], ["9"]]);
  const recombinada = preparadoAmbiguo.units[1]![0]!;
  assert.deepEqual(recombinada.issues.map(({ issueCode, reason, severity }) => [issueCode, reason, severity]),
    [["ORPHAN_PARENT", "m04_par_incompleto", "blocking"]]);
  assert.equal(preparadoAmbiguo.units[0]![0]!.issues.length, 0);
  assert.ok(originKey({ table: "conta_corrente", sourceKey: "9" }).includes("conta_corrente"));
});

test("T-08D-PAR unidade: chegada invertida e retrato diferente conservam unidades e identidade (replay)", async () => {
  const { prepare } = await portaPar();
  const patio = { sourceKey: "9", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } };
  const gestor = { sourceKey: "7", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } };
  const direto = prepare("00000000-0000-4000-8000-000000000000", "synthetic-m04-par", lotePar, pacotePar([patio, gestor]), provePar);
  const invertido = prepare("00000000-0000-4000-8000-000000000000", "synthetic-m04-par",
    { ...lotePar, sourceSnapshot: "retrato-2" }, pacotePar([gestor, patio]), provePar);
  // Par invertido conserva a unidade canônica; retrato não participa da identidade nem das revisões.
  assert.deepEqual(invertido.units, direto.units);
  assert.equal(invertido.initial.identity, direto.initial.identity);
  assert.equal(direto.units.length, 1);
  assert.deepEqual(direto.units[0]!.map(({ origin }) => origin.sourceKey), ["7", "9"]);
});

// --- G2 (conserto 20:26) · partição das origens: unidades montadas num só lugar, a partir de TODOS os
// vínculos (proof.pair do canal A e metadado pair do canal D). Cada sourceKey pertence a exatamente uma
// unidade e a soma das lidas é o total do manifesto; origem disputada por dois grupos vai inteira, com os
// grupos envolvidos, para espera com motivo próprio (par_disputado), uma vez só, sem escolher lado. -------

const tenantPar = "00000000-0000-4000-8000-000000000000";

/** Sonda do conferente (voto j1nmquatroparorigem-2712): fin/1↔cc/9 pelo canal A, cc/7↔cc/9 pelo canal D. */
const provaSonda = ({ origin }: { origin: { table: string; sourceKey: string } }) =>
  origin.table === "financeiras" ? { pair: { table: "conta_corrente", sourceKey: "9" } }
    : origin.table === "conta_corrente" && origin.sourceKey === "9" ? { pair: { table: "financeiras", sourceKey: "1" } }
    : {};

function pacoteDisputa(correntes: readonly { sourceKey: string; row: Record<string, unknown>; pair?: { patioSourceKey: string; gestorSourceKey: string } }[], financeiras: readonly string[]) {
  const pacote = pacotePar(correntes);
  pacote.rows.financeiras = financeiras.map((sourceKey) => ({ sourceKey, row: {} }));
  pacote.manifest.financeiras = financeiras.length;
  return pacote;
}

test("T-08D-PAR G2 sonda do conferente: origem com vínculo dos dois canais não forma unidades sobrepostas", async () => {
  const { prepare, originKey } = await portaPar();
  const pacote = pacoteDisputa([
    { sourceKey: "7", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
    { sourceKey: "9", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
  ], ["1"]);
  const { units } = prepare(tenantPar, "synthetic-m04-par", lotePar, pacote, provaSonda);
  // Partição: 3 origens no manifesto → lidas 3; cada sourceKey em exatamente UMA unidade.
  const lidas = units.flat();
  assert.equal(lidas.length, 3);
  assert.equal(new Set(lidas.map(({ origin }) => originKey(origin))).size, 3);
  // Disputa: as três origens inteiras em espera, uma unidade cada, sem escolher canal.
  assert.deepEqual(units.map((unit) => unit.map(({ origin }) => [origin.table, origin.sourceKey])),
    [[["conta_corrente", "7"]], [["conta_corrente", "9"]], [["financeiras", "1"]]]);
  for (const unit of units) {
    const entry = unit[0]!;
    const disputadas = entry.issues.filter(({ reason }) => reason === "m04_par_disputado");
    assert.equal(disputadas.length, 1, `espera única em ${entry.origin.table}/${entry.origin.sourceKey}`);
    assert.deepEqual(disputadas[0], {
      sourceTable: entry.origin.table,
      sourceKeyRef: legacyIssueKeyRef("synthetic-m04-par", entry.origin.table, entry.origin.sourceKey),
      issueCode: "ORPHAN_PARENT", severity: "blocking", reason: "m04_par_disputado",
    });
  }
});

test("T-08D-PAR G2 cadeia de três vínculos retém todas as origens do componente, sem escolher lado", async () => {
  const { prepare } = await portaPar();
  const pacote = pacoteDisputa([
    { sourceKey: "7", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
    { sourceKey: "9", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
  ], ["1", "2"]);
  // Três vínculos: D cc/7↔cc/9; A cc/9↔fin/1; A cc/7↔fin/2 — uma cadeia, um componente só.
  const { units } = prepare(tenantPar, "synthetic-m04-par", lotePar, pacote, ({ origin }) =>
    origin.table === "financeiras"
      ? { pair: { table: "conta_corrente", sourceKey: origin.sourceKey === "1" ? "9" : "7" } }
      : origin.table === "conta_corrente"
        ? { pair: { table: "financeiras", sourceKey: origin.sourceKey === "9" ? "1" : "2" } }
        : {});
  assert.equal(units.flat().length, 4);
  assert.deepEqual(units.map((unit) => unit.map(({ origin }) => [origin.table, origin.sourceKey])),
    [[["conta_corrente", "7"]], [["conta_corrente", "9"]], [["financeiras", "1"]], [["financeiras", "2"]]]);
  for (const unit of units) {
    assert.equal(unit[0]!.issues.filter(({ reason }) => reason === "m04_par_disputado").length, 1);
  }
});

test("T-08D-PAR G2 ordem invertida: a mesma disputa produz as mesmas unidades, partição e identidade", async () => {
  const { prepare } = await portaPar();
  const correntes = [
    { sourceKey: "7", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
    { sourceKey: "9", row: linhaCorrente(), pair: { patioSourceKey: "9", gestorSourceKey: "7" } },
  ];
  const direto = prepare(tenantPar, "synthetic-m04-par", lotePar, pacoteDisputa(correntes, ["1"]), provaSonda);
  const invertido = prepare(tenantPar, "synthetic-m04-par", { ...lotePar, sourceSnapshot: "retrato-2" },
    pacoteDisputa([...correntes].reverse(), ["1"]), provaSonda);
  assert.deepEqual(invertido.units, direto.units);
  assert.equal(invertido.initial.identity, direto.initial.identity);
  assert.equal(direto.units.flat().length, 3);
  assert.deepEqual(direto.units.map((unit) => unit.map(({ origin }) => [origin.table, origin.sourceKey])),
    [[["conta_corrente", "7"]], [["conta_corrente", "9"]], [["financeiras", "1"]]]);
});

test("T-08D-PAR G2 verificação fail-closed: origem repetida ou faltando recusa o lote antes de escrever", async () => {
  const { prepare, assertPartition } = await portaPar();
  const { units } = prepare(tenantPar, "synthetic-m04-par", lotePar, pacotePar([
    { sourceKey: "9", row: linhaCorrente(), pair: vinculoPar },
    { sourceKey: "7", row: linhaCorrente(), pair: vinculoPar },
  ]), provePar);
  assert.doesNotThrow(() => assertPartition(units, 2));
  // Origem repetida em duas unidades: recusa o lote.
  assert.throws(() => assertPartition([...units, units[0]!], 4), /legacy_m04_unit_partition_invalid/);
  // Origem faltando (lidas ≠ total do manifesto): recusa o lote.
  assert.throws(() => assertPartition(units, 3), /legacy_m04_unit_partition_invalid/);
  assert.throws(() => assertPartition([], 2), /legacy_m04_unit_partition_invalid/);
});

test("T-08D-PAR unidade: uma obrigação pronta perde a projeção quando a origem pertence a um grupo disputado", async () => {
  const { prepare } = await portaPar();
  const pacote = pacotePar([
    { sourceKey: "7", row: linhaCorrente(), pair: vinculoPar },
    { sourceKey: "9", row: linhaCorrente(), pair: vinculoPar },
  ]);
  pacote.rows.contas = [{ sourceKey: "42", row: contaAberta }];
  pacote.manifest.contas = 1;
  const prepared = prepare(tenantPar, "synthetic-m04-par", lotePar, { ...pacote, financialMoney: true }, ({ origin }) => {
    if (origin.table === "contas") return { ...provaAberto, pair: origemPatio };
    if (origin.sourceKey === "9") return { pair: origem };
    return {};
  });
  assert.equal(prepared.units.length, 3);
  assert.equal(prepared.units.flat().length, 3);
  for (const [entry] of prepared.units) {
    assert.ok(entry);
    assert.equal(entry.issues.some(({ reason }) => reason === "m04_par_disputado"), true);
    assert.equal(entry.money, undefined);
  }
});

test("T-08D-PAR unidade: vínculo do par sem prova nominal financeira retém ambas as metades no modo monetário", async () => {
  const { prepare } = await portaPar();
  const pacote = pacotePar([
    { sourceKey: "7", row: linhaCorrente(), pair: vinculoPar },
    { sourceKey: "9", row: linhaCorrente(), pair: vinculoPar },
  ]);
  const prepared = prepare(tenantPar, "synthetic-m04-par", lotePar, { ...pacote, financialMoney: true }, provePar);
  assert.equal(prepared.units.length, 1);
  assert.equal(prepared.units[0]?.length, 2);
  for (const entry of prepared.units[0]!) {
    assert.ok(entry.issues.some(({ reason }) => reason === "m04_par_incompleto"));
    assert.equal(entry.money, undefined);
  }
});
test("T-08D-PAR planner monetário arquiva o par fechado comprovado sem espera bloqueante", async () => {
  const { prepare } = await portaPar();
  const pacote = {
    ...pacotePar(["7", "9"].map((sourceKey) => ({ sourceKey, row: linhaCorrente(), pair: vinculoPar }))),
    financialMoney: true,
  };
  const { units } = prepare(tenantPar, "synthetic-m04-par", lotePar, pacote,
    () => ({ accountState: { state: "closed", isTest: false } }));
  assert.deepEqual(units.map((unit) => unit.map(({ origin, record, money, issues }) =>
    [origin.sourceKey, record.recordClass, money?.kind, issues.filter(({ severity }) => severity === "blocking").map(({ reason }) => reason)])),
  [[["7", "historical", "history", []], ["9", "historical", undefined, []]]]);

  const mixed = prepare(tenantPar, "synthetic-m04-par", lotePar, pacote, ({ origin }) =>
    ({ accountState: { state: origin.sourceKey === "7" ? "closed" : "open", isTest: false } }));
  assert.deepEqual(mixed.units[0]!.map(({ issues }) => issues.map(({ reason }) => reason)),
    [["m04_par_incompleto"], ["m04_par_incompleto"]]);
});

test("T-53/T-54: decisão de 30/12 mantém atendimento e custo somente no histórico", async () => {
  const { prepare } = await portaPar();
  const base = pacotePar([]);
  const cases = [
    ["atendimento_seguradora", { at_valor_cliente: "12.34" }],
    ["veiculos_custo", { vc_id: "007", vc_id_veic: "81", vc_valor: "52.10", vc_apagado: "N" }],
    ["veiculos_custo", { vc_id: "007", vc_id_veic: null, vc_valor: "52.10", vc_apagado: "N" }],
  ] as const;
  for (const [table, row] of cases) {
    const input = {
      ...base,
      rows: { ...base.rows, [table]: [{ sourceKey: "007", row }] },
      manifest: { ...base.manifest, [table]: 1 },
    };
    const archive = prepare(tenantPar, "synthetic-m04-origins", lotePar, input, provePar);
    const finance = prepare(tenantPar, "synthetic-m04-origins", lotePar, {
      ...input, financialMoney: true,
    }, provePar);
    const entry = finance.units[0]?.[0];
    assert.deepEqual(entry?.record, archive.units[0]?.[0]?.record, table);
    assert.deepEqual(entry?.money, { kind: "history" }, table);
    assert.deepEqual(entry?.issues, [], table);
    const { reconcileM04MoneyAllocation, readM04PrivatePayload } = await import("../src/modules/legacy-import/importers/m04.import.js");
    const allocation = reconcileM04MoneyAllocation({
      ...input, ...lotePar, sourceSystem: "synthetic-m04-origins", prepared: finance,
      importBatchId: "00000000-0000-4000-8000-000000000001",
    }, finance.units.flat().map(({ origin, record, issues }) => ({
      ...origin, payload: readM04PrivatePayload(rows, record.sourceTable, record.payloadSchemaVersion, record.payload),
      retentionReasons: issues.map(({ reason }) => reason),
    })), { source: [], target: [] });
    assert.equal(allocation.unexplained, 0, table);
    assert.equal(allocation.totals.length, 1, table);
    assert.deepEqual(allocation.totals.map(({ importedCents, historicalCents, heldCents, differenceCents }) =>
      [importedCents, historicalCents, heldCents, differenceCents]),
    [["0", table === "atendimento_seguradora" ? "1234" : "5210", "0", "0"]], table);
    assert.equal(archive.units[0]?.[0]?.money, undefined, table);
  }
});
test("T-24/T-23 D: par com conta e contraparte comprovadas prepara um único efeito C", async (t) => {
  const { prepare } = await portaPar();
  const pacote = {
    ...pacotePar(["9", "7"].map((sourceKey) => ({
      sourceKey, row: linhaCorrente(), pair: vinculoPar,
    }))),
    financialMoney: true,
  };
  const proof = {
    accountState: { state: "open", isTest: false },
    accountProducer: { table: "bancos", sourceKey: "banco-01" },
    pairParty: { table: "pessoas", sourceKey: "pagador-01" },
  };
  const read = () => proof;
  const { units } = prepare(tenantPar, "synthetic-m04-par", lotePar, pacote, read);
  assert.equal(units.length, 1);
  assert.equal(units[0]?.length, 2);
  assert.equal(units[0]?.flatMap(({ issues }) => issues).length, 0);
  const ready = units[0]?.flatMap(({ money }) => money?.kind === "ready" ? [money] : []);
  assert.deepEqual(ready, [{
    kind: "ready",
    confirmedPair: [{ table: "conta_corrente", sourceKey: "7" }, { table: "conta_corrente", sourceKey: "9" }],
    projection: {
      direction: "receivable", cents: 10000n, accountSourceKey: "banco-01", partySourceKey: "pagador-01",
      issueDate: "2020-01-01", dueDate: "2020-02-01",
    },
  }]);

  const conflicting = prepare(tenantPar, "synthetic-m04-par", lotePar, pacote, ({ origin }) => ({
    ...proof, accountProducer: { table: "bancos", sourceKey: origin.sourceKey },
  }));
  assert.equal(conflicting.units[0]?.filter(({ money }) => money?.kind === "ready").length, 0);
  assert.equal(conflicting.units[0]?.every(({ issues }) => issues.some(({ reason }) => reason === "m04_par_incompleto")), true);

  const paid = {
    ...pacotePar(["9", "7"].map((sourceKey) => ({
      sourceKey, row: linhaCorrente({ cc_pago: "S", cc_pagto: "2020-01-03" }), pair: vinculoPar,
    }))),
    financialMoney: true as const,
  };
  const noAuthor = prepare(tenantPar, "synthetic-m04-par", lotePar, paid, read);
  assert.equal(noAuthor.units[0]?.some(({ money }) => money?.kind === "ready"), false);
  const paidProof = {
    ...proof,
    settlementProof: { author: { table: "usuarios", sourceKey: "autor-01" }, paymentMethod: "pix" as const },
  };
  const settled = prepare(tenantPar, "synthetic-m04-par", lotePar, paid, () => paidProof);
  const settlement = settled.units[0]?.flatMap(({ money }) => money?.kind === "ready" ? [money.settlement] : []);
  assert.deepEqual(settlement, [{ ...paidProof.settlementProof, cents: 10000n, paidOn: "2020-01-03" }]);

  const { reconcileM04MoneyAllocation, readM04PrivatePayload } = await import("../src/modules/legacy-import/importers/m04.import.js");
  const { legacyM04OriginActionId, legacyM04PairOrigin, legacyM04RowOrigin } = await import("../src/modules/legacy-import/importers/m04.js");
  const sourceSystem = "synthetic-m04-par";
  const origin = legacyM04PairOrigin(legacyM04RowOrigin("conta_corrente", "7", sourceSystem),
    legacyM04RowOrigin("conta_corrente", "9", sourceSystem));
  const obligation = { origin, effect: "obligation", account: "banco-01", month: "2020-01",
    status: "paid", currency: "BRL", cents: "10000" } as const;
  const payment = { ...obligation, effect: "settlement" } as const;
  const allocation = (settledCents: string) => reconcileM04MoneyAllocation({
    ...paid, ...lotePar, sourceSystem, prepared: settled, importBatchId: "00000000-0000-4000-8000-000000000011",
  }, settled.units.flat().map(({ origin: entry, record }) => ({
    ...entry, payload: readM04PrivatePayload(rows, record.sourceTable, record.payloadSchemaVersion, record.payload),
    retentionReasons: [],
  })), { source: [obligation, payment], target: [obligation, { ...payment, cents: settledCents }] });
  const exact = allocation("10000");
  assert.deepEqual(exact.totals.map(({ sourceCents, importedCents, differenceCents }) => [
    sourceCents, importedCents, differenceCents,
  ]), [["10000", "10000", "0"], ["10000", "10000", "0"]]);
  assert.equal(exact.unexplained, 0);
  const mismatched = allocation("9999");
  assert.equal(mismatched.unexplained, 1);
  assert.equal(mismatched.totals.find(({ group }) => JSON.parse(group).at(-1) === "settlement")?.differenceCents, "-1");
  assert.equal(mismatched.totals.find(({ group }) => JSON.parse(group).at(-1) === "BRL")?.differenceCents, "0");

  await t.test("G1: baixa repetida ou inesperada entra inteira na conciliação do par", async (ledgerTest) => {
    const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
    const { Prisma } = await import("@prisma/client");
    const { reconcileM04Money } = await import("../src/modules/legacy-import/reconciliation.engine.js");
    const date = new Date("2020-01-03T00:00:00Z");
    const title = {
      id: "titulo", amount: new Prisma.Decimal("100.00"), account_id: "banco-01",
      currency: "BRL", status: "paid", competencia: "2020-01", direction: "receivable",
      issue_date: date, due_date: date,
    };
    const recordedPayment = {
      id: "baixa-original", amount: new Prisma.Decimal("100.00"), account_id: "banco-01", currency: "BRL",
      competencia: "2020-01", direction: "in", occurred_at: date, reversal_of: null,
      client_action_id: legacyM04OriginActionId(origin, "settlement"),
    };
    const readLedger = async (
      projection: typeof paid, prepared: typeof settled, open: boolean, count: number, extraTitle = false,
      reversal?: { tenantId: string; deletedAt: Date | null },
    ) => {
      const payments = Array.from({ length: count }, (_, index) =>
        index === 0 && (!open || reversal) ? recordedPayment : {
          ...recordedPayment, id: "baixa-" + index, client_action_id: "inesperada-" + index,
        });
      type LedgerSelection = { select: { titles: { select: { financial_entries: { take?: number } } } } };
      type ReversalFilter = { tenant_id?: string; deleted_at?: null; reversal_of: { in: string[] } };
      const tx = {
        legacyRecordMap: { findMany: async () => [{ target_id: "banco-01" }] },
        financialAccount: { findFirst: async () => ({ id: "banco-01", currency: "BRL" }) },
        financialEntry: { findMany: async ({ where }: { where: ReversalFilter }) => {
          if (!reversal) return [];
          const counter = {
            tenant_id: reversal.tenantId, title_id: null, deleted_at: reversal.deletedAt,
            reversal_of: recordedPayment.id,
          };
          return (where.tenant_id === undefined || counter.tenant_id === where.tenant_id)
            && (where.deleted_at === undefined || counter.deleted_at === where.deleted_at)
            && where.reversal_of.in.includes(counter.reversal_of) ? [counter] : [];
        } },
        financialTitleLaunch: { findUnique: async ({ select }: LedgerSelection) => {
          const financialEntries = payments.slice(0, select.titles.select.financial_entries.take);
          const firstTitle = { ...title, status: open ? "open" : "paid", financial_entries: financialEntries };
          return { titles: extraTitle ? [
            { ...firstTitle, financial_entries: financialEntries.slice(0, 1) },
            { ...firstTitle, id: "segundo-titulo", financial_entries: financialEntries.slice(1) },
          ] : [firstTitle] };
        } },
      } as unknown as import("@prisma/client").Prisma.TransactionClient;
      const input = { ...projection, ...lotePar, sourceSystem, prepared, importBatchId: tenantPar };
      const repository = new PrismaLegacyImportRepository(tx as unknown as import("@prisma/client").PrismaClient);
      const evidence = await repository["readM04BatchLedgerEvidence"](tx, tenantPar, input);
      const archive = prepared.units.flat().map(({ origin: entry, record }) => ({
        ...entry, payload: readM04PrivatePayload(rows, record.sourceTable, record.payloadSchemaVersion, record.payload),
        retentionReasons: [],
      }));
      return { report: reconcileM04Money(evidence.source, evidence.target),
        allocation: reconcileM04MoneyAllocation(input, archive, evidence) };
    };

    for (const [open, targetCount] of [[false, 2], [true, 1], [false, 3]] as const) {
      const { report, allocation } = open
        ? await readLedger({ ...pacote, financialMoney: true }, { ...settled, units }, true, targetCount)
        : await readLedger(paid, settled, false, targetCount);
      const sourceCount = open ? 0 : 1;
      const sourceCents = String(sourceCount * 10000);
      const targetCents = String(targetCount * 10000);
      const differenceCents = String((targetCount - sourceCount) * 10000);
      const group = report.totals.find(({ group }) => JSON.parse(group).at(-1) === "settlement");
      assert.equal(group?.targetCents, targetCents);
      assert.equal(group?.sourceCents, sourceCents);
      assert.equal(group?.differenceCents, differenceCents);
      assert.equal(group?.sourceCount, sourceCount);
      assert.equal(group?.targetCount, targetCount);
      assert.equal(report.status, "blocked");
      assert.deepEqual(report.originDifferences, [{
        originRef: legacyM04OriginActionId(origin, "settlement"),
        sourceCount, targetCount, sourceCents, targetCents, differenceCents,
      }]);
      assert.equal(allocation.unexplained, 1);
      const allocated = allocation.totals.find(({ group }) => JSON.parse(group).at(-1) === "settlement");
      assert.equal(allocated?.sourceCents, sourceCents);
      assert.equal(allocated?.importedCents, targetCents);
      assert.equal(allocated?.differenceCents, differenceCents);
    }

    const ambiguous = await readLedger(paid, settled, false, 2, true);
    const addedPayments = ambiguous.report.totals.find(({ group }) => JSON.parse(group).at(-1) === "settlement");
    assert.equal(addedPayments?.targetCents, "20000");
    assert.equal(addedPayments?.targetCount, 2);
    assert.equal(addedPayments?.differenceCents, "10000");
    assert.equal(ambiguous.report.status, "blocked");
    assert.equal(ambiguous.report.originDifferences.length, 2, "falta um titulo inequivoco e sobra uma baixa");

    await ledgerTest.test("G1: conciliação publica apenas as baixas líquidas após estorno", async () => {
      const scenarios = [
        { name: "ativa", open: false, count: 1, net: 1, status: "ready" },
        { name: "estornada e reaberta", open: true, count: 1, net: 0, status: "blocked", tenantId: tenantPar },
        { name: "estornada e refeita", open: false, count: 2, net: 1, status: "blocked", tenantId: tenantPar },
        { name: "contrapartida de outra organização", open: false, count: 1, net: 1, status: "ready",
          tenantId: "00000000-0000-4000-8000-000000000002" },
        { name: "contrapartida apagada", open: false, count: 1, net: 1, status: "ready", tenantId: tenantPar, deletedAt: date },
      ];
      for (const scenario of scenarios) {
        const reversal = scenario.tenantId
          ? { tenantId: scenario.tenantId, deletedAt: scenario.deletedAt ?? null } : undefined;
        const { report } = await readLedger(paid, settled, scenario.open, scenario.count, false, reversal);
        const settlements = report.totals.filter(({ group }) => JSON.parse(group).at(-1) === "settlement");
        const totals = settlements.reduce((total, group) => ({
          sourceCount: total.sourceCount + group.sourceCount,
          targetCount: total.targetCount + group.targetCount,
          sourceCents: total.sourceCents + BigInt(group.sourceCents),
          targetCents: total.targetCents + BigInt(group.targetCents),
        }), { sourceCount: 0, targetCount: 0, sourceCents: 0n, targetCents: 0n });
        assert.deepEqual(
          [totals.sourceCount, totals.targetCount, totals.sourceCents, totals.targetCents,
            totals.targetCents - totals.sourceCents, report.status],
          [1, scenario.net, 10000n, BigInt(scenario.net * 10000), BigInt((scenario.net - 1) * 10000), scenario.status],
          scenario.name,
        );
      }
    });
  });
});
