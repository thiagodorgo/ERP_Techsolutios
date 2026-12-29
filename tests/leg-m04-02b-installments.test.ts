import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

// B-LEG-M04-02b (§6.2, suíte de MEMÓRIA) — a regra do centavo (§3.3) por tabela fixa (T-B2), a
// precisão do dinheiro sem arredondar calado (T-B4), os vencimentos de calendário sempre a partir da
// PRIMEIRA parcela (T-B5), o lançamento em N parcelas com um só documento e um só lançamento (T-B1),
// a grade informada com soma exata (T-B3) e a origem/forma do título (T-B12). A prova de banco
// (atomicidade, CHECK/UNIQUE, barreira de concorrência, RLS) está nas suítes -db irmãs.

const TITLE_KEYS = [
  "financial_titles:read",
  "financial_titles:create",
  "financial_titles:update",
  "customers:read",
  "customers:create",
  "suppliers:read",
  "suppliers:create",
] as const satisfies readonly Permission[];

test("T-B1: 1.000,00 em 3 parcelas — 01/03..03/03, mesmo documento e mesmo launchId, 333,33+333,33+333,34", async () => {
  await withMemory(async ({ service, actor }) => {
    for (const direction of ["receivable", "payable"] as const) {
      const result = await service.createInstallments(actor, {
        account_id: await seedMemoryTitleAccount(actor.tenantId),
        direction,
        party_type: direction === "receivable" ? "customer" : "supplier",
        party_name: direction === "receivable" ? "Cliente parcelado" : "Fornecedor parcelado",
        document: "1001",
        issue_date: "2027-01-10",
        total_amount: "1000.00",
        installments: { count: 3, first_due_date: "2027-01-31" },
        client_action_id: randomUUID(),
      });

      assert.equal(result.replayed, false, direction);
      assert.equal(result.titles.length, 3, direction);
      assert.equal(result.launch.installmentsCount, 3, direction);
      assert.equal(result.launch.direction, direction);
      assert.equal(result.launch.totalAmount, 1000, direction);

      assert.deepEqual(
        result.titles.map((title) => title.amount),
        [333.33, 333.33, 333.34],
        `${direction}: a última parcela fecha a conta ao centavo`,
      );
      assert.deepEqual(
        result.titles.map((title) => title.installmentNumber),
        [1, 2, 3],
        direction,
      );
      assert.deepEqual(
        result.titles.map((title) => title.installmentTotal),
        [3, 3, 3],
        direction,
      );
      assert.deepEqual([...new Set(result.titles.map((title) => title.document))], ["1001"], `${direction}: mesmo documento`);
      assert.deepEqual([...new Set(result.titles.map((title) => title.launchId))], [result.launch.id], `${direction}: mesmo lançamento`);
      assert.deepEqual(
        result.titles.map((title) => title.dueDate.toISOString().slice(0, 10)),
        ["2027-01-31", "2027-02-28", "2027-03-31"],
        `${direction}: vencimentos mensais próprios, sempre a partir do dia da 1ª parcela`,
      );
      // A chave mora no LANÇAMENTO: o client_action_id do título fica nulo (§3.4, 5d).
      assert.deepEqual(
        result.titles.map((title) => title.clientActionId),
        [undefined, undefined, undefined],
        direction,
      );
      const sum = result.titles.reduce((total, title) => total + Math.round(title.amount * 100), 0);
      assert.equal(sum, 100000, `${direction}: Σ parcelas == total em centavos`);
    }
  });
});

