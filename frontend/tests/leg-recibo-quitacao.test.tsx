import { fixtureMenuResponse } from "./helpers/fixture-menu";
// B-LEG-M03-04c — o recibo de quitação: cartão no painel, janela e folha impressa. Painel REAL com os provedores; só o fetch
// é dublê, no contrato de charge.dto.ts. Dados fictícios.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.TZ = "Asia/Tokyo"; // o navegador está noutro fuso: nenhuma data do recibo pode segui-lo
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { ReciboQuitacao } = await import("../src/modules/patios/release/components/ReciboQuitacao");
const { valorPorExtenso } = await import("../src/modules/patios/release/valor-por-extenso");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

const PID = "550e8400-e29b-41d4-a716-446655440000";
const OLD = "00000000-0000-4000-8000-00000000a001";
const NEW = "00000000-0000-4000-8000-00000000a002";
const LETTERHEAD = {
  logoAvailable: false, legalName: "EMPRESA FICTÍCIA LTDA.", street: "Avenida Exemplo", number: "100", district: "Centro", city: "Cidade Exemplo", state: "UF",
  phone: "0000000000", email: "contato@example.invalid", cnpj: "00000000000000", signatoryName: "EMPRESA FICTÍCIA LTDA.",
};
const V2 = {
  version: 2, id: OLD, processId: PID, titleId: "t1", entryId: "e1", originalAmount: "150.00", paidAmount: "150.00", paidAt: "2026-12-17T02:30:00.000Z",
  issuedAt: "2026-12-21T13:00:05.000Z", paymentMethod: "pix", accountId: "a1", currency: "BRL", partyName: "PESSOA FICTÍCIA",
  payer: { name: "PESSOA FICTÍCIA", documentType: "CPF", document: "00000000000" }, note: "Observação fictícia.", settledTotal: "420.00", letterhead: LETTERHEAD,
  entry: { date: "2019-03-04", time: "10:15", timezone: "America/Sao_Paulo" }, call: { origin: "ORIGEM FICTÍCIA", removalDocumentNumber: "000123" },
  vehicle: { type: "AUTOMÓVEL", plate: "TST0A00", brand: "MARCA", model: "MODELO", color: "PRATA", chassis: "TST00000000000000", renavam: "00000000001" },
  billingPeriod: { start: null, end: null },
  lines: [
    { chargeId: "c1", kind: "REMOVAL", kindLabel: "Remoção", refDate: null, description: "Remoção do veículo", quantity: "1.00", quantityCap: null, unitAmount: "110.10", amount: "110.10", billingMode: null, periodSeq: null },
    { chargeId: "c2", kind: "ADDITIONAL", kindLabel: "Adicional", refDate: null, description: null, quantity: "1.50", quantityCap: null, unitAmount: "26.60", amount: "39.90", billingMode: null, periodSeq: null },
  ],
  reversal: null,
};
const { letterhead: _l, issuedAt: _i, payer: _p, entry: _e, call: _c, vehicle: _v, billingPeriod: _b, ...common } = V2;
const V1 = { ...common, version: 1, lines: V2.lines.map(({ quantity: _q, quantityCap: _qc, unitAmount: _u, billingMode: _m, periodSeq: _s, ...line }) => line) };
const listItem = (id: string, extra: Record<string, unknown> = {}) => ({ id, paidAt: "2026-12-17T02:30:00.000Z", amount: "150.00", currency: "BRL", paymentMethod: "pix", reversedAt: null, ...extra });

