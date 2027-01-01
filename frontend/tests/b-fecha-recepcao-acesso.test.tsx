import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-FECHA-RECEPCAO-TELA F0 — T-REC-13 (CA-13): "Novo processo" MONTADO, com o papel de verdade (permissões do catálogo do
// servidor) e um servidor de mentira que devolve 403 ao que o papel não pode ler. Os cinco perfis abrem e salvam, com e
// sem tarifa de remoção; quem não vê preço não vê valor; erro de leitura não perde o rascunho. Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog");
const { NovoProcessoModal } = await import("../src/modules/patios/processes/components/NovoProcessoModal");
const { EMPTY_PROCESS_DRAFT, processDraftKey, readProcessDraft, writeProcessDraft } = await import("../src/modules/patios/processes/processes.draft");

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const FIVE = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const;
// O Operador com `charging:read` negada à pessoa: abre a entrada e não vê preço.
const NO_PRICE = "operador sem ver preço";
const permissionsOf = (role: string) => (ROLE_PERMISSIONS as Record<string, readonly string[]>)[role === NO_PRICE ? FIVE[0] : role]!.filter((key) => role !== NO_PRICE || key !== "charging:read");
const ORG = "org-sintetica";
const YARD = "22222222-2222-4222-8222-222222222222";
const YARD_2 = "22222222-2222-4222-8222-222222222223";
const PROFILE = "11111111-1111-4111-8111-111111111111";
const TYPE = "33333333-3333-4333-8333-333333333333";
const TARIFF = "55555555-5555-4555-8555-555555555555";
const SERVICE = "66666666-6666-4666-8666-666666666666";

type Call = { readonly method: string; readonly path: string; readonly body: any };
type Server = { withRemoval?: boolean; optionsFail?: boolean; yards?: { id: string; name: string }[]; profiles?: { id: string; name: string }[]; refuseCreate?: string; uops?: { id: string; name: string }[] };
let calls: Call[] = [];
let server: Server = {};
let role: string = FIVE[0];

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const denied = () => reply(403, { error: { code: "FORBIDDEN", reason: "permission_denied", message: "Acesso não permitido." } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  const path = url.pathname.replace("/api/v1", "");
  const method = init?.method ?? "GET";
  calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const can = (key: string) => permissionsOf(role).includes(key);
  const items = server.withRemoval === false ? [] : [{ tariffId: TARIFF, serviceCatalogId: SERVICE, serviceCatalogName: "Remoção leve", kind: "REMOVAL", kindLabel: "Remoção", quantity: "1" }];
  if (method === "GET" && path === "/impound-processes/entry-options") {
    if (!can("impound:create")) return denied();
    if (server.optionsFail) return reply(500, { error: { code: "ERRO", reason: "erro", message: "falha" } });
    return reply(200, { data: { yards: server.yards ?? [{ id: YARD, name: "Pátio Sintético" }], profiles: server.profiles ?? [{ id: PROFILE, name: "Convênio Sintético" }], vehicleTypes: [{ id: TYPE, name: "Automóvel" }] } });
  }
  if (method === "GET" && path === "/impound-processes/branch-options") return reply(200, { data: { sectors: [], uops: server.uops ?? [], defaultBranchId: null, defaultUopId: server.uops?.length === 1 ? server.uops[0].id : null } });
  if (method === "GET" && path === "/impound-processes/entry-charge-suggestion") return can("impound:create") ? reply(200, { data: { items } }) : denied();
  if (method === "GET" && path === "/impound-processes/entry-charge-preview") {
    if (!can("charging:read")) return denied();
    return reply(200, {
      data: {
        currency: "BRL",
        items: items.map((item) => ({ ...item, source: "PROFILE_REMOVAL", billingModeLabel: "Por valor", unitAmount: "317.43", totalAmount: "317.43" })),
        daily: { tariffId: "d", serviceCatalogName: "Diária de pátio", billingModeLabel: "Por dia", quantity: "1", unitAmount: "41.87", currency: "BRL" },
        warnings: [],
      },
    });
  }
  // Quem fez a remoção (B-LEG-M09-06): cada cadastro com a chave da rota dele.
  const partyKey = method === "GET" ? ({ "/suppliers": "suppliers:read", "/tow-drivers": "tow_drivers:read", "/authority-credentials": "authority_credentials:manage" } as Record<string, string>)[path] : undefined;
  if (partyKey) return can(partyKey) ? reply(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } }) : denied();
  if (method === "POST" && path === "/impound-processes") {
    if (server.refuseCreate) return reply(403, { error: { code: "IMPOUND_FORBIDDEN", reason: server.refuseCreate, message: "recusado" } });
    return reply(201, { data: { id: "77777777-7777-4777-8777-777777777777", status: "IN_REMOVAL", vehiclePlate: "ABC1D23", warnings: [] } });
  }
  return denied();
}) as typeof fetch;