test("T-B2: a divisão por tabela fixa de pares (total; N) — Σ == total, todas > 0, só a última pode diferir", async () => {
  const { buildGeneratedSchedule, parseAmountCentavos, parseInstallmentsInput } = await import("../src/modules/financial-titles/financial-title.installments.js");

  const accepted: ReadonlyArray<{ total: string; count: number; expected: number[] }> = [
    { total: "10.00", count: 3, expected: [333, 333, 334] },
    { total: "10.01", count: 3, expected: [333, 333, 335] },
    { total: "0.05", count: 3, expected: [1, 1, 3] },
    { total: "100.00", count: 1, expected: [10000] },
    { total: "99999999.99", count: 99, expected: [] },
    { total: "1.00", count: 7, expected: [14, 14, 14, 14, 14, 14, 16] },
  ];

  for (const row of accepted) {
    const totalCentavos = parseAmountCentavos(row.total);
    const grades = buildGeneratedSchedule(totalCentavos, row.count, "2027-01-15", 1);
    const amounts = grades.map((grade) => grade.amountCentavos);
    const sum = amounts.reduce((total, amount) => total + amount, 0);
    assert.equal(sum, totalCentavos, `Σ == total para (${row.total}; ${row.count})`);
    assert.equal(amounts.length, row.count, `quantidade para (${row.total}; ${row.count})`);
    assert.ok(amounts.every((amount) => amount > 0), `nenhuma parcela <= 0 em (${row.total}; ${row.count})`);
    // As parcelas 1..N-1 são todas iguais à base; só a última carrega o resto (pode coincidir).
    const base = Math.floor(totalCentavos / row.count);
    assert.deepEqual(amounts.slice(0, -1), new Array(row.count - 1).fill(base), `base constante em (${row.total}; ${row.count})`);
    assert.equal(amounts[row.count - 1], totalCentavos - base * (row.count - 1), `última fecha a conta em (${row.total}; ${row.count})`);
    if (row.expected.length > 0) {
      assert.deepEqual(amounts, row.expected, `valores cravados para (${row.total}; ${row.count})`);
    }
    assert.deepEqual(
      grades.map((grade) => grade.number),
      Array.from({ length: row.count }, (_, index) => index + 1),
      `numeração em (${row.total}; ${row.count})`,
    );
  }

  // (0,99; 100) -> 100 parcelas acima do teto do produto (MAX_INSTALLMENTS = 99). A quantidade é
  // cobrada na entrada do endpoint (parseInstallmentsInput), antes da aritmética.
  assert.throws(
    () => parseInstallmentsInput(parseAmountCentavos("0.99"), { count: 100, first_due_date: "2027-01-15" }),
    (error: unknown) => domain(error, 400, "invalid_installments"),
    "(0,99; 100) recusado pela quantidade",
  );
  // (0,02; 3) -> base 0: o total é pequeno demais para 3 parcelas.
  assert.throws(
    () => parseInstallmentsInput(parseAmountCentavos("0.02"), { count: 3, first_due_date: "2027-01-15" }),
    (error: unknown) => domain(error, 422, "installment_amount_too_small"),
    "(0,02; 3) recusado por parcela de 0 centavos",
  );
  assert.throws(
    () => parseInstallmentsInput(parseAmountCentavos("10.00"), { count: 1.5, first_due_date: "2027-01-15" }),
    (error: unknown) => domain(error, 400, "invalid_installments"),
    "quantidade fracionária -> 400",
  );
});

test("T-B3: grade informada com soma != total -> 422 installment_sum_mismatch e ZERO linha gravada", async () => {
  await withMemory(async ({ service, actor, countTitles, findLaunch }) => {
    const clientActionId = randomUUID();
    const body = {
      account_id: await seedMemoryTitleAccount(actor.tenantId),
      direction: "payable",
      party_type: "supplier",
      party_name: "Fornecedor grade",
      document: "2002",
      issue_date: "2027-01-10",
      total_amount: "100.00",
      client_action_id: clientActionId,
    };

    await assert.rejects(
      () =>
        service.createInstallments(actor, {
          ...body,
          installments: [
            { due_date: "2027-02-10", amount: "50.00" },
            { due_date: "2027-03-10", amount: "49.99" },
          ],
        }),
      (error: unknown) => domain(error, 422, "installment_sum_mismatch"),
    );
    assert.equal(await countTitles(), 0, "nenhum título gravado");
    assert.equal(await findLaunch(clientActionId), undefined, "nenhum lançamento gravado");

    const created = await service.createInstallments(actor, {
      ...body,
      installments: [
        { due_date: "2027-02-10", amount: "50.00" },
        { due_date: "2027-03-10", amount: "50.00" },
      ],
    });
    assert.equal(created.titles.length, 2, "soma igual -> 201");
    assert.deepEqual(
      created.titles.map((title) => title.amount),
      [50, 50],
    );
    assert.deepEqual(
      created.titles.map((title) => title.dueDate.toISOString().slice(0, 10)),
      ["2027-02-10", "2027-03-10"],
      "vencimentos informados respeitados (não há regra de ordem)",
    );
    assert.equal(await countTitles(), 2);
  });
});