const RELEASE = {
  id: "rel-1", processId: PID, kind: "STANDARD", status: "IN_PROGRESS", authorityApprovedAt: null, recipientName: null, transportMode: null, carrierPlate: null,
  releasedAt: null, repairDeadline: null, settledTotal: null, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
const PROCESS = {
  id: PID, vehiclePlate: "TST0A00", vehicleUnidentified: false, yardId: "yard-1", profileId: "profile-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento",
  enteredAt: "2026-12-19T10:00:00.000Z", frozenAt: null, originAuthority: "Órgão de Exemplo", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
const PREVIEW = { kind: "payment", amount: "150.00", currency: "BRL", chargeCount: 1, reversedDailyCount: 0, account: { id: "a1", name: "Conta do pátio" }, accountProblem: null, today: "2026-12-22", earliestPaidOn: "2026-12-20", cashSessionOpen: true };

type Server = { list: unknown; listStatus: number; receipt: unknown; receiptStatus: number; logoStatus: number; release: unknown; calls: string[] };
function serve(options: Partial<Server> = {}): Server {
  const server: Server = { list: [], listStatus: 200, receipt: V2, receiptStatus: 200, logoStatus: 200, release: RELEASE, calls: [], ...options };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const path = String(input).replace(/^.*\/api\/v1/, "").split("?")[0];
    server.calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path.endsWith("/settlement-receipts")) return server.listStatus === 200 ? json(200, { data: server.list }) : refuse(server.listStatus, "x");
    if (path.endsWith("/logo")) return server.logoStatus === 200 ? new Response(new Blob(["x"], { type: "image/png" }), { status: 200 }) : refuse(server.logoStatus, "x");
    if (/\/settlement-receipt\/[^/]+$/.test(path)) return server.receiptStatus === 200 ? json(200, { data: server.receipt }) : refuse(server.receiptStatus, "x");
    if (path.endsWith("/legacy-billed-period")) return json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } });
    if (path.endsWith("/settlement-preview")) return json(200, { data: PREVIEW });
    if (path.endsWith("/charges/settle")) {
      server.list = [listItem(NEW), ...(server.list as unknown[])];
      return json(200, { data: { settledTotal: "150.00", settledCount: 1, estornoCount: 0, chargeIds: ["c1"], replayed: false, settlement: { id: NEW, titleId: "t2", entryId: "e2", accountId: "a1", paymentMethod: "pix", amount: "150.00", currency: "BRL", paidAt: "2026-12-22T12:00:00.000Z" } } });
    }
    if (path.endsWith("/release")) return server.release ? json(200, { data: server.release, checks: [] }) : refuse(404, "release_not_found");
    if (path.endsWith("/parties") || path.endsWith("/insights")) return json(200, { data: [] });
    return refuse(404, "not_found");
  }) as typeof fetch;
  return server;
}

const RECEIPT_KEYS = ["impound:read", "screen:financial_receipt_detail"];
const container = () => dom.doc.body.appendChild(dom.doc.createElement("div"));
async function mount(node: React.ReactElement, permissions: readonly string[] = RECEIPT_KEYS) {
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: ["operator" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org", tenantStatus: "active", role: "operator", permissions, enabledModules: [], scope: "tenant" }));
  const host = container();
  const root = createRoot(host as never);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
  await settle();
  return { host, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(host); } };
}
const panel = (process: Record<string, unknown> = {}) => h(LiberacaoPanel, { process: { ...PROCESS, ...process } as never, statement: null, context: {}, onDone: () => undefined });
const rows = (host: MiniDomNode) => elements(host, (el) => (el.getAttribute("class") ?? "") === "recibos-linha");
const sheet = () => elements(dom.doc.body, (el) => el.hasAttribute("data-recibo-print-sheet"))[0];
const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).includes(label))[0];
const click = async (el: MiniDomElement) => { await act(async () => el.click()); await settle(); };
const receiptCalls = (server: Server) => server.calls.filter((call) => call.includes("settlement-receipt"));

async function openSheet(receipt: unknown, options: Partial<Server> = {}) {
  const server = serve({ receipt, ...options });
  const view = await mount(h(ReciboQuitacao, { processId: PID, receiptId: OLD, context: {}, onClose: () => undefined }));
  return { server, ...view };
}
const field = (label: string) => elements(sheet(), (el) => el.localName === "div" && text(el).startsWith(`${label}:`) && el.childNodes.length === 2).map((el) => text(el.childNodes[1]))[0];
const headers = () => elements(sheet(), (el) => el.localName === "th").map(text);

test("T-44 sem cada uma das duas permissoes: nenhum cartao e nenhuma chamada", async () => {
  for (const missing of RECEIPT_KEYS) {
    const server = serve({ list: [listItem(OLD)] });
    const view = await mount(panel(), [...RECEIPT_KEYS, "release:process", "charging:read"].filter((key) => key !== missing));
    assert.equal(text(view.host).includes("Recibos de quitação"), false, missing);
    assert.deepEqual(receiptCalls(server), [], missing);
    await view.unmount();
  }
});

