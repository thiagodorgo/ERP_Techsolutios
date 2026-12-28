// B-LEG-M03-08c — T-10: estornar a quitação pela janela do recibo. Painel REAL com os provedores; só o fetch é dublê, no
// contrato de charge.controller.ts (`POST …/settlement-receipt/:id/reverse`). Dados fictícios.
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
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
const { settlementReversalPlace, settlementReversalRefusalMessage } = await import("../src/modules/patios/release/release.adapter");
const { financeErrorMessage } = await import("../src/modules/finance/entries/finance-errors");
const { ApiError } = await import("../src/services/api/client");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

const PID = "550e8400-e29b-41d4-a716-446655440000";
const RID = "00000000-0000-4000-8000-00000000a001";
const REVERSED_AT = "2026-12-22T13:42:00.000Z";
const RECEIPT = {
  version: 1, id: RID, processId: PID, titleId: "t1", entryId: "e1", originalAmount: "150.00", paidAmount: "150.00", paidAt: "2026-12-17T15:00:00.000Z",
  paymentMethod: "cash", accountId: "a1", currency: "BRL", partyName: "PESSOA FICTÍCIA", note: null, settledTotal: "150.00",
  lines: [{ chargeId: "c1", kind: "REMOVAL", kindLabel: "Remoção", refDate: null, description: "Remoção do veículo", amount: "150.00" }], reversal: null,
};
const REVERSAL = { reversedAt: REVERSED_AT, reversedByName: "Pessoa", reason: "Motivo interno" };
const RELEASE = {
  id: "rel-1", processId: PID, kind: "STANDARD", status: "IN_PROGRESS", authorityApprovedAt: null, recipientName: null, transportMode: null, carrierPlate: null,
  releasedAt: null, repairDeadline: null, settledTotal: null, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
const PROCESS = {
  id: PID, vehiclePlate: "TST0A00", vehicleUnidentified: false, yardId: "yard-1", profileId: "profile-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento",
  enteredAt: "2026-12-19T10:00:00.000Z", frozenAt: null, originAuthority: "Órgão de Exemplo", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};

type Answer = () => Response | Promise<Response>;
type Server = { receipt: Record<string, unknown>; receiptStatus: number; reverse: Answer; calls: string[]; bodies: Record<string, unknown>[] };
function serve(options: Partial<Server> = {}): Server {
  const server: Server = {
    receipt: RECEIPT, receiptStatus: 200, calls: [], bodies: [],
    reverse: () => {
      server.receipt = { ...server.receipt, reversal: REVERSAL };
      return json(201, { data: { id: "r1", settlementId: RID, reversedAt: REVERSED_AT, reversedByName: "Pessoa", reason: "x", amount: "150.00", currency: "BRL", reopenedChargeCount: 1, replayed: false } });
    },
    ...options,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").split("?")[0];
    server.calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path.endsWith("/reverse")) {
      server.bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return server.reverse();
    }
    const reversedAt = server.receipt.reversal ? REVERSED_AT : null;
    if (path.endsWith("/settlement-receipts")) return json(200, { data: [{ id: RID, paidAt: RECEIPT.paidAt, amount: "150.00", currency: "BRL", paymentMethod: "cash", reversedAt }] });
    if (/\/settlement-receipt\/[^/]+$/.test(path)) return server.receiptStatus === 200 ? json(200, { data: server.receipt }) : refuse(server.receiptStatus, "x");
    if (path.endsWith("/legacy-billed-period")) return json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } });
    if (path.endsWith("/release")) return json(200, { data: RELEASE, checks: [] });
    if (path.endsWith("/parties") || path.endsWith("/insights")) return json(200, { data: [] });
    return refuse(404, "not_found");
  }) as typeof fetch;
  return server;
}

