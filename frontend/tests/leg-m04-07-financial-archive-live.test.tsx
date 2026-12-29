import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { button, calls, details, field, FINANCE, json, key, link, mount, plain, press, refuse, rows, row, type, writes, uuid, type Call } from "./helpers/finance-live";

// B-LEG-M04-07 (07g) — Financeiro antigo (`?aba=arquivo`): só leitura, só os campos da lista fechada, valores na unidade certa.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { archiveValueText, FINANCIAL_ARCHIVE_SOURCES } = await import("../src/modules/finance/financial-archive/financial-archive.fields");
const { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } = await import("../../src/modules/legacy-archive/legacy-archive.types");
const { FINANCE_ARCHIVE_PROJECTED_SOURCES, FINANCIAL_LEGACY_SOURCES } = await import("../../src/modules/legacy-archive/legacy-archive.validators");

const PERMISSIONS = [...FINANCE, "screen:finance.archive", "legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"];
const URL_ARQUIVO = "/finance?aba=arquivo";
const record = (n: number, sourceTable: string, payload: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id: uuid(n), sourceTable, recordClass: "historical", periodState: "historical", businessDate: "2025-03-09T00:00:00.000Z", payloadSchemaVersion: "x", payload, importedAt: "2026-12-01T15:00:00.000Z", deletedInSource: false, ...over });
const ONLINE = record(1, "conta_corrente", {
  cc_id: 71, cc_docto: "DOC 71", cc_saldo: "123456", cc_status_nome: "Pago", card_last4: "************1111",
  cc_pix_chave: "chave-pix-sintetica", cc_bloq_barcode: "00190000090", cc_bloq_url: "https://boleto.invalid/71", cc_cart_token: "credencial removida", campo_novo: "nao-listado",
});
const NOTE = record(2, "documentos_fiscais", { df_id: 5, df_nome: "Tomador Um", df_numero: "900", df_valor: "150.00", df_emissao: "2025-03-09", df_apagado: "N", df_json: { segredo: "corpo-bruto" } });
const SUMMARY = json.bind(null, 200, { data: { screen: "yard", sources: [{ key: "conta_corrente", total: 42 }, { key: "contas", total: 7 }, { key: "documentos_fiscais", total: 1 }, { key: "itens_planilha_setor", total: 0 }, { key: "plataforma", total: 3 }, { key: "vistoria", total: 999 }] } });
const server = (call: Call) => {
  if (call.path === "/legacy-archive/summary") return SUMMARY();
  if (call.path !== "/legacy-archive/records") return null;
  if (call.query.get("source_table") === "documentos_fiscais") return json(200, { data: [NOTE], meta: { next_cursor: null, total: 1 } });
  const next = call.query.get("cursor") ? null : "cursor-2";
  return json(200, { data: call.query.get("cursor") ? [record(3, "conta_corrente", { cc_id: 72 }, { businessDate: null })] : [ONLINE], meta: { next_cursor: next, total: 42 } });
};
const reads = () => calls.filter((call) => call.path === "/legacy-archive/records");

test("07g arquivo financeiro A B C só mostra a projeção allowlisted", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const screen = await mount(FinanceiroPage, { url: URL_ARQUIVO, permissions: PERMISSIONS, appearance, respond: server });
    const { container } = screen;
    assert.equal(calls.find((call) => call.path === "/legacy-archive/summary")?.query.get("screen"), "finance");
    assert.equal(reads().at(-1)?.query.get("screen"), "finance");
    assert.match(plain(container), /Financeiro antigo/);
    assert.match(plain(row(container, uuid(1))!), /09\/03\/2025.*DOC 71.*R\$ 1\.234,56/, "centavos do arquivo viram reais uma vez só");
    assert.ok(button(container, /Recebimentos de cobrança on-line: 42/), "a quantidade é a do servidor");
    assert.doesNotMatch(plain(container), /999/, "fonte que não é do Financeiro não aparece");

    await press(row(container, uuid(1)));
    const open = plain(details(container)[0]);
    assert.match(open, /Situação da cobrança.*Pago/);
    assert.match(open, /\*{12}1111/);
    for (const hidden of ["chave-pix-sintetica", "00190000090", "boleto.invalid", "credencial removida", "nao-listado", "cc_"]) assert.ok(!plain(container).includes(hidden), `não pode aparecer: ${hidden}`);

    await press(button(container, /Documentos fiscais: 1/));
    assert.equal(reads().at(-1)?.query.get("source_table"), "documentos_fiscais");
    await key(row(container, uuid(2)), "Enter");
    assert.match(plain(details(container)[0]), /Tomador Um.*R\$ 150,00/);
    assert.doesNotMatch(plain(container), /corpo-bruto|df_/);
    assert.equal(details(container).length, 1);
    assert.equal(writes().length, 0, "só leitura");
    await screen.unmount();
  }
});

test("07g período e páginas vão ao servidor, e o filtro volta à primeira página", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: URL_ARQUIVO, permissions: PERMISSIONS, respond: server });
  assert.match(plain(container), /1–1 de 42/);
  await press(button(container, "Próxima"));
  assert.equal(reads().at(-1)?.query.get("cursor"), "cursor-2");
  assert.match(plain(container), /Sem data.*Registro nº 72/);
  await type(field(container, "Início do período"), "2025-01-01");
  assert.equal(reads().at(-1)?.query.get("business_date_from"), "2025-01-01");
  assert.equal(reads().at(-1)?.query.get("cursor"), null);
  const before = reads().length;
  await type(field(container, "Fim do período"), "2024-01-01");
  assert.equal(reads().length, before, "período invertido não consulta");
  assert.match(plain(container), /data inicial vem depois da final/);
  await press(button(container, /Limpar o período/));
  assert.equal(reads().at(-1)?.query.get("business_date_from"), null);
  assert.equal(rows(container).length, 1);
  await unmount();
});