test("T-44 sem recibo o cartao nao aparece; com recibo aparece em andamento e depois de concluida", async () => {
  serve({ list: [] });
  let view = await mount(panel());
  assert.equal(text(view.host).includes("Recibos de quitação"), false);
  await view.unmount();
  for (const [process, release] of [[{}, RELEASE], [{ status: "RELEASED" }, { ...RELEASE, status: "COMPLETED", releasedAt: "2026-12-22T10:00:00.000Z" }]] as const) {
    const server = serve({ list: [listItem(OLD)], release });
    view = await mount(panel(process));
    assert.equal(rows(view.host).length, 1);
    // 02:30Z de 17/12 ainda é 16/12 no pátio, embora já seja 17/12 no navegador.
    assert.equal(text(rows(view.host)[0]).replace(/\s/g, " "), "16/12/2026PixR$ 150,00");
    await click(rows(view.host)[0]);
    assert.ok(sheet(), "a linha abre a folha");
    assert.ok(server.calls.includes(`GET /impound-processes/${PID}/settlement-receipt/${OLD}`));
    await view.unmount();
  }
});

test("T-44 leitura que falha e dita como falha e se tenta de novo; recusa some", async () => {
  const server = serve({ listStatus: 503, list: [listItem(OLD)] });
  let view = await mount(panel());
  assert.match(text(view.host), /Não foi possível ler os recibos/);
  server.listStatus = 200;
  await click(button(view.host, "Tentar de novo"));
  assert.equal(rows(view.host).length, 1);
  assert.doesNotMatch(text(view.host), /Não foi possível ler os recibos/);
  await view.unmount();
  serve({ listStatus: 403 });
  view = await mount(panel());
  assert.doesNotMatch(text(view.host), /recibos/i);
  await view.unmount();
  serve({ list: [{ id: OLD, paidAt: "2026-12-17T02:30:00.000Z", amount: "150.00", currency: "BRL", paymentMethod: "pix" }] });
  view = await mount(panel());
  assert.match(text(view.host), /Não foi possível ler os recibos/, "sem a marca do estorno a tela não afirma que o recibo vale");
  await view.unmount();
});

test("T-44 depois de quitar, a lista e relida e o recibo novo fica no topo", async () => {
  const server = serve({ list: [listItem(OLD, { amount: "99.00" })] });
  const view = await mount(panel(), [...RECEIPT_KEYS, "charging:read", "charging:settle", "screen:impound_settlement"]);
  try {
    await click(elements(view.host, (el) => el.getAttribute("aria-label") === "Registrar quitação" && el.localName === "button")[0]);
    const radio = elements(dom.doc.body, (el) => el.localName === "input" && propsOf(el).name === "meio" && propsOf(el).value === "counter_received")[0];
    assert.ok(radio, text(dom.doc.body));
    await act(async () => (propsOf(radio).onChange as () => void)());
    const form = elements(dom.doc.body, (el) => el.localName === "form")[0];
    await act(async () => void (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {}, currentTarget: form }));
    await settle();
    assert.ok(server.calls.includes(`POST /impound-processes/${PID}/charges/settle`), "a quitação foi enviada");
    assert.deepEqual(rows(view.host).map((row) => text(row).replace(/\s/g, " ")), ["16/12/2026PixR$ 150,00", "16/12/2026PixR$ 99,00"]);
  } finally {
    await view.unmount();
  }
});

test("T-45 a folha mostra o valor deste ato, em numero e por extenso, e nunca a soma do processo", async () => {
  const view = await openSheet(V2);
  const page = text(sheet()).replace(/\s/g, " ");
  assert.ok(page.includes("Valor Recebido R$ 150,00"));
  assert.ok(page.includes("Recebemos de PESSOA FICTÍCIA a importância de R$ 150,00 (cento e cinquenta reais), referente aos itens acima discriminados, pelo que damos plena e geral quitação."));
  assert.equal(page.includes("420"), false);
  assert.equal(text(dom.doc.body).includes("420"), false, "nem fora da folha");
  await view.unmount();
});

test("T-45 linhas como vieram do servidor; colunas condicionais entram e saem", async () => {
  let view = await openSheet(V2);
  const cells = () => elements(sheet(), (el) => el.localName === "tr").slice(1).map((row) => row.childNodes.map((cell) => text(cell).replace(/\s/g, " ")));
  assert.deepEqual(headers(), ["Item", "Tipo de Cobrança", "Quantidade", "Valor Unit.", "Valor Total"]);
  assert.deepEqual(cells(), [["Remoção do veículo", "Remoção", "1", "R$ 110,10", "R$ 110,10"], ["Adicional", "Adicional", "1,5", "R$ 26,60", "R$ 39,90"]]);
  await view.unmount();
  view = await openSheet({ ...V2, billingPeriod: { start: "2026-12-10", end: "2026-12-11" }, lines: [{ ...V2.lines[0], quantityCap: "180", refDate: "2026-12-10" }, V2.lines[1]] });
  assert.deepEqual(headers(), ["Item", "Tipo de Cobrança", "Quantidade", "Quant. Máx.", "Valor Unit.", "Valor Total", "Período de Cobrança"]);
  assert.deepEqual(cells()[0].slice(3), ["180", "R$ 110,10", "R$ 110,10", "10/12/2026"]);
  assert.deepEqual(cells()[1].slice(3), ["", "R$ 26,60", "R$ 39,90", ""]);
  await view.unmount();
});

