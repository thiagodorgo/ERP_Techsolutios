// B-FECHA-PATIO-RENAJUD (F2) — RENAJUD-08: as telas avisam do Renajud ativo antes de o operador tentar e traduzem cada
// recusa do servidor. Painéis montados de verdade (mini-dom), servidor dublado por fetch.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ApiError } = await import("../src/services/api/client");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { releaseActionErrorMessage } = await import("../src/modules/patios/release/release.adapter");
const { ReleaseQueueMobileList } = await import("../src/modules/patios/release/release-queue.columns");
const { AuctionPanel } = await import("../src/modules/patios/auction/components/AuctionPanel");
const { adaptAuctionLotRow, auctionActionErrorMessage } = await import("../src/modules/patios/auction/auction.adapter");
const { messageFor } = await import("../src/modules/patios/processes/components/SpotPickerModal");
const { impoundActionErrorMessage, processExitErrorMessage } = await import("../src/modules/patios/processes/processes.service");

const { EncerrarRestricao } = await import("../src/modules/patios/processes/components/EncerrarRestricao");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const PERMISSIONS = ["impound:read", "impound:transition", "release:process", "release:approve", "auction:manage", "auction:record_result", "auction:reclaim", "auction:appraise"];
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const restriction = (type: string, validFrom: string, validTo: string | null = null) => ({
  id: `r-${type}`, type, typeLabel: type === "RENAJUD" ? "Renajud" : "Furto", reason: "Restrição de trânsito", origin: "MANUAL", originLabel: "Manual", validFrom, validTo, caseNumber: null,
});
const ACTIVE = [restriction("RENAJUD", at(-1))];

function processWith(status: string, legalRestrictions: readonly unknown[]) {
  return {
    id: "proc-1", vehiclePlate: "ABC1D23", vehicleUnidentified: false, yardId: "yard-1", profileId: "prof-1", status, statusLabel: "Situação",
    enteredAt: at(-90), frozenAt: null, originAuthority: "Autoridade municipal", custodySeqHead: 1, createdAt: at(-90), updatedAt: at(-90), legalRestrictions,
  } as never;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const release = (kind: string) => ({
  id: "rel-1", processId: "proc-1", kind, status: "IN_PROGRESS", authorityApprovedAt: null, recipientName: null, recipientDocument: null, recipientRelationship: null,
  repairDeadline: kind === "FOR_REPAIR" ? at(20) : null, releasedAt: null, settledTotal: null, createdAt: at(-1), updatedAt: at(-1),
  version: "rel-1:1",
});
const auction = (status: string) => ({ data: { attempts: [], edicts: [], strike_count: 0, max_attempts: 2, status, resale_pending: false, custody_seq: 1 } });

async function render(
  node: React.ReactElement,
  respond: (path: string) => Response,
  permissions: readonly string[] = PERMISSIONS,
  write?: (method: string, path: string, body: unknown) => Response,
): Promise<{ container: MiniDomNode; unmount: () => Promise<void> }> {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["operator" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "operator",
    permissions, enabledModules: ["dashboard", "patios"], scope: "tenant",
  }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    const method = init?.method ?? "GET";
    return write && method !== "GET" ? write(method, path, JSON.parse(String(init?.body))) : respond(path);
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
  for (let step = 0; step < 8; step += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const releasePanel = (status: string, restrictions: readonly unknown[], kind?: string) =>
  render(h(LiberacaoPanel, { process: processWith(status, restrictions), statement: null, context: {}, onDone: () => undefined }), (path) =>
    path.endsWith("/legacy-billed-period") ? json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } }) : path.endsWith("/release") && kind ? json(200, { data: release(kind), checks: [] }) : json(404, { error: { code: "ERR", reason: "release_not_found" } }));
const auctionPanel = (status: string, restrictions: readonly unknown[]) =>
  render(h(AuctionPanel, { process: processWith(status, restrictions), context: { tenantId: "org-1", branchId: "fil-1", permissions: PERMISSIONS } as never, onDone: () => undefined }), () => json(200, auction(status)));