test("07g sem uma das três permissões a tela não consulta, e a recusa e a falha não viram lista vazia", async () => {
  for (const missing of ["screen:finance.archive", "legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"]) {
    const { container, unmount } = await mount(FinanceiroPage, { url: URL_ARQUIVO, permissions: PERMISSIONS.filter((item) => item !== missing), respond: server });
    assert.match(plain(container), /Acesso não permitido/, missing);
    assert.equal(calls.filter((call) => call.path.startsWith("/legacy-archive")).length, 0, missing);
    await unmount();
  }
  const denied = await mount(FinanceiroPage, { url: URL_ARQUIVO, permissions: PERMISSIONS, respond: (call) => (call.path === "/legacy-archive/records" ? refuse(403, "financial_permission_required") : server(call)) });
  assert.match(plain(denied.container), /Acesso não permitido/);
  await denied.unmount();
  const failed = await mount(FinanceiroPage, { url: URL_ARQUIVO, permissions: PERMISSIONS, respond: (call) => (call.path.startsWith("/legacy-archive") ? refuse(500, "internal") : null) });
  assert.match(plain(failed.container), /Não foi possível/);
  assert.match(plain(failed.container), /Indisponível/);
  assert.doesNotMatch(plain(failed.container), /Nenhum registro/);
  await failed.unmount();

  const home = await mount(FinanceiroPage, { url: "/finance", permissions: PERMISSIONS });
  assert.equal(link(home.container, "Financeiro antigo")?.getAttribute("href"), URL_ARQUIVO);
  await home.unmount();
  const without = await mount(FinanceiroPage, { url: "/finance" });
  assert.equal(link(without.container, "Financeiro antigo"), undefined);
  await without.unmount();
});

test("07g a lista fechada só nomeia campo que o servidor projeta, sem dado de pagamento nem conteúdo bruto", () => {
  assert.deepEqual(new Set(FINANCIAL_ARCHIVE_SOURCES.map(({ key }) => key)), FINANCE_ARCHIVE_PROJECTED_SOURCES);
  for (const source of FINANCIAL_ARCHIVE_SOURCES) {
    assert.ok(FINANCIAL_LEGACY_SOURCES.includes(source.key as never), `${source.key} exige a permissão financeira no servidor`);
    const projected: readonly string[] = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source.key as keyof typeof LEGACY_ARCHIVE_PAYLOAD_SCHEMAS].payloadFields;
    for (const field of [...source.title, ...source.fields.map((item) => item.key)]) {
      assert.ok(projected.includes(field), `${source.key}.${field}`);
      assert.doesNotMatch(field, /pix_chave|barcode|digitableline|url|json|token|secret|cart_num/, `${source.key}.${field}`);
    }
  }
  assert.equal(archiveValueText("125", "cents"), archiveValueText("1.25", "money"));
  assert.equal(archiveValueText("90", "hundredths"), "0,9");
  assert.equal(archiveValueText("1.234,56", "cents"), "1.234,56", "formato inesperado sai como veio");
  assert.equal(archiveValueText({ a: 1 }), null);
});

// Os 37 códigos da matriz do plano (§6): cada um na tela que o atende.
const MATRIX: Readonly<Record<string, readonly string[]>> = {
  "registry/suppliers/pages/FornecedoresPage.tsx": ["cadastros-1-002", "cadastros-1-011", "cadastros-2-003"],
  "registry/customers/pages/ClientesPage.tsx": ["cadastros-1-007", "cobranca-2-005"],
  "registry/operator-profiles/pages/ProfissionaisPage.tsx": ["cadastros-1-008"],
  "registry/financial-classifications/pages/FinancialClassificationsPage.tsx": ["cadastros-1-014", "cobranca-2-012", "cobranca-2-013"],
  "inventory/pages/EstoquePage.tsx": ["relatorios-1-001"],
  "work-orders/pages/WorkOrdersPage.tsx": ["usuarios-fiscal-dash-020"],
  "finance/accounts/AccountsPage.tsx": ["cadastros-1-004", "cobranca-1-004", "cobranca-2-002"],
  "finance/accounts/AccountStatementPage.tsx": ["cobranca-1-002", "cobranca-1-003", "cobranca-1-006", "cobranca-1-007", "cobranca-1-008", "cobranca-1-012", "cobranca-1-013", "cobranca-1-016", "cobranca-2-001"],
  "finance/period-closes/FechamentoPage.tsx": ["cobranca-1-001", "cobranca-1-014", "cobranca-1-015"],
  "finance/settlements/SettlementsPage.tsx": ["cobranca-1-009", "cobranca-2-009", "cobranca-2-011"],
  "finance/pages/FinanceiroPage.tsx": ["cobranca-2-006", "cobranca-2-008", "cobranca-2-010"],
  "finance/projected-cash-flow/ProjectedCashFlowPage.tsx": ["relatorios-2-006"],
  "finance/titles/components/NovoTituloModal.tsx": ["cobranca-1-010", "cobranca-1-011", "cobranca-2-003", "cobranca-2-004"],
};

test("07g matriz fecha 37 de 37 IDs sem duplicata", () => {
  const ids = Object.values(MATRIX).flat();
  assert.equal(ids.length, 37);
  assert.equal(new Set(ids).size, 37);
  for (const file of Object.keys(MATRIX)) assert.ok(existsSync(fileURLToPath(new URL(`../src/modules/${file}`, import.meta.url))), file);
});
