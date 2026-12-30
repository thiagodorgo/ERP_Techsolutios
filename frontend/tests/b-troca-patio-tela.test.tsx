import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// Troca de pátio da mesma empresa na web: "Registrar saída, Outro pátio da empresa", o selo "Em remoção" da ficha e a lista
// "Veículos a caminho de outro pátio". `App` real sobre um servidor dublado que fala o contrato medido no servidor: a troca
// iniciada volta sem ato de saída, a ficha traz `yardTransfer` só com a troca aberta e as recusas vêm com `reason`.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
const raf = (callback: (time: number) => void) => setTimeout(() => callback(0), 0) as unknown as number;
Object.assign(dom.win, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });
Object.assign(globalThis, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { App } = await import("../src/App");
const { mockSession } = await import("../src/mocks/auth/context");

type Json = Record<string, any>;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const h = React.createElement;
const settle = async (rounds = 10) => {
  for (let round = 0; round < rounds; round += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const PROCESS = "11111111-1111-4111-8111-111111111111";
const FROM = "yard-saida";
const TO = "yard-destino";
const TRANSFER = { id: "troca-1", processId: PROCESS, vehiclePlate: "TRC1A23", vehicleBrand: "Fiat", vehicleModel: "Strada", fromYardId: FROM, fromYardName: "Pátio Norte", toYardId: TO, toYardName: "Pátio Sul", toSpotId: "33333333-3333-4333-8333-333333333331", toSpotCode: "S-01", authorizedByName: "Pessoa Um", startedAt: "2026-12-27T12:00:00.000Z" };
const YARDS = [
  { id: FROM, name: "Pátio Norte", active: true },
  { id: TO, name: "Pátio Sul", active: true },
  { id: "yard-fechado", name: "Pátio Fechado", active: false },
];

// ── o servidor ──────────────────────────────────────────────────────────────────────────────────────────────────
type Call = { readonly method: string; readonly path: string; readonly body: Json };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "IMPOUND_CONFLICT", reason, message: "texto do servidor" } });
let calls: Call[] = [];
let openTransfer: Json | null = null;
let reach: readonly string[] = [];
let balance = "150.00";
let freeSpots = [{ id: "vaga-1", code: "S-01" }, { id: "vaga-2", code: "S-02" }];
let write: (call: Call) => Response = () => json(500, {});
let transfersRead: () => Response = () => json(200, { data: openTransfer ? [openTransfer] : [] });
let optionsAnswer: () => Response;
const offered = () => json(200, { data: { yards: [{ id: TO, name: "Pátio Sul", spots: freeSpots.map((spot) => ({ ...spot, vehicleClass: "CAR", covered: false })) }] } });
const yardRow = (yard: { id: string; name: string; active: boolean }) => ({ ...yard, code: yard.id, address: null, capacity: 10 });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const call: Call = { method: init?.method ?? "GET", path: String(input).replace(/^.*\/api\/v1/, ""), body: typeof init?.body === "string" ? JSON.parse(init.body) : {} };
  calls.push(call);
  if (call.method !== "GET") return write(call);
  const yards = YARDS.filter((yard) => reach.includes(yard.id));
  if (/^\/impound-processes\/yard-transfers(\?|$)/.test(call.path)) return transfersRead();
  if (call.path === "/impound-processes/entry-options") return json(200, { data: { yards: yards.map(({ id, name }) => ({ id, name })), profiles: [], vehicleTypes: [] } });
  if (/^\/impound-processes\/[^/?]+\/charges\/statement/.test(call.path)) return json(200, { data: { processId: PROCESS, currency: "BRL", lines: [], total: balance, paid: "0.00", paidTotal: "0.00", balance } });
  if (call.path === `/impound-processes/${PROCESS}`) {
    if (!reach.includes(FROM)) return refuse(404, "not_found");
    return json(200, { data: { id: PROCESS, vehiclePlate: "TRC1A23", vehicleBrand: "Fiat", vehicleModel: "Strada", originAuthority: "Autoridade", status: "ACTIVE_CUSTODY", statusLabel: "Em custódia", enteredAt: "2026-12-10T11:00:00.000Z", yardId: FROM, exitDocuments: [{ id: "doc-1", documentType: "oficio", fileName: "oficio.pdf", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null }], ...(openTransfer ? { yardTransfer: openTransfer } : {}) } });
  }
  if (call.path === `/impound-processes/${PROCESS}/yard-transfer-options`) return optionsAnswer();
  const occupancy = /^\/yards\/([^/?]+)\/occupancy/.exec(call.path)?.[1];
  if (occupancy) return json(200, { data: { summary: { total: 3, free: freeSpots.length, occupied: 1, blocked: 0 }, items: occupancy === TO ? [...freeSpots.map((spot) => ({ ...spot, status: "FREE", vehicleClass: "LIGHT", covered: false })), { id: "vaga-9", code: "S-09", status: "OCCUPIED", vehicleClass: "LIGHT", covered: false }] : [] } });
  if (/^\/yards(\?|$)/.test(call.path)) return json(200, { data: yards.map(yardRow), pagination: { limit: 100, offset: 0, total: yards.length } });
  return json(200, { data: [], items: [] });
}) as typeof fetch;