const startButton = (container: MiniDomNode) => elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Iniciar liberação")[0]!;

const RELEASE_WARNING = /Liberação bloqueada: Renajud ativo/;
const AUCTION_WARNING = /Veículo com Renajud ativo/;

test("RENAJUD-08: painel de liberação avisa Renajud ativo, desabilita Iniciar e traduz release_renajud_active", async () => {
  const blocked = await releasePanel("ACTIVE_CUSTODY", ACTIVE);
  assert.match(text(blocked.container), RELEASE_WARNING);
  assert.match(text(blocked.container), /registre a saída por ordem judicial/, "o aviso diz o que fazer");
  assert.equal(propsOf(startButton(blocked.container)).disabled, true);
  await blocked.unmount();

  const free: Array<[string, readonly unknown[]]> = [
    ["sem restrição", []],
    ["Renajud encerrado", [restriction("RENAJUD", at(-3), at(-1))]],
    ["Renajud futuro", [restriction("RENAJUD", at(1))]],
    ["só furto", [restriction("THEFT", at(-1))]],
  ];
  for (const [label, restrictions] of free) {
    const view = await releasePanel("ACTIVE_CUSTODY", restrictions);
    assert.doesNotMatch(text(view.container), RELEASE_WARNING, label);
    assert.equal(propsOf(startButton(view.container)).disabled, false, label);
    await view.unmount();
  }

  // Renajud registrado depois de abrir: o aviso continua, nas duas liberações em curso.
  for (const [status, kind] of [["RELEASE_IN_PROGRESS", "STANDARD"], ["ACTIVE_CUSTODY", "FOR_REPAIR"]] as const) {
    const view = await releasePanel(status, ACTIVE, kind);
    assert.match(text(view.container), RELEASE_WARNING, kind);
    await view.unmount();
  }
  const outOfPlace = await releasePanel("AUCTION_CLOSED", ACTIVE);
  assert.doesNotMatch(text(outOfPlace.container), RELEASE_WARNING, "leiloado não passa pela liberação");
  await outOfPlace.unmount();
});