const REVERSE_KEYS = ["charging:reverse_settlement", "screen:impound_settlement"];
const KEYS = ["impound:read", "screen:financial_receipt_detail", ...REVERSE_KEYS];
async function open(options: { readonly permissions?: readonly string[]; readonly status?: string; readonly role?: string } = {}) {
  const permissions = options.permissions ?? KEYS;
  const role = options.role ?? "operator";
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: [role as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org", tenantStatus: "active", role, permissions, enabledModules: [], scope: "tenant" }));
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as never);
  const done = { count: 0 };
  const panel = h(LiberacaoPanel, { process: { ...PROCESS, status: options.status ?? PROCESS.status } as never, statement: null, context: {}, onDone: () => void (done.count += 1) });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  await click(elements(host, (el) => (el.getAttribute("class") ?? "") === "recibos-linha")[0]!);
  return { host, done, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(host); } };
}
const click = async (el: MiniDomElement) => { await act(async () => el.click()); await settle(); };
const page = () => text(dom.doc.body).replace(/\s/g, " ");
const button = (label: string, root: MiniDomNode = dom.doc.body) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const dialog = () => elements(dom.doc.body, (el) => el.localName === "form" && el.getAttribute("aria-label") === "Estornar quitação")[0];
const sheet = () => elements(dom.doc.body, (el) => el.hasAttribute("data-recibo-print-sheet"))[0];
const field = () => elements(dialog()!, (el) => el.localName === "textarea")[0]!;
const write = (value: string) => act(async () => (propsOf(field()).onChange as (event: unknown) => void)({ target: { value } }));
const submit = () => { (propsOf(dialog()!).onSubmit as (event: unknown) => void)({ preventDefault() {} }); };
const send = async () => { await act(async () => submit()); await settle(); };
const startReversal = async (reason?: string) => { await click(button("Estornar quitação")!); if (reason !== undefined) await write(reason); };
const count = (server: Server, call: string) => server.calls.filter((item) => item === call).length;
const RECEIPT_CALL = `GET /impound-processes/${PID}/settlement-receipt/${RID}`;
const REVERSE_CALL = `POST /impound-processes/${PID}/settlement-receipt/${RID}/reverse`;

test("T-10 o botao so aparece com as duas chaves, recibo vigente e veiculo no patio", async () => {
  serve();
  let view = await open();
  assert.ok(button("Estornar quitação"), "com as duas chaves");
  await view.unmount();
  for (const missing of REVERSE_KEYS) {
    // O papel de plataforma não abre atalho: o servidor recusa quem não tem as duas chaves na sessão.
    for (const role of ["operator", "Super Admin"]) {
      view = await open({ permissions: KEYS.filter((key) => key !== missing), role });
      assert.ok(sheet(), "o recibo continua abrindo");
      assert.equal(Boolean(button("Estornar quitação")), false, `${role} sem ${missing}`);
      assert.doesNotMatch(page(), /já saiu do pátio/);
      await view.unmount();
    }
  }
  serve({ receipt: { ...RECEIPT, reversal: REVERSAL } });
  view = await open();
  assert.equal(Boolean(button("Estornar quitação")), false, "recibo já estornado");
  assert.match(page(), /RECIBO ESTORNADO/);
  await view.unmount();
});

