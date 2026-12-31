import assert from "node:assert/strict";
import test from "node:test";

import { all, calls, dom, json, mount, plain, press, row, settle, type Call } from "./helpers/finance-live";
import { propsOf } from "./helpers/mini-dom";

// Consertos da Nota fiscal (Book 10) nas telas: pátios lidos até o fim, tipo da cobrança, nome da cidade, contagem do
// cabeçalho, nota à mão com o veículo em remoção e acréscimo pago junto com o encargo.
const React = await import("react");
const { IntegrationsPage } = await import("../src/modules/settings/integrations/IntegrationsPage");
const { FiscalConfigurationPage } = await import("../src/modules/finance/fiscal-configuration/pages/FiscalConfigurationPage");
const { ManualNotesPanel } = await import("../src/modules/finance/fiscal-documents/components/ManualNotesPanel");
const { adaptNfseProcessTotals } = await import("../src/modules/finance/fiscal-documents/fiscal-documents.adapter");
const { buildNfseRows } = await import("../src/modules/finance/fiscal-documents/nfse-process-rows");
const { adaptStatement } = await import("../src/modules/patios/charges/charges.adapter");

const paged = (call: Call, items: readonly unknown[]) => {
  const offset = Number(call.query.get("offset") ?? 0);
  // O servidor recusa mais de 100 por página: quem pede 200 recebe 100, e os outros pátios sumiam.
  const limit = Math.min(100, Number(call.query.get("limit") ?? 20));
  return json(200, { items: items.slice(offset, offset + limit), pagination: { limit, offset, total: items.length } });
};
const offsets = (path: string) => calls.filter((call) => call.path === path).map((call) => call.query.get("offset") ?? "0");

test("D4 Integrações: o 101º pátio aparece para escolher", async () => {
  const yards = Array.from({ length: 101 }, (_, index) => ({ id: `yard-${index + 1}`, name: `Pátio ${index + 1}` }));
  const connection = {
    id: "con-1", kind: "payment", provider: "stripe", environment: "production", label: "Conta do grupo", status: "active", isDefault: true, adapterAvailable: true,
    credentials: {}, apiToken: { configured: true, last4: "9XyZ", updatedAt: null }, webhookSecret: { configured: false, last4: null, updatedAt: null },
    createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z",
  };
  const screen = await mount(IntegrationsPage, {
    url: "/administrator/settings/integrations", permissions: ["provider_connections:read", "provider_connections:manage", "yard:read"],
    respond: (call) => call.path === "/yards" ? paged(call, yards)
      : call.path === "/provider-connections" ? json(200, call.query.get("includeAuthority") === "1" ? { items: [connection], manageYardIds: null } : [connection])
        : call.path === "/provider-assignments" || call.path === "/provider-change-requests" ? json(200, []) : undefined,
  });
  try {
    await press(row(screen.container, "c|con-1"));
    assert.deepEqual(offsets("/yards"), ["0", "100"]);
    const assign = all(screen.container, "button").find((el) => plain(el) === "Pedir atribuição a pátios");
    assert.ok(assign, all(screen.container, "button").map(plain).join(" | "));
    await press(assign);
    assert.match(plain(dom.doc.body), /Pátio 101/);
  } finally {
    await screen.unmount();
  }
});