test("RENAJUD-08: o leilão avisa o Renajud em todas as etapas, sem impedir", async () => {
  for (const status of ["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"]) {
    const view = await auctionPanel(status, ACTIVE);
    assert.match(text(view.container), AUCTION_WARNING, status);
    assert.match(text(view.container), /Confirme com o jurídico a baixa da restrição/, status);
    assert.equal(/Pode ir a leilão/.test(text(view.container)), status !== "AUCTION_CLOSED", status);
    await view.unmount();
    const clean = await auctionPanel(status, []);
    assert.doesNotMatch(text(clean.container), AUCTION_WARNING, `${status} sem Renajud`);
    await clean.unmount();
  }
  const recycled = await auctionPanel("DIRECT_RECYCLING", ACTIVE);
  assert.doesNotMatch(text(recycled.container), AUCTION_WARNING, "depois da reciclagem o aviso não se aplica");
  await recycled.unmount();

  const prepare = await auctionPanel("AUCTION_ELIGIBLE", ACTIVE);
  const button = elements(prepare.container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Preparar para leilão")[0]!;
  assert.equal(propsOf(button).disabled, false, "o aviso não trava o leilão");
  await prepare.unmount();
});

test("RENAJUD-08: as listas mostram o Renajud, com o nome de negócio na linha do lote", async () => {
  const lot = adaptAuctionLotRow({ id: "lot-1", process_id: "proc-1", status: "PLANNED", process: { plate: "ABC1D23", restriction_alerts: [{ type: "RENAJUD", label: "Renajud" }] } });
  assert.deepEqual(lot?.restrictionAlerts, ["Renajud"], "nunca o código interno");
  const item = { id: "proc-1", vehiclePlate: "ABC1D23", status: "ACTIVE_CUSTODY", statusLabel: "Em custódia", restrictionAlerts: [{ type: "RENAJUD", typeLabel: "Renajud", reason: "Restrição" }] } as never;
  const view = await render(h(ReleaseQueueMobileList, { rows: [item], yardNameById: new Map() }), () => json(404, {}));
  assert.equal(elements(view.container, (el) => el.getAttribute("aria-label") === "Restrição ativa registrada").length, 1, "fila de liberação");
  await view.unmount();
});

test("RENAJUD-08: cada recusa do servidor tem frase própria, em português de negócio", () => {
  const conflict = (reason?: string) => messageFor(new ApiError(409, "Conflito de dados.", "ERR", reason));
  const messages: Array<[string, string, string]> = [
    [releaseActionErrorMessage("release_renajud_active"), "Veículo com Renajud ativo não pode ser liberado. Encerre a restrição em Restrições legais, na ficha do veículo, ou peça a quem tem essa permissão.", releaseActionErrorMessage("desconhecido")],
    [auctionActionErrorMessage("recycling_blocked_by_renajud"), "Veículo com Renajud ativo não pode ir para reciclagem. Antes, encerre a restrição em Restrições legais, na ficha do veículo, ou peça a quem tem essa permissão.", auctionActionErrorMessage("desconhecido")],
    [conflict("exit_blocked_by_renajud"), "Veículo com Renajud ativo não pode mudar de pátio. Escolha uma vaga neste mesmo pátio.", conflict()],
    [conflict("spot_process_mismatch"), "Esta vaga está ocupada por outro veículo. Atualize a tela e tente de novo.", conflict()],
    [impoundActionErrorMessage("void_blocked_by_renajud", 409), "Cadastro com Renajud ativo não pode ser anulado. Antes, encerre a restrição em Restrições legais, na ficha do veículo, ou peça a quem tem essa permissão.", impoundActionErrorMessage(null, 409)],
    [processExitErrorMessage("exit_blocked_by_renajud", 409), "Veículo com Renajud ativo não pode sair do pátio. Encerre a restrição em Restrições legais, na ficha do veículo, ou registre a saída por ordem judicial.", processExitErrorMessage(null, 409)],
  ];
  for (const [actual, expected, generic] of messages) {
    assert.equal(actual, expected);
    assert.notEqual(actual, generic, "não cai na frase genérica");
  }
});

// P-RENAJUD-AVISO-SAIDA-FORA-DO-ALCANCE — com a liberação em andamento, o servidor recusa a saída judicial e o leilão
// não está disponível: o aviso não pode mandar para lá.
test("com a liberação em andamento o aviso não oferece leilão nem saída judicial", async () => {
  const view = await releasePanel("RELEASE_IN_PROGRESS", ACTIVE, "STANDARD");
  assert.match(text(view.container), /A liberação já aberta não pode ser concluída enquanto a restrição estiver ativa/);
  assert.doesNotMatch(text(view.container), /leilão|ordem judicial/);
  await view.unmount();
});

// P-RENAJUD-PRECONDICAO-VERDE — todo o resto atendido: só o Renajud segura o botão, e a lista diz por quê.
const readyRelease = {
  ...release("STANDARD"), authorityApprovedAt: at(-1), recipientName: "Pessoa Exemplo", recipientPhone: "11900000000", recipientStreet: "Rua Um",
  recipientNumber: "1", recipientCity: "Cidade", recipientState: "SP",
};
const readyStatement = { reconciliationPending: false, overAccruedDailies: 0, currency: "BRL",
  // Cobrança lançada e quitada: sem ela o servidor também recusa a conclusão.
  lines: [{ id: "l1", kind: "REMOVAL", kindLabel: "Remoção", periodSeq: null, refDate: null, description: "Remoção", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: null, settledAt: "2026-12-22T11:00:00.000Z" }] } as never;
const readyPanel = (restrictions: readonly unknown[]) =>
  render(h(LiberacaoPanel, { process: processWith("RELEASE_IN_PROGRESS", restrictions), statement: readyStatement, context: {}, onDone: () => undefined }), (path) =>
    path.endsWith("/legacy-billed-period") ? json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } }) : path.endsWith("/release") ? json(200, { data: readyRelease, checks: [] }) : json(404, {}));