test("T-B4: precisão do dinheiro — nada é arredondado calado (E1-1: a regex vem primeiro)", async () => {
  const { parseAmountCentavos } = await import("../src/modules/financial-titles/financial-title.installments.js");

  // E1-1: como a regex de precisão é a PRIMEIRA validação, negativo e notação científica também
  // respondem invalid_amount_precision (não invalid_amount).
  const rejected: ReadonlyArray<{ value: unknown; reason: string }> = [
    { value: "10.001", reason: "invalid_amount_precision" },
    { value: 0.1 + 0.2, reason: "invalid_amount_precision" },
    { value: "1e3", reason: "invalid_amount_precision" },
    { value: "-1", reason: "invalid_amount_precision" },
    { value: "0", reason: "invalid_amount" },
  ];
  for (const row of rejected) {
    assert.throws(
      () => parseAmountCentavos(row.value),
      (error: unknown) => domain(error, 400, row.reason),
      `${JSON.stringify(row.value)} -> 400 ${row.reason}`,
    );
  }

  assert.equal(parseAmountCentavos("1000.10"), 100010, '"1000.10" aceito');
  assert.equal(parseAmountCentavos(1000.1), 100010, "1000.1 aceito");
  assert.equal(parseAmountCentavos("0.01"), 1, "menor valor possível");
  // Teto do numeric(12,2): a regex do §3.3 já limita a parte inteira a 10 dígitos, então o teto é
  // alcançável e aceito; 11 dígitos são recusados pela mesma regex (E1-1: precisão vem primeiro).
  assert.equal(parseAmountCentavos("9999999999.99"), 999999999999, "teto do numeric(12,2) aceito");
  assert.throws(
    () => parseAmountCentavos("10000000000.00"),
    (error: unknown) => domain(error, 400, "invalid_amount_precision"),
    "11 dígitos na parte inteira -> 400 (acima do teto do banco)",
  );
});

test("T-B5: vencimentos — 31/01 + 1 mês -> 28/02 (29/02 bissexto) -> 31/03; intervalo 3; virada de ano; formato inválido", async () => {
  const { addCalendarMonthsFromDateOnly, parseAmountCentavos, parseInstallmentsInput } = await import(
    "../src/modules/financial-titles/financial-title.installments.js"
  );

  // Fim de mês fechado no último dia do mês alvo, SEMPRE a partir da primeira parcela (M18: somar a
  // partir da parcela anterior daria 28/03, não 31/03).
  assert.equal(addCalendarMonthsFromDateOnly("2027-01-31", 1), "2027-02-28");
  assert.equal(addCalendarMonthsFromDateOnly("2028-01-31", 1), "2028-02-29", "ano bissexto");
  assert.equal(addCalendarMonthsFromDateOnly("2027-01-31", 2), "2027-03-31", "volta ao dia 31, não 28/03");

  const endOfMonth = parseInstallmentsInput(parseAmountCentavos("300.00"), { count: 3, first_due_date: "2027-01-31" });
  assert.deepEqual(
    endOfMonth.map((grade) => grade.dueDate.toISOString().slice(0, 10)),
    ["2027-01-31", "2027-02-28", "2027-03-31"],
  );
  assert.deepEqual(
    endOfMonth.map((grade) => grade.label),
    ["01/03", "02/03", "03/03"],
  );

  const quarterly = parseInstallmentsInput(parseAmountCentavos("400.00"), {
    count: 3,
    first_due_date: "2027-01-15",
    interval_months: 3,
  });
  assert.deepEqual(
    quarterly.map((grade) => grade.dueDate.toISOString().slice(0, 10)),
    ["2027-01-15", "2027-04-15", "2027-07-15"],
    "intervalo de 3 meses",
  );

  const yearTurn = parseInstallmentsInput(parseAmountCentavos("300.00"), { count: 3, first_due_date: "2027-12-10" });
  assert.deepEqual(
    yearTurn.map((grade) => grade.dueDate.toISOString().slice(0, 10)),
    ["2027-12-10", "2028-01-10", "2028-02-10"],
    "dezembro -> janeiro do ano seguinte",
  );

  assert.throws(
    () => parseInstallmentsInput(parseAmountCentavos("300.00"), { count: 3, first_due_date: "31/01/2027" }),
    (error: unknown) => domain(error, 400, "invalid_due_date"),
    "formato que não é AAAA-MM-DD -> 400",
  );
  assert.throws(
    () => parseInstallmentsInput(parseAmountCentavos("300.00"), { count: 3, first_due_date: "2027-02-30" }),
    (error: unknown) => domain(error, 400, "invalid_due_date"),
    "data inexistente -> 400",
  );
  assert.throws(
    () => parseInstallmentsInput(parseAmountCentavos("300.00"), [{ due_date: "2027-02-10" }, { amount: "1.00" }]),
    (error: unknown) => domain(error, 400, "due_date_required") || domain(error, 400, "invalid_amount"),
    "grade informada exige due_date e amount em cada parcela",
  );
});

