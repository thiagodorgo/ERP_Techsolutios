import { fixtureMenuResponse } from "./helpers/fixture-menu";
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
type Spot = { id: string; areaId: string; code: string; covered: boolean; vehicleClass: string; status: string; currentProcessId: string | null };
const spot = (id: string, code: string, status = "FREE"): Spot => ({ id, areaId: "area-1", code, covered: false, vehicleClass: "CAR", status, currentProcessId: null });
const SPOT_A = "00000000-0000-4000-8000-0000000000a1";
const SPOT_B = "00000000-0000-4000-8000-0000000000b2";
type Server = { receipt: Record<string, unknown>; receiptStatus: number; spots: Spot[]; spotsStatus: number; reverse: Answer; calls: string[]; bodies: Record<string, unknown>[] };
function serve(options: Partial<Server> = {}): Server {
  const server: Server = {
    receipt: RECEIPT, receiptStatus: 200, spots: [spot(SPOT_A, "A1"), spot(SPOT_B, "B2"), spot("s-3", "C3", "OCCUPIED"), spot("s-4", "D4", "BLOCKED")], spotsStatus: 200, calls: [], bodies: [],
    reverse: () => {
      server.receipt = { ...server.receipt, reversal: REVERSAL };
      return json(201, { data: { id: "r1", settlementId: RID, reversedAt: REVERSED_AT, reversedByName: "Pessoa", reason: "x", amount: "150.00", currency: "BRL", reopenedChargeCount: 1, replayed: false } });
    },
    ...options,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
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
    if (path === "/yards/yard-1/occupancy") return refuse(403, "permission_required");
    if (path === `/impound-processes/${PID}/settlement-receipt/${RID}/reverse/spots`) {
      return server.spotsStatus === 200
        ? json(200, { data: server.spots.filter(({ status }) => status === "FREE").map(({ id, code }) => ({ id, label: code })) })
        : refuse(server.spotsStatus, "x");
    }
    if (path.endsWith("/parties") || path.endsWith("/insights")) return json(200, { data: [] });
    return refuse(404, "not_found");
  }) as typeof fetch;
  return server;
}

const REVERSE_KEYS = ["charging:reverse_settlement", "screen:impound_settlement"];
const KEYS = ["impound:read", "screen:financial_receipt_detail", ...REVERSE_KEYS];
async function open(options: { readonly permissions?: readonly string[]; readonly status?: string; readonly role?: string; readonly yardId?: string | null; readonly statusOnReread?: string } = {}) {
  const permissions = options.permissions ?? KEYS;
  const role = options.role ?? "operator";
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: [role as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org", tenantStatus: "active", role, permissions, enabledModules: [], scope: "tenant" }));
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as never);
  const done = { count: 0 };
  const reread: { status: (status: string) => void } = { status: () => undefined };
  // A ficha relê o processo quando o painel pede: `statusOnReread` é o que o servidor passa a responder.
  const Ficha = () => {
    const [status, setStatus] = React.useState(options.status ?? PROCESS.status);
    reread.status = setStatus;
    const process = { ...PROCESS, status, yardId: options.yardId === undefined ? PROCESS.yardId : options.yardId };
    return h(LiberacaoPanel, { process: process as never, statement: null, context: {}, onDone: () => { done.count += 1; if (options.statusOnReread) setStatus(options.statusOnReread); } });
  };
  const panel = h(Ficha);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  await click(elements(host, (el) => (el.getAttribute("class") ?? "") === "recibos-linha")[0]!);
  return { host, done, reread: (status: string) => act(async () => reread.status(status)), unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(host); } };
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