const byLabel = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0]!;

test("com Renajud ativo a pré-condição fica pendente e a conclusão apagada", async () => {
  const free = await readyPanel([]);
  assert.equal(propsOf(byLabel(free.container, "Concluir liberação")).disabled, false, "controle: sem Renajud o botão acende");
  assert.doesNotMatch(text(free.container), /Sem Renajud ativo/);
  await free.unmount();

  const blocked = await readyPanel(ACTIVE);
  assert.equal(propsOf(byLabel(blocked.container, "Concluir liberação")).disabled, true);
  assert.match(text(blocked.container), /Sem Renajud ativo/);
  // Renajud e a forma de saída, que conta como pendência mas não trava.
  assert.match(text(blocked.container), /2 pré-condições pendentes/);
  assert.doesNotMatch(text(blocked.container), /Todas as pré-condições estão satisfeitas/);
  await blocked.unmount();
});

test("com Renajud ativo a saída para reparo fica apagada e diz por quê", async () => {
  const view = await releasePanel("ACTIVE_CUSTODY", ACTIVE, "FOR_REPAIR");
  assert.equal(propsOf(byLabel(view.container, "Efetivar saída para reparo")).disabled, true);
  assert.match(text(view.container), /a saída para reparo fica bloqueada até a restrição ser encerrada/);
  await view.unmount();
});

// P-RENAJUD-BAIXA-SEM-TELA — a ficha passa a oferecer o que as frases mandam fazer.
test("Encerrar restrição: só com impound:update, com motivo, e manda data e motivo ao servidor", async () => {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  let closed = 0;
  const mount = (restrictions: readonly unknown[], permissions: readonly string[]) =>
    render(h(EncerrarRestricao, { process: processWith("ACTIVE_CUSTODY", restrictions), context: { tenantId: "org-1" } as never, onClosed: () => { closed += 1; } }), () => json(404, {}), permissions, (method, path, body) => {
      sent.push({ method, path, body });
      return json(200, { data: {} });
    });

  const readOnly = await mount(ACTIVE, PERMISSIONS);
  assert.equal(byLabel(readOnly.container, "Encerrar restrição"), undefined, "sem a permissão não há botão");
  await readOnly.unmount();
  const none = await mount([restriction("RENAJUD", at(-3), at(-1))], [...PERMISSIONS, "impound:update"]);
  assert.equal(byLabel(none.container, "Encerrar restrição"), undefined, "sem restrição ativa não há botão");
  await none.unmount();

  const view = await mount(ACTIVE, [...PERMISSIONS, "impound:update"]);
  await act(async () => propsOf(byLabel(view.container, "Encerrar restrição")).onClick?.());
  const confirm = () => byLabel(view.container, "Confirmar encerramento");
  assert.equal(propsOf(confirm()).disabled, true, "sem motivo não envia");
  const reason = elements(view.container, (el) => el.localName === "textarea")[0]!;
  await act(async () => propsOf(reason).onChange?.({ target: { value: "  Baixa comunicada pelo órgão  " } } as never));
  await act(async () => propsOf(confirm()).onClick?.());
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.method, "PATCH");
  assert.equal(sent[0]!.path, "/impound-processes/proc-1/legal-restrictions/r-RENAJUD");
  const body = sent[0]!.body as { valid_to: string; closure_reason: string };
  assert.equal(body.closure_reason, "Baixa comunicada pelo órgão");
  assert.ok(Math.abs(Date.parse(body.valid_to) - Date.now()) < 60_000, "hoje vale como agora");
  assert.equal(closed, 1, "a ficha é relida");
  await view.unmount();
});