test("T-B12: origem tem de ser categoria ATIVA, VISÍVEL e kind=ORIGEM; forma tem de ser DocumentType ATIVO da organização", async () => {
  const [{ getMemoryFinancialCategoryRepositoryForTests }, { getMemoryDocumentTypeRepositoryForTests }] = await Promise.all([
    import("../src/modules/registry/financial-classifications/index.js"),
    import("../src/modules/document-types/document-types.service.js"),
  ]);

  await withMemory(async ({ service, actor, tenantId, otherTenantId, countTitles }) => {
    const categories = getMemoryFinancialCategoryRepositoryForTests();
    const documentTypes = getMemoryDocumentTypeRepositoryForTests();
    const origin = await categories.create({ tenantId, kind: "ORIGEM", name: "Origem da casa" });
    const historic = await categories.create({ tenantId, kind: "HISTORICO", name: "Histórico da casa" });
    const inactiveOrigin = await categories.create({ tenantId, kind: "ORIGEM", name: "Origem inativa", isActive: false });
    const foreignOrigin = await categories.create({ tenantId: otherTenantId, kind: "ORIGEM", name: "Origem de fora" });
    const globalOrigin = await categories.create({ kind: "ORIGEM", name: "Origem global" });
    const form = await documentTypes.create({ tenantId, name: "Boleto", shortName: "BOL", paymentMethod: "boleto" });
    const inactiveForm = await documentTypes.create({ tenantId, name: "Pix inativo", shortName: "PIXX", paymentMethod: "pix", isActive: false });
    const foreignForm = await documentTypes.create({ tenantId: otherTenantId, name: "Fora", shortName: "FORA", paymentMethod: "cash" });

    const base = {
      direction: "receivable",
      party_type: "customer",
      party_name: "Cliente origem",
      amount: 250,
      due_date: "2027-03-10",
      issue_date: "2027-01-10",
    };

    for (const [label, originCategoryId] of [
      ["categoria HISTORICO em origin_category_id", historic.id],
      ["origem inativa", inactiveOrigin.id],
      ["origem de outra organização", foreignOrigin.id],
      ["origem inexistente", randomUUID()],
    ] as const) {
      await assert.rejects(
        () => service.create(actor, { ...base, origin_category_id: originCategoryId }),
        (error: unknown) => domain(error, 400, "invalid_origin_category_reference"),
        label,
      );
    }
    assert.equal(await countTitles(), 0, "nada gravado nos casos recusados de origem");

    for (const [label, documentTypeId] of [
      ["forma inativa", inactiveForm.id],
      ["forma de outra organização", foreignForm.id],
      ["forma inexistente", randomUUID()],
    ] as const) {
      await assert.rejects(
        () => service.create(actor, { ...base, document_type_id: documentTypeId }),
        (error: unknown) => domain(error, 400, "invalid_document_type_reference"),
        label,
      );
    }
    assert.equal(await countTitles(), 0, "nada gravado nos casos recusados de forma");

    // Aceitos: ORIGEM ativa e visível (do tenant ou GLOBAL) + forma ativa da organização.
    const accepted = await service.create(actor, {
      account_id: await seedMemoryTitleAccount(actor.tenantId),
      ...base,
      origin_category_id: origin.id,
      document_type_id: form.id,
      financial_category_id: historic.id,
    });
    assert.equal(accepted.originCategoryId, origin.id);
    assert.equal(accepted.documentTypeId, form.id);
    // §3.6 — financial_category_id NÃO muda de regra: histórico continua aceitando qualquer tipo.
    assert.equal(accepted.financialCategoryId, historic.id);
    // §3.6 — a origem automática do ERP continua separada: source_type/source_id intactos.
    assert.equal(accepted.sourceType, undefined);
    assert.equal(accepted.sourceId, undefined);

    const global = await service.create(actor, { account_id: await seedMemoryTitleAccount(actor.tenantId), ...base, origin_category_id: globalOrigin.id });
    assert.equal(global.originCategoryId, globalOrigin.id, "categoria global ORIGEM é aceita");

    // PATCH segue a semântica atual: ausente = não muda; referência inválida = 400 e nada muda.
    await assert.rejects(
      () => service.update(actor, accepted.id, { origin_category_id: historic.id }),
      (error: unknown) => domain(error, 400, "invalid_origin_category_reference"),
      "PATCH com categoria HISTORICO na origem",
    );
    const patched = await service.update(actor, accepted.id, { document_type_id: form.id, description: "outra" });
    assert.equal(patched.originCategoryId, origin.id, "origem preservada quando ausente no PATCH");
    assert.equal(patched.documentTypeId, form.id);
  });
});