test("T-10 saida que o servidor nao desfaz: aviso no lugar do botao; pagamento pela internet: outro aviso", async () => {
  for (const status of ["RELEASED_FOR_REPAIR", "RELEASED_BY_COURT", "TRANSFERRED_OUT"]) {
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
  assert.equal(settlementReversalPlace("RELEASED"), "released"); // só esta saída o servidor deixa estornar com a pergunta
  for (const status of ["RELEASED_FOR_REPAIR", "RELEASED_BY_COURT", "TRANSFERRED_OUT"]) assert.equal(settlementReversalPlace(status), "left", status);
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
  const reasons = ["period_closed", "entry_reconciled", "fiscal_rito_required", "settlement_already_reversed", "settlement_title_changed", "settlement_state_changed", "reversal_needs_daily_review", "reversal_not_allowed", "online_settlement_refund_required", "duplicate_action", "ledger_conflict_retry", "cash_session_required", "cash_session_closed", "cash_drawer_insufficient", "settlement_not_found", "yard_transfer_in_transit", "spot_not_available", "reversal_return_in_progress"];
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

// ── Decisão do dono de 22/12: quitação errada descoberta depois da saída. Quem estorna diz onde o veículo está. ──
const OUTSIDE = "OUTSIDE";
const IN_YARD = "IN_YARD";
const YARD_CALL = `GET /impound-processes/${PID}/settlement-receipt/${RID}/reverse/spots`;
const WHY = "Quitação lançada no veículo errado.";
const radios = () => elements(dialog()!, (el) => el.localName === "input" && propsOf(el).type === "radio");
const radio = (value: string) => radios().find((el) => propsOf(el).value === value)!;
const spotField = () => elements(dialog()!, (el) => el.localName === "select")[0];
const choose = async (value: string) => { await act(async () => (propsOf(radio(value)).onChange as () => void)()); await settle(); };
const pickSpot = (value: string) => act(async () => (propsOf(spotField()!).onChange as (event: unknown) => void)({ target: { value } }));
const said = () => text(dialog()!).replace(/\s/g, " ");
const confirmButton = () => elements(dialog()!, (el) => el.localName === "button" && propsOf(el).type === "submit")[0]!;

test("08c local: veiculo no patio nao pergunta nada e o corpo segue so com motivo", async () => {
  const server = serve();
  const view = await open();
  await startReversal(WHY);
  assert.equal(radios().length, 0);
  await send();
  assert.deepEqual(Object.keys(server.bodies[0]!).sort(), ["client_action_id", "reason"]);
  assert.equal(count(server, YARD_CALL), 0);
  await view.unmount();
});

test("08c local: depois da saida a escolha nasce vazia, e obrigatoria, e cada opcao diz o seu efeito", async () => {
  const server = serve();
  const view = await open({ status: "RELEASED" });
  assert.doesNotMatch(page(), /ainda não é possível estornar/i);
  await startReversal(WHY);
  assert.match(said(), /Onde está o veículo\?/);
  assert.deepEqual(radios().map((el) => propsOf(el).value), [IN_YARD, OUTSIDE]);
  assert.deepEqual(radios().map((el) => propsOf(el).checked), [false, false], "nenhuma opção vem marcada");
  assert.match(said(), /Ainda está no pátio.*A saída também é desfeita/);
  assert.match(said(), /Já foi embora.*O valor é devolvido e o débito fica em aberto/);
  await send();
  assert.equal(server.bodies.length, 0, "sem escolha nada é enviado");
  assert.match(said(), /Escolha onde o veículo está\./);
  assert.equal(count(server, YARD_CALL), 0, "as vagas só são lidas quando a escolha precisa delas");

  await choose(OUTSIDE);
  assert.doesNotMatch(said(), /Escolha onde o veículo está\./);
  assert.match(said(), /A saída do veículo continua registrada/);
  assert.doesNotMatch(said(), /O veículo não poderá sair até uma nova quitação|diárias voltam/);
  assert.equal(spotField(), undefined);
  await choose(IN_YARD);
  assert.match(said(), /O veículo volta a constar no pátio/);
  assert.match(said(), /As diárias voltam a contar, inclusive as dos dias depois da saída/);
  assert.doesNotMatch(said(), /continua registrada/);
  await view.unmount();
});

test("08c local: ja foi embora envia OUTSIDE sem vaga e o resultado diz que a saida ficou", async () => {
  const server = serve();
  const view = await open({ status: "RELEASED" });
  await startReversal(WHY);
  // A vaga escolhida antes de mudar de ideia não pode ir junto: o servidor recusa.
  await choose(IN_YARD);
  await pickSpot(SPOT_A);
  await choose(OUTSIDE);
  assert.equal(text(confirmButton()).trim(), "Estornar e manter a saída");
  await send();
  assert.deepEqual({ ...server.bodies[0], client_action_id: null }, { client_action_id: null, reason: WHY, vehicle_location: OUTSIDE });
  assert.equal(server.bodies.length, 1);
  assert.match(page(), /Quitação estornada/);
  assert.match(page(), /As cobranças voltaram a ficar em aberto\. A saída do veículo continua registrada\./);
  assert.match(text(sheet()!), /RECIBO ESTORNADO/);
  assert.equal(count(server, RECEIPT_CALL), 2, "recibo relido do servidor");
  assert.equal(view.done.count, 1, "ficha e débitos relidos");
  await view.unmount();
});

test("08c local: ainda no patio pede a vaga livre do patio do processo e envia IN_YARD com ela", async () => {
  const server = serve();
  const view = await open({ status: "RELEASED", statusOnReread: "ACTIVE_CUSTODY", role: "legacy_yard_supervisor" });
  await startReversal(WHY);
  await choose(IN_YARD);
  assert.equal(count(server, YARD_CALL), 1);
  assert.equal(count(server, "GET /yards/yard-1/occupancy"), 0);
  const options = elements(spotField()!, (el) => el.localName === "option").map((el) => propsOf(el).value);
  assert.deepEqual(options, ["", SPOT_A, SPOT_B], "só vaga livre");
  await send();
  assert.equal(server.bodies.length, 0, "sem vaga nada é enviado");
  assert.match(said(), /Escolha a vaga em que o veículo está\./);
  await pickSpot(SPOT_B);
  assert.equal(text(confirmButton()).trim(), "Desfazer a saída e estornar");
  await send();
  assert.deepEqual({ ...server.bodies[0], client_action_id: null }, { client_action_id: null, reason: WHY, vehicle_location: IN_YARD, spot_id: SPOT_B });
  assert.match(page(), /As cobranças voltaram a ficar em aberto, e o veículo voltou para a vaga B2\./);
  assert.match(text(sheet()!), /RECIBO ESTORNADO/);
  assert.equal(view.done.count, 1);
  await view.unmount();
});

test("08c local: resposta perdida prende local e vaga, e repete o MESMO pedido mesmo com a ficha ja relida", async () => {
  const server = serve();
  const reverse = server.reverse;
  server.reverse = () => { reverse(); throw new TypeError("rede"); };
  let view = await open({ status: "RELEASED" });
  await startReversal(WHY);
  await choose(IN_YARD);
  await pickSpot(SPOT_A);
  await send();
  assert.match(page(), /Ainda sem confirmação/);
  assert.doesNotMatch(page(), /Quitação estornada/);
  assert.deepEqual(radios().map((el) => propsOf(el).disabled), [true, true]);
  assert.equal(propsOf(spotField()!).disabled, true);
  // Alguém releu a ficha no meio, e ela já mostra o veículo no pátio: o pedido repetido não muda.
  await view.reread("ACTIVE_CUSTODY");
  assert.equal(radios().length, 2);
  server.reverse = reverse;
  await send();
  assert.equal(server.bodies.length, 2);
  assert.deepEqual(server.bodies[1], server.bodies[0]);
  assert.match(page(), /voltou para a vaga A1/);
  await view.unmount();

  const late = serve({ reverse: () => { late.receipt = { ...RECEIPT, reversal: REVERSAL }; throw new TypeError("rede"); } });
  view = await open({ status: "RELEASED", statusOnReread: "ACTIVE_CUSTODY" });
  await startReversal(WHY);
  await choose(OUTSIDE);
  await send();
  await click(button("Conferir o recibo")!);
  assert.equal(late.bodies.length, 1, "conferir não envia de novo");
  assert.match(text(sheet()!), /RECIBO ESTORNADO/);
  await view.unmount();
});

test("08c local: vaga ocupada no meio rele as vagas e pede outra; retorno aberto e dito em portugues", async () => {
  const server = serve();
  const reverse = server.reverse;
  server.reverse = () => { server.spots = [spot(SPOT_A, "A1", "OCCUPIED"), spot(SPOT_B, "B2")]; return refuse(409, "spot_not_available"); };
  const view = await open({ status: "RELEASED" });
  await startReversal(WHY);
  await choose(IN_YARD);
  await pickSpot(SPOT_A);
  await send();
  assert.match(said(), /A vaga escolhida não está mais livre\. Nada foi estornado/);
  assert.equal(count(server, YARD_CALL), 2);
  assert.equal(propsOf(spotField()!).value, "", "a vaga recusada sai da escolha");
  assert.equal(propsOf(field()).value, WHY);
  server.reverse = () => refuse(409, "reversal_return_in_progress");
  await pickSpot(SPOT_B);
  await send();
  assert.match(said(), /já voltou em outro processo.*Nada foi estornado/);
  server.reverse = reverse;
  await choose(OUTSIDE);
  await send();
  assert.equal(server.bodies.length, 3);
  assert.equal(server.bodies[2]!.vehicle_location, OUTSIDE);
  assert.match(page(), /Quitação estornada/);
  await view.unmount();
});

test("08c local: vagas sem acesso, com falha, vazias ou processo sem patio", async () => {
  let server = serve({ spotsStatus: 403 });
  let view = await open({ status: "RELEASED" });
  await startReversal(WHY);
  await choose(IN_YARD);
  assert.match(said(), /O seu perfil não pode ver as vagas deste pátio/);
  assert.equal(Boolean(button("Tentar de novo", dialog()!)), false);
  await send();
  assert.equal(server.bodies.length, 0);
  await view.unmount();

  server = serve({ spotsStatus: 503 });
  view = await open({ status: "RELEASED" });
  await startReversal(WHY);
  await choose(IN_YARD);
  assert.match(said(), /Não foi possível ler as vagas/);
  server.spotsStatus = 200;
  await click(button("Tentar de novo", dialog()!)!);
  assert.equal(elements(spotField()!, (el) => el.localName === "option").length, 3);
  await view.unmount();

  serve({ spots: [spot(SPOT_A, "A1", "OCCUPIED")] });
  view = await open({ status: "RELEASED" });
  await startReversal(WHY);
  await choose(IN_YARD);
  assert.match(said(), /Nenhuma vaga livre neste pátio/);
  await view.unmount();

  server = serve();
  view = await open({ status: "RELEASED", yardId: null });
  await startReversal(WHY);
  await choose(IN_YARD);
  assert.match(said(), /Este processo está sem pátio/);
  assert.equal(count(server, YARD_CALL), 0);
  assert.equal(server.calls.some((call) => call.includes("/occupancy")), false);
  await view.unmount();
});

test("08c local: a saida registrada com a janela aberta faz a pergunta aparecer", async () => {
  const server = serve();
  const reverse = server.reverse;
  server.reverse = () => refuse(409, "reversal_not_allowed");
  const view = await open({ statusOnReread: "RELEASED" });
  await startReversal(WHY);
  assert.equal(radios().length, 0);
  await send();
  assert.equal(radios().length, 2, "a ficha relida diz que o veículo saiu");
  assert.equal(propsOf(field()).value, WHY);
  server.reverse = reverse;
  await choose(OUTSIDE);
  await send();
  assert.equal(server.bodies[1]!.vehicle_location, OUTSIDE);
  await view.unmount();
});

test("T-10 o Financeiro aponta o caminho certo", () => {
  const message = financeErrorMessage(new ApiError(422, "x", "FINANCIAL_ENTRY_UNPROCESSABLE", "yard_settlement_entry_immutable"));
  assert.match(message, /abra o processo do veículo, clique no recibo e use “Estornar quitação”/);
  assert.match(message, /não libere a saída do veículo/);
});