test("T-10 veiculo que ja saiu: aviso no lugar do botao; pagamento pela internet: outro aviso", async () => {
  for (const status of ["RELEASED", "RELEASED_FOR_REPAIR"]) {
    serve();
    const view = await open({ status });
    assert.equal(Boolean(button("Estornar quitação")), false, status);
    assert.match(page(), /Este veículo já saiu do pátio/, status);
    await view.unmount();
  }
  serve({ receipt: { ...RECEIPT, version: 2, origin: "online" } });
  const view = await open();
  assert.equal(Boolean(button("Estornar quitação")), false);
  assert.match(page(), /pago pela internet/);
  await view.unmount();
  // Lista do que pode, nunca do que não pode: situação nova nasce sem botão.
  for (const status of ["RECEPTION", "ACTIVE_CUSTODY", "JUDICIAL_HOLD", "RELEASE_IN_PROGRESS", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"]) assert.equal(settlementReversalPlace(status), "in_yard", status);
  for (const status of ["RELEASED", "RELEASED_FOR_REPAIR", "RELEASED_BY_COURT", "TRANSFERRED_OUT"]) assert.equal(settlementReversalPlace(status), "left", status);
  for (const status of ["AUCTIONED", "AUCTION_CLOSED", "CLOSED", "CANCELLED", "IN_REMOVAL", "SITUACAO_NOVA"]) assert.equal(settlementReversalPlace(status), "blocked", status);
});

test("T-10 a janela mostra os dados e o que vai acontecer; sem motivo nada e enviado", async () => {
  const server = serve();
  const view = await open();
  await startReversal();
  for (const part of ["R$ 150,00", "17/12/2026", "Dinheiro", "PESSOA FICTÍCIA", "O que vai acontecer", "As cobranças deste recibo voltam a ficar em aberto.", "O veículo não poderá sair até uma nova quitação.", "O recibo continua guardado, marcado como estornado.", "devolva-o a quem pagou"]) {
    assert.ok(text(dialog()!).replace(/\s/g, " ").includes(part), part);
  }
  for (const reason of ["", "   ", "ab "]) {
    await write(reason);
    await send();
    assert.equal(count(server, REVERSE_CALL), 0, JSON.stringify(reason));
    assert.match(page(), /Escreva o motivo/);
  }
  await click(button("Cancelar")!);
  assert.equal(dialog(), undefined);
  assert.ok(sheet(), "volta ao recibo");
  assert.equal(count(server, RECEIPT_CALL), 1, "cancelar não relê nada");
  await view.unmount();
  serve({ receipt: { ...RECEIPT, paymentMethod: "pix" } });
  const pix = await open();
  await startReversal();
  assert.doesNotMatch(text(dialog()!), /devolva-o a quem pagou/, "a devolução em mãos é só do dinheiro");
  await pix.unmount();
});

test("T-10 clique duplo envia uma vez; depois do sucesso rele recibo, lista, liberacao e debitos", async () => {
  let answer: (() => void) | null = null;
  const server = serve();
  const reverse = server.reverse;
  server.reverse = () => new Promise<Response>((resolve) => { answer = () => resolve(reverse() as Response); });
  const view = await open();
  await startReversal("  Quitação lançada no veículo errado.  ");
  await act(async () => { submit(); submit(); });
  await act(async () => submit());
  assert.equal(count(server, REVERSE_CALL), 1);
  assert.ok(button("Estornando…"));
  assert.equal(propsOf(button("Estornando…")!).disabled, true);
  assert.doesNotMatch(page(), /Quitação estornada/, "nada muda antes da resposta");
  const before = { list: count(server, `GET /impound-processes/${PID}/settlement-receipts`), release: count(server, `GET /impound-processes/${PID}/release`), done: view.done.count };
  await act(async () => answer!());
  await settle();
  assert.deepEqual(Object.keys(server.bodies[0]!).sort(), ["client_action_id", "reason"]);
  assert.equal(server.bodies[0]!.reason, "Quitação lançada no veículo errado.");
  assert.match(String(server.bodies[0]!.client_action_id), /^[0-9a-f-]{36}$/);
  assert.equal(dialog(), undefined);
  assert.match(page(), /Quitação estornada/);
  assert.match(page(), /As cobranças voltaram a ficar em aberto/);
  assert.match(text(sheet()!), /RECIBO ESTORNADO em 22\/12\/2026/);
  assert.equal(Boolean(button("Estornar quitação")), false);
  assert.doesNotMatch(page(), /Motivo interno/, "o motivo não vai para o recibo");
  assert.equal(count(server, RECEIPT_CALL), 2, "recibo relido");
  assert.equal(count(server, `GET /impound-processes/${PID}/settlement-receipts`), before.list + 1);
  assert.equal(count(server, `GET /impound-processes/${PID}/release`), before.release + 1);
  assert.equal(view.done.count, before.done + 1, "a ficha relê o processo e os débitos");
  assert.match(text(view.host), /Estornado/);
  await view.unmount();
});

test("T-10 releitura que falha nao diz que o ato falhou, e o recibo segue marcado", async () => {
  const server = serve();
  const reverse = server.reverse;
  server.reverse = () => { server.receiptStatus = 503; return reverse(); };
  const view = await open();
  await startReversal("Quitação lançada no veículo errado.");
  await send();
  assert.match(page(), /Quitação estornada/);
  assert.match(text(sheet()!), /RECIBO ESTORNADO em 22\/12\/2026/);
  assert.match(page(), /A quitação foi estornada\. Só não foi possível reler o recibo/);
  assert.doesNotMatch(page(), /não foi estornada|Não foi possível abrir/);
  server.receiptStatus = 200;
  await click(button("Tentar de novo")!);
  assert.doesNotMatch(page(), /Só não foi possível reler/);
  assert.match(text(sheet()!), /RECIBO ESTORNADO/);
  await view.unmount();
});

test("T-10 sem resposta: nao afirma nada, repete o MESMO pedido, e fechar rele o recibo", async () => {
  const server = serve();
  const reverse = server.reverse;
  server.reverse = () => refuse(503, "x");
  let view = await open();
  await startReversal("Quitação lançada no veículo errado.");
  await send();
  assert.match(page(), /Ainda sem confirmação/);
  assert.doesNotMatch(page(), /Quitação estornada|nada foi estornado/i);
  assert.equal(propsOf(field()).disabled, true, "o motivo enviado não muda");
  // Sessão vencida depois de um envio sem resposta não prova que o primeiro não entrou.
  server.reverse = () => refuse(403, "forbidden");
  await send();
  assert.match(page(), /Ainda sem confirmação/);
  server.reverse = reverse;
  await send();
  assert.equal(server.bodies.length, 3);
  assert.deepEqual(server.bodies[2], server.bodies[0]);
  assert.match(page(), /Quitação estornada/);
  await view.unmount();

  const late = serve({ reverse: () => { late.receipt = { ...RECEIPT, reversal: REVERSAL }; throw new TypeError("rede"); } });
  view = await open();
  await startReversal("Quitação lançada no veículo errado.");
  await send();
  await click(button("Conferir o recibo")!);
  assert.equal(count(late, RECEIPT_CALL), 2);
  assert.match(text(sheet()!), /RECIBO ESTORNADO/, "o recibo diz o que vale");
  await view.unmount();
});

test("T-10 recusas em portugues, distintas e sem codigo; a ja estornada rele o recibo", async () => {
  const generic = settlementReversalRefusalMessage("motivo_desconhecido", 409);
  const reasons = ["period_closed", "entry_reconciled", "fiscal_rito_required", "settlement_already_reversed", "settlement_title_changed", "settlement_state_changed", "reversal_needs_daily_review", "reversal_not_allowed", "online_settlement_refund_required", "duplicate_action", "ledger_conflict_retry", "cash_session_required", "cash_session_closed", "cash_drawer_insufficient", "settlement_not_found", "yard_transfer_in_transit"];
  const messages = reasons.map((reason) => settlementReversalRefusalMessage(reason, 409));
  assert.equal(new Set([...messages, generic]).size, reasons.length + 1, "frases distintas");
  for (const message of [...messages, generic, settlementReversalRefusalMessage(null, 403)]) assert.doesNotMatch(message, /[a-z]_[a-z]|settlement|tenant|\b4\d\d\b/i);

  let server = serve({ reverse: () => refuse(422, "period_closed") });
  let view = await open();
  await startReversal("Quitação lançada no veículo errado.");
  await send();
  assert.match(page(), /está fechado\. Peça ao Financeiro para reabri-lo/);
  assert.ok(dialog(), "a janela fica aberta com o motivo digitado");
  assert.equal(propsOf(field()).value, "Quitação lançada no veículo errado.");
  assert.equal(propsOf(field()).disabled, false);
  await view.unmount();

  server = serve({ reverse: () => { server.receipt = { ...RECEIPT, reversal: REVERSAL }; return refuse(409, "settlement_already_reversed"); } });
  view = await open();
  await startReversal("Quitação lançada no veículo errado.");
  await send();
  assert.equal(dialog(), undefined);
  assert.match(page(), /Esta quitação já foi estornada/);
  assert.match(text(sheet()!), /RECIBO ESTORNADO/);
  await view.unmount();

  // Já estornada e o recibo não volta: a folha sem a marca nunca reaparece.
  server = serve({ reverse: () => { server.receiptStatus = 503; return refuse(409, "settlement_already_reversed"); } });
  view = await open();
  await startReversal("Quitação lançada no veículo errado.");
  await send();
  assert.match(page(), /Esta quitação já foi estornada/);
  assert.equal(sheet(), undefined);
  await view.unmount();
});

test("T-10 o Financeiro aponta o caminho certo", () => {
  const message = financeErrorMessage(new ApiError(422, "x", "FINANCIAL_ENTRY_UNPROCESSABLE", "yard_settlement_entry_immutable"));
  assert.match(message, /abra o processo do veículo, clique no recibo e use “Estornar quitação”/);
  assert.match(message, /não libere a saída do veículo/);
});