// ---------- harness de memória ----------

type MemoryContext = {
  readonly service: import("../src/modules/financial-titles/index.js").FinancialTitleService;
  readonly actor: { tenantId: string; userId: string; roles: ["finance"]; permissions: Permission[] };
  readonly tenantId: string;
  readonly otherTenantId: string;
  countTitles(): Promise<number>;
  findLaunch(clientActionId: string): Promise<unknown>;
};

async function withMemory(work: (context: MemoryContext) => Promise<void>): Promise<void> {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";

  const [titles, classifications, documentTypes] = await Promise.all([
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/registry/financial-classifications/index.js"),
    import("../src/modules/document-types/document-types.service.js"),
  ]);

  titles.resetFinancialTitleRuntimeForTests();
  classifications.getMemoryFinancialCategoryRepositoryForTests().reset?.();
  classifications.getMemoryCostCenterRepositoryForTests().reset?.();
  documentTypes.getMemoryDocumentTypeRepositoryForTests().reset?.();

  const tenantId = randomUUID();
  const service = titles.createMemoryFinancialTitleService();
  const context: MemoryContext = {
    service,
    tenantId,
    otherTenantId: randomUUID(),
    actor: { tenantId, userId: randomUUID(), roles: ["finance"], permissions: [...TITLE_KEYS] },
    async countTitles() {
      const listed = await service.list(context.actor, { limit: 100 });
      return listed.total;
    },
    async findLaunch(clientActionId: string) {
      return titles.getMemoryFinancialTitleLaunchRepositoryForTests().findByKey(tenantId, context.actor.userId, clientActionId);
    },
  };

  try {
    await work(context);
  } finally {
    titles.resetFinancialTitleRuntimeForTests();
    classifications.getMemoryFinancialCategoryRepositoryForTests().reset?.();
    documentTypes.getMemoryDocumentTypeRepositoryForTests().reset?.();
  }
}

function domain(error: unknown, statusCode: number, reason: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { statusCode?: unknown }).statusCode === statusCode &&
    (error as { reason?: unknown }).reason === reason
  );
}