test("P-SELO: UOP única do pátio mostra selo; nenhuma ou várias não mostram", async () => {
  const unit = { id: "88888888-8888-4888-8888-888888888888", name: "Unidade Norte" };
  for (const uops of [[unit], [], [unit, { ...unit, id: "99999999-9999-4999-8999-999999999999", name: "Unidade Sul" }]]) {
    draft({ step: 1 });
    const m = await mount(FIVE[0], { uops });
    try {
      const seals = elements(m.container, (el) => el.localName === "span" && text(el) === "Única do pátio");
      assert.equal(seals.length, uops.length === 1 ? 1 : 0);
    } finally { await m.unmount(); }
  }
});

type Mounted = { readonly container: MiniDomElement; created: number; unmount(): Promise<void> };
async function mount(asRole: string, state: Server = {}): Promise<Mounted> {
  role = asRole;
  server = state;
  calls = [];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  const mounted: Mounted = {
    container,
    created: 0,
    async unmount() {
      await act(async () => root.unmount());
    },
  };
  const context = { tenantId: ORG, permissions: permissionsOf(asRole) };
  await act(async () => {
    root.render(<NovoProcessoModal context={context} onClose={() => undefined} onCreated={() => void (mounted.created += 1)} />);
  });
  await settle();
  return mounted;
}