test("T-46 valor por extenso", () => {
  const cases: Record<string, string | null> = {
    "0.00": "zero reais",
    "0.01": "um centavo",
    "0.50": "cinquenta centavos",
    "1.00": "um real",
    "1.01": "um real e um centavo",
    "16.17": "dezesseis reais e dezessete centavos",
    "21.00": "vinte e um reais",
    "100.00": "cem reais",
    "101.10": "cento e um reais e dez centavos",
    "1000.00": "mil reais",
    "1001.00": "mil e um reais",
    "1100.00": "mil e cem reais",
    "1234.56": "mil duzentos e trinta e quatro reais e cinquenta e seis centavos",
    "21030.00": "vinte e um mil e trinta reais",
    "1000000.00": "um milhão de reais",
    "2000000.00": "dois milhões de reais",
    "2000001.00": "dois milhões e um reais",
    "2500000.00": "dois milhões e quinhentos mil reais",
    "1000000000.00": "um bilhão de reais",
    "9007199254740.93": "nove trilhões sete bilhões cento e noventa e nove milhões duzentos e cinquenta e quatro mil setecentos e quarenta reais e noventa e três centavos",
    "12.5": null,
    "1,00": null,
    "-1.00": null,
  };
  for (const [amount, words] of Object.entries(cases)) assert.equal(valorPorExtenso(amount), words, amount);
});

test("T-16e a entrada e a gravada no recibo, e as datas seguem o patio e nao o navegador", async () => {
  let view = await openSheet(V2);
  assert.equal(field("Entrada"), "04/03/2019");
  assert.equal(field("Hora"), "10:15");
  const page = text(sheet());
  assert.equal(page.includes("2026-12-21"), false);
  assert.equal(page.includes("Emitido em 21/12/2026 10:00:05"), true, "emissão no fuso do pátio");
  assert.equal(page.includes("Data do Recebimento 16/12/2026"), true, "recebimento no fuso do pátio");
  await view.unmount();
  // Manaus está uma hora atrás de São Paulo: 03:30Z ainda é o dia 16 lá, e já é 17 em São Paulo.
  view = await openSheet({ ...V2, paidAt: "2026-12-17T03:30:00.000Z", entry: { ...V2.entry, timezone: "America/Manaus" } });
  assert.equal(text(sheet()).includes("Data do Recebimento 16/12/2026"), true, "Manaus");
  await view.unmount();
});

test("T-17 sem filial e recibo antigo saem sem timbre, sem CNPJ e sem erro", async () => {
  const empty = Object.fromEntries(Object.keys(LETTERHEAD).map((key) => [key, key === "logoAvailable" ? false : null]));
  for (const receipt of [{ ...V2, letterhead: empty }, V1]) {
    const view = await openSheet(receipt);
    assert.equal(elements(sheet(), (el) => el.hasAttribute("data-recibo-timbre")).length, 0);
    assert.equal(text(sheet()).includes("CNPJ: "), false);
    assert.ok(text(sheet()).replace(/\s/g, " ").includes("Valor Recebido R$ 150,00"));
    await view.unmount();
  }
  const view = await openSheet(V1);
  for (const label of ["Entrada", "Hora", "Origem", "DRV", "Placa", "CPF/CNPJ"]) assert.equal(field(label), "", `${label} em branco`);
  assert.equal(view.server.calls.some((call) => call.endsWith("/logo")), false);
  await view.unmount();
  const full = await openSheet(V2);
  assert.ok(text(sheet()).includes("CNPJ: 00.000.000/0000-00"));
  await full.unmount();
});