// ── a tela ──────────────────────────────────────────────────────────────────────────────────────────────────────
// Sem as chaves da plataforma: com elas a tela trata a pessoa como administração geral e todo botão aparece.
const routeKeys = [...new Set([...fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8").matchAll(/"([a-z_]+[:.][a-zA-Z_:.]+)"/g)].map((match) => match[1]!))].filter((key) => !key.startsWith("platform") && !["impound:transition", "release:approve", "release:process"].includes(key));
const BASE = [...routeKeys, "impound:read", "impound:create", "impound:allocate", "yard:read", "charging:read", "screen:impound_charges"];
const RECEIVER = [...BASE, "impound:transition"];
const APPROVER = [...BASE, "impound:transition", "release:approve"];

async function withApp(address: string, permissions: readonly string[], run: (page: MiniDomElement) => Promise<void>) {
  calls = [];
  dom.storage.clear();
  dom.storage.set("erp-techsolutions.auth-session", JSON.stringify({ ...mockSession, provider: "local-jwt", accessToken: "tok", refreshToken: "ref", tenant: { id: "org-1", name: "Org 1" }, mustChangePassword: false, user: { ...mockSession.user, roles: ["Gestor"], backendRoles: ["manager"], permissions } }));
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org 1", tenantStatus: "active", branchId: "org-1", branchName: "Org 1", role: "Gestor", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [address] }, h(App)) as never));
    await run(container);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    transfersRead = () => json(200, { data: openTransfer ? [openTransfer] : [] });
  }
}
const seen = (root: MiniDomElement) => text(root).replace(/\s+/g, " ");
async function until(root: MiniDomElement, what: string, limitMs = 60_000) {
  for (const limit = Date.now() + limitMs; !seen(root).includes(what) && Date.now() < limit; ) await settle(1);
  assert.ok(seen(root).includes(what), `não apareceu "${what}": ${seen(root).slice(0, 700)}`);
}
const by = (root: MiniDomElement, name: string, value: string) => elements(root, (el) => el.getAttribute(name) === value);
const action = (root: MiniDomElement, value: string) => by(root, "data-acao", value)[0];
async function press(root: MiniDomElement, value: string) {
  const el = action(root, value);
  assert.ok(el, `ação ${value} ausente: ${seen(root).slice(0, 700)}`);
  assert.equal(Boolean(propsOf(el).disabled), false, `ação ${value} desabilitada`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
}
const dialog = (root: MiniDomElement) => by(root, "role", "dialog")[0];
const change = async (el: MiniDomElement | undefined, target: Json) => {
  assert.ok(el, "campo ausente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target }));
  await settle();
};
const campo = (root: MiniDomElement, name: string) => by(root, "data-campo", name)[0];
const labelled = (root: MiniDomElement, tag: string, label: RegExp) => elements(root, (el) => el.localName === "label" && label.test(text(el).trim())).flatMap((el) => elements(el, (item) => item.localName === tag))[0];
async function submit(root: MiniDomElement) {
  const form = elements(root, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
const posts = () => calls.filter((call) => call.method === "POST");
const FICHA = `/patios/processos/${PROCESS}`;

/** Abre a janela na ficha e preenche a troca para o Pátio Sul, vaga S-01. */
async function fillTransfer(page: MiniDomElement): Promise<MiniDomElement> {
  await until(page, "TRC1A23");
  await until(page, "Registrar saída");
  await settle();
  await press(page, "abrir-saida");
  const window = dialog(page)!;
  await change(campo(window, "destinationType"), { value: "SAME_TENANT_YARD" });
  await change(labelled(window, "select", /^Pátio de destino/), { value: TO });
  await change(labelled(window, "select", /^Vaga livre/), { value: "vaga-1" });
  await change(by(window, "data-documento-id", "doc-1")[0], { value: "doc-1" });
  await change(campo(window, "authorityReference"), { value: "OF-77" });
  await change(campo(window, "reason"), { value: "Pátio cheio" });
  return window;
}
const startedDto = { id: TRANSFER.id, processId: PROCESS, status: "IN_TRANSIT", fromYardId: FROM, toYardId: TO, fromSpotId: null, toSpotId: "vaga-1", reason: "Pátio cheio", authorizationDocumentKind: "RELEASE_DOCUMENT", startedAt: TRANSFER.startedAt, closedAt: null };
const reset = () => {
  openTransfer = null;
  reach = [FROM, TO];
  balance = "150.00";
  freeSpots = [{ id: "vaga-1", code: "S-01" }, { id: "vaga-2", code: "S-02" }];
  optionsAnswer = offered;
  write = () => json(500, {});
};

test("iniciar a troca envia pátio, vaga, documento e o valor conferido, e a ficha passa a mostrar Em remoção", async () => {
  reset();
  await withApp(FICHA, APPROVER, async (page) => {
    const window = await fillTransfer(page);
    const shown = seen(window);
    assert.match(shown, /A dívida vai junto com o veículo/);
    assert.match(shown, /150,00/, "a dívida fica à vista");
    assert.doesNotMatch(shown, /reajuste|guincho/i, "nenhum aviso de reajuste de guincho");
    assert.doesNotMatch(shown, /Boletim/i, "boletim de furto não vale na troca");
    const options = elements(labelled(window, "select", /^Pátio de destino/)!, (el) => el.localName === "option").map((el) => text(el));
    assert.deepEqual(options.slice(1), ["Pátio Sul"], "nem o pátio atual nem o desativado são destino");
    assert.equal(elements(window, (el) => el.localName === "option" && /S-09/.test(text(el))).length, 0, "vaga ocupada não é oferecida");
    write = () => {
      openTransfer = TRANSFER;
      return json(201, { data: startedDto });
    };
    await submit(window);
    const sent = posts().find((call) => call.path === `/impound-processes/${PROCESS}/exits`)!;
    assert.ok(sent, JSON.stringify(posts()));
    assert.ok(Date.parse(sent.body.exit_at));
    assert.deepEqual({ ...sent.body, exit_at: "" }, { destination_type: "SAME_TENANT_YARD", destination_yard_id: TO, destination_spot_id: "vaga-1", exit_at: "", reason: "Pátio cheio", document_id: "doc-1", document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-77", confirmed_debt_amount: "150.00" });
    await until(page, "Em remoção");
    assert.equal(dialog(page), undefined, "a janela fecha");
    assert.match(seen(page), /Pátio Norte.*Pátio Sul.*S-01/);
    assert.equal(action(page, "abrir-saida"), undefined, "com a troca aberta não se registra outra saída");
    assert.doesNotMatch(seen(page), /Mover vaga|Alocar vaga/);
  });
});

// Supervisor de pátio e gestor de unidade autorizam a saída e não leem o cadastro de pátios.
test("quem autoriza sem ler o cadastro de pátios inicia a troca, e a tela não consulta o cadastro", async () => {
  reset();
  await withApp(FICHA, APPROVER.filter((key) => key !== "yard:read"), async (page) => {
    await until(page, "TRC1A23");
    await settle();
    calls = [];
    const window = await fillTransfer(page);
    assert.match(text(labelled(window, "select", /^Vaga livre/)!), /S-01 · Automóvel/);
    assert.deepEqual(calls.filter((call) => /^\/yards/.test(call.path)).map((call) => call.path), [], "o cadastro de pátios não é lido");
    write = () => json(201, { data: startedDto });
    await submit(window);
    assert.deepEqual(posts().map((call) => [call.body.destination_yard_id, call.body.destination_spot_id]), [[TO, "vaga-1"]]);
  });
});

test("opções: recusa do servidor em português, falha com nova tentativa e pátio sem vaga", async () => {
  reset();
  await withApp(FICHA, APPROVER, async (page) => {
    await until(page, "TRC1A23");
    await settle();
    await press(page, "abrir-saida");
    const window = dialog(page)!;
    optionsAnswer = () => refuse(409, "yard_transfer_in_transit");
    await change(campo(window, "destinationType"), { value: "SAME_TENANT_YARD" });
    assert.match(seen(window), /O veículo está a caminho de outro pátio\. Confirme a chegada ou cancele a troca\./);
    assert.doesNotMatch(seen(window), /não tem outro pátio/, "leitura recusada não vira lista vazia");
    const retry = async () => {
      const button = elements(window, (el) => el.localName === "button" && /Tentar de novo/.test(text(el)))[0]!;
      await act(async () => (propsOf(button).onClick as (event: unknown) => void)({ preventDefault() {} }));
      await settle();
    };
    optionsAnswer = () => json(500, {});
    await retry();
    assert.match(seen(window), /Tente novamente para consultar os pátios e as vagas livres\./);
    freeSpots = [];
    optionsAnswer = offered;
    await retry();
    await change(labelled(window, "select", /^Pátio de destino/), { value: TO });
    assert.match(seen(window), /Nenhuma vaga livre neste pátio\. Escolha outro pátio\./);
  });
});

test("liberação e leilão dizem que o veículo está a caminho de outro pátio", async () => {
  const [{ releaseActionErrorMessage }, { auctionActionErrorMessage }] = await Promise.all([import("../src/modules/patios/release/release.adapter"), import("../src/modules/patios/auction/auction.adapter")]);
  const phrase = "O veículo está a caminho de outro pátio. Confirme a chegada ou cancele a troca.";
  assert.deepEqual([releaseActionErrorMessage("yard_transfer_in_transit", 409), auctionActionErrorMessage("yard_transfer_in_transit", 409)], [phrase, phrase]);
});

test("faltando pátio ou vaga, nada é enviado", async () => {
  reset();
  await withApp(FICHA, APPROVER, async (page) => {
    const window = await fillTransfer(page);
    await change(labelled(window, "select", /^Pátio de destino/), { value: "" });
    await submit(window);
    assert.deepEqual(posts(), []);
    assert.match(seen(window), /Escolha o pátio de destino\./);
    assert.match(seen(window), /Escolha a vaga de destino\./);
  });
});

test("valor que mudou na hora: mostra o novo e só grava com outra confirmação", async () => {
  reset();
  await withApp(FICHA, APPROVER, async (page) => {
    const window = await fillTransfer(page);
    write = () => {
      balance = "210.00";
      return refuse(409, "exit_debt_changed");
    };
    await submit(window);
    assert.equal(posts().length, 1, "a tela não repete sozinha");
    assert.match(seen(window), /O valor do débito mudou/);
    assert.match(seen(window), /210,00/);
    write = () => json(201, { data: startedDto });
    await submit(window);
    assert.deepEqual(posts().map((call) => call.body.confirmed_debt_amount), ["150.00", "210.00"]);
  });
});

const REFUSALS: readonly (readonly [number, string, string])[] = [
  [409, "yard_transfer_in_transit", "O veículo está a caminho de outro pátio. Confirme a chegada ou cancele a troca."],
  [409, "yard_transfer_lot_active", "O veículo está num lote de leilão. Retire o lote antes de trocar de pátio."],
  [409, "yard_transfer_closed", "Esta troca já foi encerrada."],
  [422, "plate_confirmation_required", "Confira a placa antes de confirmar a chegada."],
  [409, "spot_not_free", "Esta vaga acabou de ser ocupada. Escolha outra."],
];

test("cada recusa mostra a frase em português e o formulário fica como estava", async () => {
  reset();
  await withApp(FICHA, APPROVER, async (page) => {
    const window = await fillTransfer(page);
    for (const [status, reason, phrase] of REFUSALS.filter(([, code]) => code !== "spot_not_free")) {
      write = () => refuse(status, reason);
      await submit(window);
      assert.ok(seen(window).includes(phrase), `${reason}: ${seen(window).slice(0, 400)}`);
      assert.doesNotMatch(seen(window), /yard_transfer|plate_confirmation|texto do servidor/);
      assert.equal(propsOf(campo(window, "reason")!).value, "Pátio cheio");
      assert.equal(propsOf(labelled(window, "select", /^Vaga livre/)!).value, "vaga-1");
    }
  });
});

test("vaga ocupada na hora: relê as vagas, tira a escolha e mantém o resto", async () => {
  reset();
  await withApp(FICHA, APPROVER, async (page) => {
    const window = await fillTransfer(page);
    write = () => {
      freeSpots = [{ id: "vaga-2", code: "S-02" }];
      return refuse(409, "spot_not_free");
    };
    await submit(window);
    assert.ok(seen(window).includes("Esta vaga acabou de ser ocupada. Escolha outra."));
    const spot = labelled(window, "select", /^Vaga livre/)!;
    assert.equal(propsOf(spot).value, "");
    assert.doesNotMatch(text(spot), /S-01/);
    assert.match(text(spot), /S-02/);
    assert.equal(propsOf(campo(window, "authorityReference")!).value, "OF-77");
  });
});

test("sem troca aberta a ficha não mostra o selo nem as ações da troca", async () => {
  reset();
  await withApp(FICHA, APPROVER, async (page) => {
    await until(page, "TRC1A23");
    await settle();
    assert.doesNotMatch(seen(page), /Em remoção/);
    assert.equal(by(page, "data-troca-aberta", TRANSFER.id).length, 0);
    assert.equal(action(page, "confirmar-chegada"), undefined);
    assert.equal(action(page, "cancelar-troca"), undefined);
  });
});

/** Abre a lista em Processos e o detalhe da linha; é por ela que quem só alcança o destino confirma a chegada. */
async function openArrival(page: MiniDomElement): Promise<MiniDomElement> {
  await until(page, "Veículos a caminho de outro pátio");
  await settle();
  await press(page, "ver-chegadas");
  const panel = by(page, "data-painel", "trocas-de-patio")[0]!;
  const row = elements(panel, (el) => el.localName === "tr" && el.getAttribute("aria-expanded") !== null)[0]!;
  assert.equal(elements(row, (el) => el.localName === "button").length, 0, "a linha não tem botão");
  await act(async () => (propsOf(row).onClick as (event: unknown) => void)({ target: row, currentTarget: row }));
  await settle();
  return panel;
}

test("botões da troca por alcance: destino confirma, saída com autorização cancela, os dois, nenhum", async (t) => {
  const cases: readonly (readonly [string, readonly string[], readonly string[], boolean, boolean])[] = [
    ["só o destino", [TO], APPROVER, true, false],
    ["só a saída, com autorização", [FROM], APPROVER, false, true],
    ["os dois", [FROM, TO], APPROVER, true, true],
    ["os dois, sem autorizar saídas", [FROM, TO], RECEIVER, true, false],
    ["só a saída, sem autorizar saídas", [FROM], RECEIVER, false, false],
    ["só consulta", [FROM, TO], BASE, false, false],
  ];
  for (const [name, yards, permissions, receive, cancel] of cases) {
    await t.test(name, async () => {
      reset();
      openTransfer = TRANSFER;
      reach = yards;
      await withApp("/patios/processos", permissions, async (page) => {
        const panel = await openArrival(page);
        assert.equal(Boolean(action(panel, "confirmar-chegada")), receive, "confirmar chegada");
        assert.equal(Boolean(action(panel, "cancelar-troca")), cancel, "cancelar troca");
        assert.doesNotMatch(seen(panel), /R\$|dívida|débito/i, "a lista não mostra valor de dívida");
      });
      if (!yards.includes(FROM)) return;
      await withApp(FICHA, permissions, async (page) => {
        await until(page, "Em remoção");
        await settle();
        assert.equal(Boolean(action(page, "confirmar-chegada")), receive, "ficha: confirmar chegada");
        assert.equal(Boolean(action(page, "cancelar-troca")), cancel, "ficha: cancelar troca");
      });
    });
  }
});

test("confirmar a chegada exige a placa conferida e envia a observação", async () => {
  reset();
  openTransfer = TRANSFER;
  reach = [TO];
  await withApp("/patios/processos", RECEIVER, async (page) => {
    const panel = await openArrival(page);
    await press(panel, "confirmar-chegada");
    const window = dialog(page)!;
    await submit(window);
    assert.deepEqual(posts(), []);
    assert.ok(seen(window).includes("Confira a placa e a vaga indicadas antes de confirmar a chegada."));
    await change(campo(window, "plateConfirmed"), { checked: true });
    await change(campo(window, "divergenceNote"), { value: "Retrovisor quebrado" });
    write = () => json(409, { error: { reason: "yard_transfer_arrival_changed", details: { current: {
      vehiclePlate: "TRC1A24", toSpotId: TRANSFER.toSpotId, toSpotCode: "B-02", available: true,
    } } } });
    await submit(window);
    assert.match(seen(window), /Os dados da chegada mudaram/);
    assert.match(seen(window), /TRC1A24/);
    assert.match(seen(window), /B-02/);
    assert.equal(propsOf(campo(window, "plateConfirmed")!).checked, false);
    assert.equal(propsOf(campo(window, "divergenceNote")!).value, "Retrovisor quebrado");
    await submit(window);
    assert.equal(posts().length, 1, "exige nova conferência antes de reenviar");
    await change(campo(window, "plateConfirmed"), { checked: true });
    write = () => {
      openTransfer = null;
      return json(200, { data: { ...startedDto, status: "RECEIVED" } });
    };
    await submit(window);
    const sent = posts().at(-1)!;
    assert.equal(sent.path, `/impound-processes/${PROCESS}/yard-transfers/${TRANSFER.id}/receive`);
    const first = posts()[0]!;
    assert.match(String(first.body.client_action_id), /^[0-9a-f-]{36}$/);
    assert.deepEqual(first.body, {
      plate_confirmed: true, confirmed_plate: TRANSFER.vehiclePlate, confirmed_spot_id: TRANSFER.toSpotId,
      confirmed_spot_code: TRANSFER.toSpotCode, divergence_note: "Retrovisor quebrado", client_action_id: first.body.client_action_id,
    });
    assert.deepEqual(sent.body, {
      ...first.body, confirmed_plate: "TRC1A24", confirmed_spot_code: "B-02",
    });
    assert.equal(dialog(page), undefined);
    assert.ok(seen(page).includes("Nenhum veículo a caminho"), "a lista é relida");
  });
});

test("a atualização das chegadas não apaga a observação de uma troca encerrada", async () => {
  reset();
  openTransfer = TRANSFER;
  reach = [TO];
  await withApp("/patios/processos", RECEIVER, async (page) => {
    const panel = await openArrival(page);
    await press(panel, "confirmar-chegada");
    await change(campo(dialog(page)!, "plateConfirmed"), { checked: true });
    await change(campo(dialog(page)!, "divergenceNote"), { value: "Retrovisor quebrado" });
    openTransfer = null;
    await act(async () => { for (const tick of dom.intervals) tick.fn?.(); });
    await until(panel, "Nenhum veículo a caminho");
    const window = dialog(page);
    assert.ok(window, "a atualização automática não fecha a janela");
    assert.equal(propsOf(campo(window, "divergenceNote")!).value, "Retrovisor quebrado");
    write = () => refuse(409, "yard_transfer_closed");
    await submit(window);
    assert.match(seen(window), /Esta troca já foi encerrada/);
    assert.equal(propsOf(campo(window, "divergenceNote")!).value, "Retrovisor quebrado");
    assert.equal(Boolean(propsOf(action(window, "gravar-chegada")!).disabled), true);
    await submit(window);
    assert.equal(posts().length, 1);
  });
});

test("cancelar a troca exige o motivo e a ficha volta ao normal", async () => {
  reset();
  openTransfer = TRANSFER;
  await withApp(FICHA, APPROVER, async (page) => {
    await until(page, "Em remoção");
    await settle();
    await press(page, "cancelar-troca");
    const window = dialog(page)!;
    await change(campo(window, "cancelReason"), { value: "não" });
    await submit(window);
    assert.deepEqual(posts(), []);
    assert.match(seen(window), /pelo menos 5 letras/);
    await change(campo(window, "cancelReason"), { value: "Guincho quebrou" });
    write = () => {
      openTransfer = null;
      return json(200, { data: { ...startedDto, status: "CANCELLED" } });
    };
    await submit(window);
    const sent = posts().at(-1)!;
    assert.equal(sent.path, `/impound-processes/${PROCESS}/yard-transfers/${TRANSFER.id}/cancel`);
    assert.deepEqual(sent.body, { reason: "Guincho quebrou" });
    assert.equal(dialog(page), undefined);
    assert.doesNotMatch(seen(page), /Em remoção/);
    assert.ok(action(page, "abrir-saida"), "a saída volta a valer");
  });
});

test("lista de chegadas: vazio, erro com nova tentativa e sem permissão", async () => {
  reset();
  await withApp("/patios/processos", RECEIVER, async (page) => {
    await until(page, "Veículos a caminho de outro pátio");
    await press(page, "ver-chegadas");
    assert.ok(seen(page).includes("Nenhum veículo a caminho"));
  });
  transfersRead = () => refuse(500, "x");
  await withApp("/patios/processos", RECEIVER, async (page) => {
    await until(page, "Veículos a caminho de outro pátio");
    await press(page, "ver-chegadas");
    assert.ok(seen(page).includes("Não foi possível carregar as trocas de pátio"));
    openTransfer = TRANSFER;
    transfersRead = () => json(200, { data: [TRANSFER] });
    await press(page, "reler-chegadas");
    assert.ok(seen(page).includes("TRC1A23"));
  });
  transfersRead = () => refuse(403, "forbidden");
  await withApp("/patios/processos", RECEIVER, async (page) => {
    await until(page, "Veículos a caminho de outro pátio");
    await press(page, "ver-chegadas");
    assert.ok(seen(page).includes("O seu perfil não permite ver as trocas de pátio."));
  });
});

test("os textos antigos mandam para Registrar saída, Outro pátio da empresa", async () => {
  const { processExitErrorMessage } = await import("../src/modules/patios/processes/processes.service");
  const { messageFor } = await import("../src/modules/patios/processes/components/SpotPickerModal");
  const { ApiError } = await import("../src/services/api/client");
  const phrase = "Para mudar de pátio, use Registrar saída, Outro pátio da empresa.";
  assert.ok(processExitErrorMessage("yard_transfer_unavailable", 409).includes(phrase));
  assert.ok(messageFor(new ApiError(409, "x", "C", "yard_transfer_unavailable")).includes(phrase));
  for (const [status, reason, expected] of REFUSALS) assert.equal(processExitErrorMessage(reason, status), expected);
});

test("J1-3 ficha: atualização de troca encerrada preserva a observação da chegada", async () => {
  reset();
  openTransfer = TRANSFER;
  reach = [FROM, TO];
  await withApp(FICHA, RECEIVER, async (page) => {
    await until(page, "Em remoção");
    await settle();
    await press(page, "confirmar-chegada");
    const before = dialog(page);
    assert.ok(before, "a ficha abriu a janela");
    await change(campo(before, "plateConfirmed"), { checked: true });
    await change(campo(before, "divergenceNote"), { value: "Retrovisor quebrado" });
    assert.equal(propsOf(campo(before, "divergenceNote")!).value, "Retrovisor quebrado");

    const dossierReads = () => calls.filter(({ method, path }) => method === "GET" && path === `/impound-processes/${PROCESS}`).length;
    const beforePoll = dossierReads();
    openTransfer = null;
    await act(async () => { for (const tick of dom.intervals) tick.fn?.(); });
    await settle();

    assert.ok(dossierReads() > beforePoll, "a ficha recebeu a atualização");
    assert.equal(action(page, "confirmar-chegada"), undefined, "o cartão da troca saiu da ficha");
    const after = dialog(page);
    assert.equal(after ? propsOf(campo(after, "divergenceNote")!).value : undefined,
      "Retrovisor quebrado", "a atualização da ficha deve preservar a observação");
    assert.ok(after, "a janela continua aberta");
    assert.match(seen(after), /Esta troca já foi encerrada por outra pessoa/);
    const note = propsOf(campo(after, "divergenceNote")!);
    assert.equal(note.readOnly, true, "a observação preservada fica somente para leitura");
    assert.equal(note.disabled, false, "a observação pode ser selecionada e copiada");
    assert.equal(propsOf(action(after, "gravar-chegada")!).disabled, true);
    await submit(after);
    assert.deepEqual(posts(), [], "a ficha já sabe que a troca encerrou e não envia");
  });
});