function draft(overrides: Partial<typeof EMPTY_PROCESS_DRAFT> = {}): void {
  writeProcessDraft(processDraftKey(ORG), {
    ...EMPTY_PROCESS_DRAFT, step: 2, plate: "ABC1D23", brand: "Fabricante", model: "Modelo", color: "Cor", ownerName: "Proprietário Sintético", profileId: PROFILE, yardId: YARD,
    vehicleTypeId: TYPE, originAuthority: "Autoridade Municipal", removalDocumentNumber: "REM-0001", ...overrides,
  });
}
const button = (m: Mounted, label: string) => elements(m.container, (el) => el.localName === "button" && text(el).trim() === label)[0];
const chargeBox = (m: Mounted) => elements(m.container, (el) => el.localName === "section" && el.getAttribute("aria-label") === "Itens de cobrança da entrada")[0]!;
const checkbox = (m: Mounted) => elements(chargeBox(m), (el) => el.localName === "input")[0];
async function submit(m: Mounted): Promise<void> {
  const form = elements(m.container, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
async function toggle(m: Mounted, checked: boolean): Promise<void> {
  await act(async () => (propsOf(checkbox(m)!).onChange as (event: unknown) => void)({ target: { checked } }));
}
const posts = () => calls.filter((call) => call.method === "POST" && call.path === "/impound-processes");

test("T-REC-13a: os cinco perfis abrem e salvam com o item sugerido, sem pedir nada que o papel não possa ler", async () => {
  for (const asRole of FIVE) {
    draft();
    const m = await mount(asRole);
    assert.match(text(chargeBox(m)), /Remoção/, asRole);
    assert.equal(propsOf(checkbox(m)!).checked, true, `${asRole}: o item vem marcado`);
    await submit(m);
    assert.equal(m.created, 1, `${asRole}: salvou · ${text(m.container)}`);
    const [post] = posts();
    assert.deepEqual([post!.body.yard_id, post!.body.profile_id, post!.body.vehicle_type_id], [YARD, PROFILE, TYPE]);
    assert.deepEqual(
      post!.body.charge_items.map((item: any) => [item.kind, item.tariff_id, item.service_catalog_id, item.quantity, item.unit_amount]),
      [["REMOVAL", TARIFF, SERVICE, "1", "317.43"]],
      asRole,
    );
    const can = permissionsOf(asRole);
    const read = [...new Set(calls.filter((call) => call.method === "GET").map((call) => call.path))].sort();
    assert.deepEqual(
      read,
      ["/impound-processes/branch-options", can.includes("charging:read") ? "/impound-processes/entry-charge-preview" : "/impound-processes/entry-charge-suggestion", "/impound-processes/entry-options",
        ...(can.includes("suppliers:read") ? ["/suppliers"] : []),
        // Sem os prestadores não há como conferir de quem é o guincheiro.
        ...(can.includes("suppliers:read") && can.includes("tow_drivers:read") ? ["/tow-drivers"] : []),
        ...(can.includes("authority_credentials:manage") ? ["/authority-credentials"] : [])].sort(),
      `${asRole}: só as leituras que o papel tem`,
    );
    await m.unmount();
  }
});

test("T-REC-13b: Operador e Liberação veem valor e diária; sem ver preço, nenhuma quantia aparece", async () => {
  draft();
  const operator = await mount(NO_PRICE);
  const shown = text(operator.container);
  assert.match(shown, /Remoção, conforme a tabela do pátio/);
  assert.doesNotMatch(shown, /317|41,87|R\$|Valor|Cobrança\b(?! da)|[Dd]iária|prévia/, "nada de preço na tela");
  await operator.unmount();

  for (const asRole of ["legacy_yard_operator", "legacy_release_operator"]) {
    draft();
    const seer = await mount(asRole);
    assert.match(text(chargeBox(seer)), /R\$\s*317,43/, asRole);
    assert.match(text(chargeBox(seer)), /R\$\s*41,87/, asRole);
    await seer.unmount();
  }
});

test("T-REC-13c: sem tarifa de remoção, os cinco perfis salvam sem item", async () => {
  for (const asRole of FIVE) {
    draft();
    const m = await mount(asRole, { withRemoval: false });
    assert.equal(checkbox(m), undefined);
    await submit(m);
    assert.equal(m.created, 1, asRole);
    assert.equal("charge_items" in posts()[0]!.body, false);
    await m.unmount();
  }
});

test("T-REC-13d: desmarcar o item explica que a entrada precisa dele; marcar de novo volta ao normal", async () => {
  for (const asRole of ["legacy_yard_operator", "legacy_release_operator"]) {
    draft();
    const m = await mount(asRole);
    await toggle(m, false);
    assert.match(text(chargeBox(m)), /A entrada precisa deste item/);
    await toggle(m, true);
    assert.doesNotMatch(text(chargeBox(m)), /A entrada precisa deste item/);
    await submit(m);
    assert.equal(posts()[0]!.body.charge_items.length, 1);
    await m.unmount();
  }
});

test("T-REC-13e: erro na leitura mantém o rascunho e a janela; \"Tentar de novo\" traz o formulário de volta", async () => {
  draft();
  const m = await mount("legacy_yard_operator", { optionsFail: true });
  assert.match(text(m.container), /Não foi possível carregar os pátios e os perfis/);
  const kept = readProcessDraft(processDraftKey(ORG))!;
  assert.deepEqual([kept.plate, kept.yardId, kept.profileId, kept.step], ["ABC1D23", YARD, PROFILE, 2], "o rascunho não perdeu nada");
  server = {};
  await act(async () => (propsOf(button(m, "Tentar de novo")!).onClick as () => void)());
  await settle();
  assert.match(text(m.container), /ABC1D23/);
  await submit(m);
  assert.equal(m.created, 1);
  await m.unmount();
});

test("T-REC-13f: sem pátio e sem perfil, a tela diz o que fazer; pátio que saiu do acesso não vai escondido", async () => {
  draft();
  const noYard = await mount("legacy_yard_operator", { yards: [], profiles: [] });
  assert.match(text(noYard.container), /Nenhum pátio liberado para o seu acesso/);
  assert.match(text(noYard.container), /Peça ao administrador/);
  await noYard.unmount();

  draft({ step: 1 });
  const noProfile = await mount("legacy_yard_operator", { profiles: [] });
  assert.match(text(noProfile.container), /Nenhum perfil normativo ativo\. Peça ao gestor para cadastrar\./);
  await noProfile.unmount();

  draft({ yardId: "99999999-9999-4999-8999-999999999999" });
  const moved = await mount("legacy_yard_operator", { yards: [{ id: YARD, name: "Pátio Um" }, { id: YARD_2, name: "Pátio Dois" }] });
  await submit(moved);
  assert.equal(posts().length, 0, "sem pátio válido, nada é enviado");
  assert.match(text(moved.container), /Passo 2 de 3/);
  await moved.unmount();
});

test("T-REC-13g: sugestão que mudou no meio recarrega o item e avisa que nada foi gravado", async () => {
  draft();
  const m = await mount(NO_PRICE, { refuseCreate: "charge_items_forbidden" });
  const reads = () => calls.filter((call) => call.path === "/impound-processes/entry-charge-suggestion").length;
  const before = reads();
  await submit(m);
  assert.equal(m.created, 0);
  assert.match(text(m.container), /O item sugerido mudou\. Confira os itens de cobrança e salve de novo\. Nada foi gravado\./);
  assert.equal(reads(), before + 1, "a sugestão foi lida de novo");
  await m.unmount();
});