test("T-18 a folha tem os textos do molde, na ordem, e nenhum termo tecnico", async () => {
  const view = await openSheet(V2);
  const page = text(sheet());
  let from = 0;
  for (const part of ["Emitido em", "EMPRESA FICTÍCIA LTDA.", "CNPJ:", "Endereço: Avenida Exemplo, 100", "Bairro: Centro", "Cidade: Cidade Exemplo - UF", "Telefone: (00) 0000-0000", "E-mail:", "RECIBO", "Dados do Veículo", "Entrada:", "Hora:", "Origem:", "DRV:", "Tipo:", "Placa:", "Marca:", "Modelo:", "Cor:", "Chassi:", "Renavam:", "Proprietário:PESSOA FICTÍCIA", "CPF/CNPJ:000.000.000-00", "Item", "Observações:", "Valor Recebido", "Data do Recebimento", "Recebemos de", "EMPRESA FICTÍCIA LTDA."]) {
    const at = page.indexOf(part, from);
    assert.ok(at >= from, `"${part}" na ordem do molde`);
    from = at + part.length;
  }
  assert.doesNotMatch(page, /tenant|REMOVAL|ADDITIONAL|undefined|null|NaN|c1|pix/);
  // Texto corrido justificado e folha branca com as cores do molde, sempre por variável.
  const css = readFileSync(new URL("../src/modules/patios/release/components/ReciboQuitacao.tsx", import.meta.url), "utf8");
  assert.match(css, /\.recibo-declaracao \{[^}]*text-align: justify/);
  assert.match(css, /\.recibo-observacao \{[^}]*text-align: justify/);
  await view.unmount();
});

test("T-18 recibo estornado sai com a faixa, na lista e na folha", async () => {
  const view = await openSheet({ ...V2, reversal: { reversedAt: "2026-12-18T13:00:00.000Z", reversedByName: "Pessoa", reason: "Motivo interno" } });
  assert.ok(text(sheet()).includes("RECIBO ESTORNADO em 18/12/2026. Sem validade como comprovante de pagamento."));
  assert.equal(text(dom.doc.body).includes("Motivo interno"), false, "o motivo não vai para o recibo");
  await view.unmount();
  serve({ list: [listItem(OLD, { reversedAt: "2026-12-18T13:00:00.000Z" })] });
  const listed = await mount(panel());
  assert.ok(text(rows(listed.host)[0]).includes("Estornado"));
  await listed.unmount();
});

test("a janela so imprime com o logotipo decidido, e a falha dele nao impede", async () => {
  const printed: number[] = [];
  (dom.win as unknown as { print: () => void }).print = () => void printed.push(1);
  const view = await openSheet({ ...V2, letterhead: { ...LETTERHEAD, logoAvailable: true } }, { logoStatus: 500 });
  assert.match(text(dom.doc.body), /O logotipo não carregou/);
  const print = button(dom.doc.body, "Imprimir");
  assert.equal(propsOf(print).disabled, false);
  await click(print);
  assert.equal(printed.length, 1);
  await view.unmount();
});

test("recibo recusado, inexistente, incompleto ou de outro ato nunca vira folha", async () => {
  for (const [options, expected] of [
    [{ receiptStatus: 403 }, /Acesso não permitido/],
    [{ receiptStatus: 404 }, /Recibo não encontrado/],
    [{ receiptStatus: 500 }, /Não foi possível abrir o recibo/],
    [{ receipt: { ...V2, paidAmount: "150" } }, /Não foi possível abrir o recibo/],
    [{ receipt: { ...V2, paidAmount: undefined } }, /Não foi possível abrir o recibo/],
    [{ receipt: { ...V2, reversal: undefined } }, /Não foi possível abrir o recibo/],
    [{ receipt: { ...V2, id: NEW } }, /Não foi possível abrir o recibo/],
  ] as const) {
    const view = await openSheet(V2, options);
    assert.match(text(dom.doc.body), expected);
    assert.equal(sheet(), undefined);
    await view.unmount();
  }
  const view = await openSheet(V2, { receiptStatus: 500 });
  view.server.receiptStatus = 200;
  await click(button(dom.doc.body, "Tentar de novo"));
  assert.ok(sheet());
  await view.unmount();
});

test("T-15b nem o painel nem o recibo levam ao acervo do sistema antigo", async () => {
  serve({ list: [listItem(OLD)] });
  const view = await mount(panel(), [...RECEIPT_KEYS, "impound:transition", "release:process", "release:approve", "charging:read", "charging:settle", "screen:impound_settlement", "legacy_archive:read", "legacy_archive:read_financial"]);
  await click(rows(view.host)[0]);
  assert.ok(sheet());
  assert.deepEqual(elements(dom.doc.body, (el) => el.localName === "a" && (el.getAttribute("href") ?? "").includes("/legacy-archive")), []);
  await view.unmount();
});