const YARDS = Array.from({ length: 101 }, (_, index) => ({
  id: `y-${index + 1}`, name: `Pátio ${index + 1}`, branchId: "fil-1", active: true, cityIbgeCode: index === 100 ? "1100205" : null,
  ...(index === 100 ? { addressCity: "Porto Velho", addressState: "RO" } : {}),
}));
const SERVICE = {
  id: "c-1", branchId: null, allBranches: true, serviceCode: "16.01", municipalServiceCode: "160101", serviceMunicipalityCode: "1100205", municipalSourceRef: "https://prefeitura.example/servicos",
  description: "Guarda de veículos", isCte: false, status: "ACTIVE", effectiveFrom: "2026-01-01", effectiveTo: null, needsCompletion: false, ambiguous: false,
};
const SP = { ...SERVICE, id: "c-2", description: "Lavagem", serviceMunicipalityCode: "3550308" };
const UNKNOWN = { ...SERVICE, id: "c-3", description: "Vistoria", serviceMunicipalityCode: "9999999" };
const CONFIGURABLE = [
  { id: "y-1", name: "Pátio 1", branchId: "fil-1", cityIbgeCode: "3550308", active: true },
  { id: "y-101", name: "Pátio 101", branchId: "fil-1", cityIbgeCode: "1100205", active: true },
];
const entry = (kind: string, over: Record<string, unknown> = {}) => ({ kind, serviceCatalogId: null, serviceCatalogName: null, classificationId: "c-1", status: "linked", reason: null, options: [SERVICE], ...over });
const fiscalServer = (call: Call) => {
  if (call.path === "/fiscal/configuration") {
    const services = [SERVICE, SP, UNKNOWN];
    return json(200, { data: {
      serviceClassifications: services, taxRules: [], issuerSettings: [],
      municipalConfiguration: { configurableYards: CONFIGURABLE, classifications: services.map((item) => ({ ...item, canRecordMunicipalEvidence: false, canActivate: false })) },
    } });
  }
  if (call.path.endsWith("/charge-service-links")) {
    return json(200, { data: { yard: CONFIGURABLE[0], configurableYards: CONFIGURABLE, entries: [
      entry("REMOVAL"), entry("DAILY", { classificationId: "c-2", options: [SP] }),
      entry("ADDITIONAL", { serviceCatalogId: "s-1", serviceCatalogName: "Remoção", classificationId: "c-3", options: [UNKNOWN] }), entry("ADDITIONAL"), entry("ADJUSTMENT"),
    ] } });
  }
  if (call.path === "/yards") return paged(call, YARDS);
  if (call.path === "/geographic-codes") {
    // São Paulo está no catálogo, mas não entre as cidades atendidas.
    const found = call.query.get("search") === "3550308" && !call.query.has("attended_only");
    return json(200, { data: found ? [{ id: "g-1", kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2026", isAttended: false, createdAt: "2026-01-01T00:00:00.000Z" }] : [], pagination: { limit: 20, offset: 0, total: found ? 1 : 0 } });
  }
  return undefined;
};

test("D7 e D9 Configuração fiscal: tipo da cobrança na linha e nome da cidade, inclusive a do 101º pátio", async () => {
  const screen = await mount(FiscalConfigurationPage, { url: "/administrator/settings/finance/fiscal", permissions: ["fiscal_config:manage"], respond: fiscalServer });
  try {
    await settle();
    const lines = all(screen.container, "tr").filter((el) => el.getAttribute("aria-expanded") !== null).map((el) => all(el, "td").map((cell) => plain(cell).trim()));
    const shown = lines.map((cells) => cells.filter(Boolean).slice(0, 4).map((value) => value));
    assert.deepEqual(shown.map((cells) => [cells[0], cells[1], cells[3]]), [
      ["Remoção", "Remoção", "Porto Velho/RO"],
      ["Diária", "Diária", "São Paulo/SP"],
      ["Remoção", "Adicional do cadastro", "Cidade não cadastrada (código 9999999)"],
      ["Cobrança adicional avulsa", "Adicional avulsa", "Porto Velho/RO"],
      ["Ajuste", "Ajuste", "Porto Velho/RO"],
    ], JSON.stringify(lines));
    assert.deepEqual(offsets("/yards"), ["0", "100"]);
    assert.doesNotMatch(plain(screen.container), /Município \d{7}/);
  } finally {
    await screen.unmount();
  }
});

test("D8 nota à mão: em remoção nada é pedido ao servidor; na chegada ao pátio a lista é lida", async () => {
  const PERMISSIONS = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"];
  const asked = () => calls.filter((call) => call.path.includes("/manual-fiscal-documents")).length;
  const respond = (call: Call) => call.path.includes("/manual-fiscal-documents") ? json(200, { data: [] }) : undefined;
  let arrive: () => void = () => undefined;
  function Host() {
    const [inRemoval, setInRemoval] = React.useState(true);
    arrive = () => setInRemoval(false);
    return React.createElement(React.Fragment, null,
      React.createElement(ManualNotesPanel, { processId: "proc-1", inRemoval }),
      React.createElement("button", { type: "button", id: "chegou", onClick: () => arrive() }, "Chegou"));
  }
  const screen = await mount(Host, { url: "/patios", permissions: PERMISSIONS, respond });
  try {
    await settle();
    assert.equal(asked(), 0);
    assert.match(plain(screen.container), /ainda está em remoção\. A nota pode ser lançada depois da chegada ao pátio/);
    assert.doesNotMatch(plain(screen.container), /Lançar nota à mão/);
    const arrived = all(screen.container, "button").find((el) => plain(el) === "Chegou")!;
    assert.ok(propsOf(arrived).onClick);
    await press(arrived);
    await settle();
    assert.equal(asked(), 1);
    assert.match(plain(screen.container), /Lançar nota à mão/);
    assert.match(plain(screen.container), /Nenhuma nota lançada à mão/);
  } finally {
    await screen.unmount();
  }
});

test("D5 o cabeçalho usa a contagem do servidor e não conta serviço a emitir", () => {
  const data = { withNoteCount: 0, withNoteTotal: "0.00", settledTotal: "160.00", reconciled: true, lines: [{ situation: "to_issue" }, { situation: "rejected" }] };
  assert.equal(adaptNfseProcessTotals({ data }).withNote, 0);
  assert.equal(adaptNfseProcessTotals({ data: { ...data, withNoteCount: 1 } }).withNote, 1);
});

test("D1 a ficha oferece a nota do acréscimo pago e explica o que não gera nota", () => {
  const wire = (id: string, totalAmount: string, invoiceBasis?: string) => ({ id, kind: "ADJUSTMENT", quantity: "1.00", unitAmount: totalAmount, totalAmount, settledAt: null, ...(invoiceBasis ? { invoiceBasis } : {}) });
  const statement = adaptStatement({
    processId: "p", currency: "BRL", total: "180.00", paidTotal: "180.00", balance: "0.00", subtotals: [], asOf: "2026-12-31T12:00:00.000Z",
    lines: [wire("pago", "30.00", "paid"), wire("compensado", "20.00", "none"), wire("aberto", "5.00", "unpaid"), wire("desconto", "-20.00", "none"), wire("antigo", "9.00")],
  });
  assert.ok(statement);
  const situations = (released: boolean) => buildNfseRows(statement.lines, [], released).map((line) => [line.chargeId, line.situation, line.issuable]);
  assert.deepEqual(situations(true), [["pago", "TO_ISSUE", true], ["compensado", "NONE", false], ["aberto", "WAITING", false], ["desconto", "NONE", false], ["antigo", "WAITING", false]]);
  assert.deepEqual(situations(false)[0], ["pago", "WAITING", false]);
  assert.match(buildNfseRows(statement.lines, [], true)[1]!.note!, /desconto do mesmo serviço compensou/);
});

test("F-01 a ficha mostra, antes de emitir, o valor pelo qual a nota sai", () => {
  const wire = (id: string, invoiceAmount?: string) => ({ id, kind: "ADDITIONAL", quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", settledAt: "2026-12-20T12:10:00.000Z", ...(invoiceAmount ? { invoiceAmount } : {}) });
  const statement = adaptStatement({
    processId: "p", currency: "BRL", total: "90.00", paidTotal: "90.00", balance: "0.00", subtotals: [], asOf: "2026-12-31T12:00:00.000Z",
    lines: [wire("desconto", "40.00"), wire("cheio"), wire("zerado", "0.00")],
  });
  assert.ok(statement);
  assert.equal(statement.lines[0]!.totalAmount, "50.00", "a guia segue com o valor lançado");
  const rows = buildNfseRows(statement.lines, [], true);
  assert.deepEqual(rows.map((line) => [line.amount, line.situation, line.issuable]), [["40.00", "TO_ISSUE", true], ["50.00", "TO_ISSUE", true], ["0.00", "NONE", false]]);
  assert.match(rows[2]!.note!, /desconto cobriu o valor inteiro/);
});
