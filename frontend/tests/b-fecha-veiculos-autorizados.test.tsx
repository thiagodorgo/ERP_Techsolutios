import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-FECHA-BOLETO-TRANSPORTE · F5a (Reboques com a autorização de transporte). A página é a REAL (blocos, gráfico, lista,
// detalhe, formulário) com a sessão guardada e o `fetch` como único dublê: um servidor de mentira em memória que
// responde como o `/api/v1/provider-vehicles` do trem (filtro `authorization`, `is_active`, `limit`, `total`, `PATCH`).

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
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionSnapshotProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { ReboquesPage } = await import("../src/modules/fleet/reboques/pages/ReboquesPage");
const { addDays, businessToday } = await import("../src/modules/fleet/reboques/reboques.adapter");

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const TODAY = businessToday();
type Status = "VALID" | "EXPIRING" | "EXPIRED" | "NONE";
type Vehicle = { id: string; plate: string; kind: string; supplierId: string | null; isActive: boolean; authorizedUntil: string | null; createdAt: string };
type Call = { method: string; url: string; body: Record<string, unknown> | null };

const endOfDay = (day: string) => `${day}T23:59:59.999-03:00`;
function statusOf(until: string | null): Status {
  if (!until) return "NONE";
  const day = until.slice(0, 10);
  if (day < TODAY) return "EXPIRED";
  return day <= addDays(TODAY, 2) ? "EXPIRING" : "VALID";
}
const dto = (v: Vehicle) => ({ ...v, branchId: null, authorizationStatus: statusOf(v.authorizedUntil) });
function vehicle(n: number, until: string | null, extra: Partial<Vehicle> = {}): Vehicle {
  return { id: `pveh-${n}`, plate: `TST${String(n).padStart(4, "0")}`, kind: "RAMPA", supplierId: null, isActive: true, authorizedUntil: until ? endOfDay(until) : null, createdAt: "2026-09-03T12:00:00.000Z", ...extra };
}

function installServer(initial: Vehicle[], options: { failPatch?: { status: number; reason: string } } = {}) {
  const vehicles = initial;
  const calls: Call[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, url, body });
    if (url.startsWith("/api/v1/parties/authorized-transporters")) {
      if (method === "POST") {
        if (body?.document === "000") return json({ error: { code: "PARTY_CONFLICT", reason: "duplicate_document" } }, 409);
        return json({ data: { id: "party-new", displayName: String(body!.display_name), document: "***" } }, 201);
      }
      return json({ data: [{ id: "party-1", displayName: "Transportadora Exemplo", document: "***.***.**1-**" }] });
    }
    if (url.startsWith("/api/v1/parties/")) return json({ data: { id: "party-1", displayName: "Transportadora Exemplo" } });
    if (url.startsWith("/api/v1/yards")) return json({ items: [{ id: "yard-1", name: "Pátio Central" }], pagination: { limit: 100, offset: 0, total: 1 } });
    if (url.startsWith("/api/v1/suppliers")) return json({ items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    const one = /^\/api\/v1\/provider-vehicles\/([^/?]+)$/.exec(url);
    if (one) {
      const current = vehicles.find((v) => v.id === one[1]);
      if (!current) return json({ error: { code: "PROVIDER_VEHICLE_NOT_FOUND", reason: "not_found" } }, 404);
      if (method === "PATCH") {
        if (options.failPatch) return json({ error: { code: "X", reason: options.failPatch.reason, message: "english text" } }, options.failPatch.status);
        if (body && "authorizedUntil" in body) current.authorizedUntil = body.authorizedUntil === null ? null : endOfDay(String(body.authorizedUntil));
        if (body && "supplierId" in body) current.supplierId = body.supplierId as string | null;
        if (body && "transporterPartyId" in body) Object.assign(current, { transporterPartyId: body.transporterPartyId });
        if (body?.renewAuthorization === true) current.authorizedUntil = endOfDay(addDays(TODAY, 7));
      }
      return json(dto(current));
    }
    if (url.startsWith("/api/v1/provider-vehicles?") || url === "/api/v1/provider-vehicles") {
      const query = new URL(url, "http://local").searchParams;
      const limit = Number(query.get("limit") ?? 20);
      const rows = vehicles
        .filter((v) => query.get("is_active") === null || String(v.isActive) === query.get("is_active"))
        .filter((v) => query.get("authorization") === null || statusOf(v.authorizedUntil).toLowerCase() === query.get("authorization"))
        .map(dto);
      return json({ items: rows.slice(0, limit), pagination: { limit, offset: 0, total: rows.length } });
    }
    return json({ error: { code: "NOT_FOUND" } }, 404);
  }) as typeof fetch;
  return { vehicles, calls, listCalls: () => calls.filter((c) => c.method === "GET" && c.url.includes("/provider-vehicles?")), patches: () => calls.filter((c) => c.method === "PATCH") };
}

const ALL_PERMISSIONS = ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"];

async function mount(permissions: readonly string[], route = "/cadastros/reboques") {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "ten-industrial-01", tenantName: "Pátio Sul", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Unidade Sul", role: "Gestor Operacional", permissions: [...permissions], enabledModules: ["work-orders"], scope: "branch" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [route] },
        React.createElement(AuthProvider, null, React.createElement(TenantProvider, null, React.createElement(PermissionSnapshotProvider, { navigation: { effectivePermissions: [...permissions], allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")), loading: false, error: null, refetch: async () => undefined } }, React.createElement(ReboquesPage)))),
      ),
    );
  });
  await settle();
  return {
    container,
    async unmount() {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button");
const buttonWith = (root: MiniDomElement, label: RegExp) => buttons(root).find((el) => label.test(text(el)));
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => {
    (propsOf(el).onClick as (event?: unknown) => void)({ preventDefault() {} });
  });
  await settle();
}
const blockOf = (root: MiniDomElement, label: string) => buttons(root).find((el) => hasClass(el, "pat-kpi") && text(el).includes(label));
const bodyRows = (root: MiniDomElement) => elements(root, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row"));
const plates = (root: MiniDomElement) => bodyRows(root).map((row) => /TST\d{4}/.exec(text(row))?.[0]).filter(Boolean);
async function openRow(root: MiniDomElement, plate: string) {
  const row = bodyRows(root).find((el) => text(el).includes(plate));
  assert.ok(row, `linha ${plate} ausente`);
  await act(async () => {
    (propsOf(row).onClick as () => void)();
  });
  await settle();
}

test("T-10 · CA-09: blocos de validade filtram, linha abre detalhe, renovar chama o servidor uma vez", async () => {
  const server = installServer([
    vehicle(1, addDays(TODAY, 1)),
    vehicle(2, addDays(TODAY, 30)),
    vehicle(3, addDays(TODAY, -3)),
    vehicle(4, null),
    vehicle(5, null),
    vehicle(6, null, { isActive: false }),
  ]);
  const page = await mount(ALL_PERMISSIONS);
  try {
    await click(buttonWith(page.container, /Autorização de transporte/));
    for (const [label, total] of [["Vigente", "1"], ["Vencendo", "1"], ["Vencida", "1"], ["Sem autorização", "2"]] as const) {
      const block = blockOf(page.container, label);
      assert.ok(block, `bloco ${label} ausente`);
      // Com 1 o rótulo é singular; o `(?!s)` impede que "1 Vigentes" passe por "1 Vigente".
      assert.match(text(block), new RegExp(`${total}\\s*${label}(?!s)`), `${label} usa o total do servidor, só de ativos`);
    }
    assert.ok(server.listCalls().some((c) => c.url.includes("authorization=none") && c.url.includes("is_active=true") && c.url.includes("limit=1")), "o número do bloco vem de uma consulta ao servidor");
    assert.equal(plates(page.container).length, 6, "controle: sem filtro, as 6 linhas");

    await click(blockOf(page.container, "Sem autorização"));
    assert.ok(server.listCalls().some((c) => c.url.includes("authorization=none") && c.url.includes("limit=100")), "o bloco busca a lista já filtrada no servidor");
    assert.deepEqual(plates(page.container).sort(), ["TST0004", "TST0005"], "só os ativos sem autorização");
    assert.match(text(page.container), /Filtro: Sem autorização/);
    assert.equal(propsOf(blockOf(page.container, "Sem autorização")!)["aria-pressed"], true);

    const clear = buttons(page.container).find((el) => el.getAttribute("aria-label") === "Limpar filtro");
    await click(clear);
    assert.equal(plates(page.container).length, 6, "o filtro sai com um clique");

    await click(blockOf(page.container, "Vigente"));
    assert.deepEqual(plates(page.container), ["TST0002"]);
    await openRow(page.container, "TST0002");
    assert.match(text(page.container), /Autorizado até/);
    const before = server.patches().length;
    await click(buttonWith(page.container, /Renovar por 7 dias/));
    const patches = server.patches().slice(before);
    assert.equal(patches.length, 1, "renovar chama o servidor uma vez");
    assert.deepEqual(patches[0]!.body, { renewAuthorization: true }, "o corpo leva só renewAuthorization");
  } finally {
    await page.unmount();
  }
});

test("T-11 · CA-10: sem permissão de alterar ou com reboque inativo não há Renovar; 422 em português", async () => {
  const read = installServer([vehicle(1, addDays(TODAY, 1))]);
  const readOnly = await mount(["provider_vehicles:read"]);
  try {
    await openRow(readOnly.container, "TST0001");
    assert.equal(buttonWith(readOnly.container, /Renovar/), undefined, "sem provider_vehicles:update não há Renovar");
    assert.equal(buttonWith(readOnly.container, /Editar/), undefined);
    assert.equal(read.patches().length, 0);
  } finally {
    await readOnly.unmount();
  }

  installServer([vehicle(2, addDays(TODAY, 1), { isActive: false })]);
  const inactive = await mount(ALL_PERMISSIONS);
  try {
    await openRow(inactive.container, "TST0002");
    assert.ok(buttonWith(inactive.container, /Editar/), "controle: quem pode alterar vê Editar");
    assert.equal(buttonWith(inactive.container, /Renovar/), undefined, "reboque inativo não tem Renovar");
  } finally {
    await inactive.unmount();
  }

  installServer([vehicle(3, addDays(TODAY, 30))], { failPatch: { status: 422, reason: "renewal_not_due" } });
  const refused = await mount(ALL_PERMISSIONS);
  try {
    await openRow(refused.container, "TST0003");
    await click(buttonWith(refused.container, /Renovar por 7 dias/));
    const alert = elements(refused.container, (el) => el.getAttribute("role") === "alert")[0];
    assert.ok(alert, "a recusa aparece");
    assert.match(text(alert), /renovação a encurtaria/);
    assert.doesNotMatch(text(alert), /english text|Não foi possível concluir a operação/, "texto em português por motivo, não o genérico por status");
  } finally {
    await refused.unmount();
  }
});

test("T-14 · CA-12: sem data aparece como Sem autorização, sem Renovar e com ajuda", async () => {
  installServer([vehicle(1, null), vehicle(2, addDays(TODAY, 30))]);
  const page = await mount(ALL_PERMISSIONS);
  try {
    const row = bodyRows(page.container).find((el) => text(el).includes("TST0001"));
    assert.ok(row);
    assert.match(text(row), /Sem autorização/, "o selo da coluna");
    await click(buttonWith(page.container, /Autorização de transporte/));
    assert.match(text(blockOf(page.container, "Sem autorização")!), /1\s*Sem autorização/, "o bloco");
    await openRow(page.container, "TST0001");
    assert.match(text(page.container), /Autorizado até\s*Sem autorização/, "o detalhe");
    assert.equal(buttonWith(page.container, /Renovar/), undefined, "o caminho é editar e informar a data");
    await click(buttonWith(page.container, /Editar/));
    assert.match(text(page.container), /Sem data, o reboque não pode retirar veículo\./, "a ajuda no formulário");
  } finally {
    await page.unmount();
  }
});

test("T-15 · CA-13: bloco Sem autorização usa o total do servidor e o filtro do endereço", async () => {
  const many = Array.from({ length: 130 }, (_, index) => vehicle(index + 1, null));
  const server = installServer([...many, vehicle(900, addDays(TODAY, 30))]);
  const page = await mount(ALL_PERMISSIONS, "/cadastros/reboques?autorizacao=sem");
  try {
    await click(buttonWith(page.container, /Autorização de transporte/));
    assert.match(text(blockOf(page.container, "Sem autorização")!), /130\s*Sem autorização/, "o bloco mostra os 130, não os 100 carregados");
    assert.ok(server.listCalls().some((c) => c.url.includes("authorization=none") && c.url.includes("limit=100")), "o endereço abre a lista já filtrada no servidor");
    assert.equal(propsOf(blockOf(page.container, "Sem autorização")!)["aria-pressed"], true);
    assert.equal(text(elements(page.container, (el) => hasClass(el, "fleet-list-note") && text(el).startsWith("mostrando"))[0]!), "mostrando os primeiros 100 de 130 — refine a busca", "a janela carregada é a de 100, e o total é o dos reboques sem autorização, não o da lista inteira");
  } finally {
    await page.unmount();
  }
});

test("T-15 · CA-13: lista que cabe na janela segue com a contagem simples, sem aviso de corte", async () => {
  installServer([vehicle(1, null), vehicle(2, addDays(TODAY, 30))]);
  const page = await mount(ALL_PERMISSIONS);
  try {
    const notes = elements(page.container, (el) => hasClass(el, "fleet-list-note")).map(text);
    assert.ok(notes.includes("2 registro(s)"), `contagem da lista: ${notes.join(" | ")}`);
    assert.ok(notes.every((note) => !note.includes("mostrando os primeiros")), "sem corte, sem aviso");
  } finally {
    await page.unmount();
  }
});

test("T-16 · CA-14: editar de novo abre a validade recém-salva", async () => {
  const first = addDays(TODAY, 20);
  const second = addDays(TODAY, 40);
  installServer([vehicle(1, first)]);
  const page = await mount(ALL_PERMISSIONS);
  try {
    await openRow(page.container, "TST0001");
    await click(buttonWith(page.container, /Editar/));
    const input = () => elements(dom.doc.body, (el) => el.getAttribute("id") === "reboque-authorized-until")[0]!;
    assert.equal(propsOf(input()).value, first, "controle: a primeira edição abre a data gravada");
    await act(async () => {
      (propsOf(input()).onChange as (event: unknown) => void)({ target: { value: second } });
    });
    const form = elements(dom.doc.body, (el) => el.localName === "form")[0]!;
    await act(async () => {
      await (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} });
    });
    await settle();
    await click(buttonWith(page.container, /Editar/));
    assert.equal(propsOf(input()).value, second, "a segunda edição abre a data nova, não a antiga");
  } finally {
    await page.unmount();
  }
});

test("T-18 · CA-16: editar outro campo não envia a validade", async () => {
  const day = addDays(TODAY, 20);
  const server = installServer([vehicle(1, day, { supplierId: "sup-a" })]);
  const page = await mount(ALL_PERMISSIONS);
  const input = () => elements(dom.doc.body, (el) => el.getAttribute("id") === "reboque-authorized-until")[0]!;
  const submit = async () => {
    const form = elements(dom.doc.body, (el) => el.localName === "form")[0]!;
    await act(async () => {
      await (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} });
    });
    await settle();
  };
  try {
    await openRow(page.container, "TST0001");

    await click(buttonWith(page.container, /Editar/));
    const supplier = elements(dom.doc.body, (el) => el.getAttribute("id") === "reboque-supplier")[0]!;
    await act(async () => {
      (propsOf(supplier).onChange as (event: unknown) => void)({ target: { value: "sup-b" } });
    });
    await submit();
    assert.deepEqual(server.patches().at(-1)!.body, { supplierId: "sup-b" }, "só o fornecedor: sem authorizedUntil e sem isActive");

    await click(buttonWith(page.container, /Editar/));
    await act(async () => {
      (propsOf(input()).onChange as (event: unknown) => void)({ target: { value: "" } });
    });
    await submit();
    assert.deepEqual(server.patches().at(-1)!.body, { authorizedUntil: null, expected_authorized_until: day }, "apagar a data envia null e a validade que a tela leu");

    await click(buttonWith(page.container, /Editar/));
    const next = addDays(TODAY, 50);
    await act(async () => {
      (propsOf(input()).onChange as (event: unknown) => void)({ target: { value: next } });
    });
    await submit();
    assert.deepEqual(server.patches().at(-1)!.body, { authorizedUntil: next, expected_authorized_until: null }, "mudar a data envia o dia e a validade que a tela leu");
  } finally {
    await page.unmount();
  }
});

test("T-19 · CA-17: gráfico de vencimentos filtra a lista e some quando a lista está cortada", async () => {
  const day = addDays(TODAY, 2);
  installServer([vehicle(1, day), vehicle(2, day), vehicle(3, day, { isActive: false }), vehicle(4, addDays(TODAY, 4)), vehicle(5, addDays(TODAY, 30))]);
  const page = await mount(ALL_PERMISSIONS);
  try {
    const columns = () => elements(page.container, (el) => el.localName === "button" && hasClass(el, "ui-column-bars__column"));
    assert.equal(columns().length, 7, "uma coluna por dia, de hoje a hoje + 6");
    const target = columns().find((el) => /2 reboque/.test(el.getAttribute("aria-label") ?? ""));
    assert.ok(target, "o dia com 2 ativos (o inativo não conta)");
    await click(target);
    assert.deepEqual(plates(page.container).sort(), ["TST0001", "TST0002"], "só os ativos que vencem no dia");
    assert.match(text(page.container), /Filtro: vencem em/);
    await click(columns().find((el) => /2 reboque/.test(el.getAttribute("aria-label") ?? "")));
    assert.equal(plates(page.container).length, 5, "clicar de novo volta");
  } finally {
    await page.unmount();
  }

  const many = Array.from({ length: 130 }, (_, index) => vehicle(index + 1, addDays(TODAY, 1)));
  installServer(many);
  const cut = await mount(ALL_PERMISSIONS);
  try {
    assert.equal(elements(cut.container, (el) => hasClass(el, "ui-column-bars")).length, 0, "com mais reboques no servidor do que na tela, o gráfico não aparece");
  } finally {
    await cut.unmount();
  }
});

test("A busca lateral abre o detalhe do reboque e a edição lê a validade atual", async () => {
  const first = vehicle(1, addDays(TODAY, 1));
  const server = installServer([first, vehicle(2, null)]);
  const page = await mount([...ALL_PERMISSIONS, "screen:registry.providerVehicles"]);
  try {
    const results = await findPaletteItems("tst0001");
    assert.deepEqual(results.map(({ id }) => id), ["pveh-1"]);
    await act(() => results[0]!.open());
    await settle();
    const detailReads = () => server.calls.filter(({ url }) => url === "/api/v1/provider-vehicles/pveh-1").length;
    assert.equal(detailReads(), 1);
    assert.equal(elements(page.container, (item) => item.getAttribute("placeholder") === "Buscar reboques…").length, 0);

    const newDate = addDays(TODAY, 5);
    first.authorizedUntil = endOfDay(newDate);
    await click(buttonWith(page.container, /Editar/));
    assert.equal(detailReads(), 2);
    const date = elements(dom.doc.body, (item) => item.getAttribute("id") === "reboque-authorized-until")[0];
    assert.ok(date);
    assert.equal(propsOf(date).value, newDate);
  } finally {
    await page.unmount();
  }
  assert.deepEqual(await findPaletteItems("tst0001"), []);

  const denied = await mount([]);
  try {
    assert.deepEqual(await findPaletteItems("tst0001"), [], "sem leitura não oferece reboques na busca lateral");
  } finally {
    await denied.unmount();
  }
});

const TRANSPORTER_KEY = "parties:screen_authorized_transporters";
const transporterCalls = (server: ReturnType<typeof installServer>) => server.calls.filter((c) => c.url.includes("/parties/authorized-transporters"));
const selectOf = (root: MiniDomElement, id: string) => elements(root, (el) => el.localName === "select" && el.getAttribute("id") === id)[0];
const inputOf = (root: MiniDomElement, id: string) => elements(root, (el) => el.localName === "input" && el.getAttribute("id") === id)[0];
async function change(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target: { value } });
  });
  await settle();
}
async function submitForm(root: MiniDomElement, label: RegExp) {
  const form = elements(root, (el) => el.localName === "form" && buttons(el).some((b) => label.test(text(b))))[0];
  assert.ok(form, "formulário ausente");
  await act(async () => {
    (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} });
  });
  await settle();
}

async function reopen(root: MiniDomElement) {
  if (!buttonWith(root, /Editar/)) await openRow(root, "TST0001");
  await click(buttonWith(root, /Editar/));
}

test("T-12 · CA-11: seletor de transportador só com a chave de tela do transportador", async () => {
  const without = installServer([vehicle(1, addDays(TODAY, 30), { supplierId: "sup-1" })]);
  const plain = await mount(ALL_PERMISSIONS);
  try {
    await openRow(plain.container, "TST0001");
    await click(buttonWith(plain.container, /Editar/));
    assert.ok(!selectOf(plain.container, "reboque-transporter"), "sem a chave o seletor não existe");
    assert.ok(!buttonWith(plain.container, /Novo transportador/), "sem a chave não há Novo transportador");
    assert.equal(transporterCalls(without).length, 0, "sem a chave, zero requisição");
  } finally {
    await plain.unmount();
  }

  const server = installServer([vehicle(1, addDays(TODAY, 30), { supplierId: "sup-1" })]);
  const page = await mount([...ALL_PERMISSIONS, TRANSPORTER_KEY, "parties:read"]);
  try {
    await openRow(page.container, "TST0001");
    assert.match(text(page.container), /Sem proprietário ligado/);
    await click(buttonWith(page.container, /Editar/));
    assert.match(text(selectOf(page.container, "reboque-transporter")!), /Transportadora Exemplo/);
    await change(selectOf(page.container, "reboque-transporter"), "party-1");
    await submitForm(page.container, /Salvar alterações/);
    assert.deepEqual(server.patches().at(-1)!.body, { transporterPartyId: "party-1" }, "só o que mudou");

    // Sem mudar nada não vai o campo; "Sem transportador" retira com null.
    await reopen(page.container);
    const count = server.patches().length;
    await submitForm(page.container, /Salvar alterações/);
    assert.equal(server.patches().length, count, "nada mudou, nenhum PATCH");
    await reopen(page.container);
    await change(selectOf(page.container, "reboque-transporter"), "");
    await submitForm(page.container, /Salvar alterações/);
    assert.deepEqual(server.patches().at(-1)!.body, { transporterPartyId: null });
  } finally {
    await page.unmount();
  }
});

test("T-12b · Novo transportador: cria, escolhe o criado e traduz a recusa", async () => {
  const server = installServer([]);
  const page = await mount([...ALL_PERMISSIONS, TRANSPORTER_KEY]);
  try {
    await click(buttonWith(page.container, /Novo reboque/));
    await click(buttonWith(page.container, /Novo transportador/));
    await submitForm(page.container, /Salvar transportador/);
    assert.match(text(page.container), /Informe nome, documento, telefone e e-mail/);
    assert.equal(server.calls.filter((c) => c.method === "POST").length, 0);
    await change(inputOf(page.container, "transporter-name"), "Novo Transportador");
    await change(inputOf(page.container, "transporter-document"), "000");
    await change(inputOf(page.container, "transporter-phone"), "0000000000");
    await change(inputOf(page.container, "transporter-email"), "contato@exemplo.test");
    await submitForm(page.container, /Salvar transportador/);
    assert.match(text(page.container), /Já existe uma pessoa com este documento/);
    await change(inputOf(page.container, "transporter-document"), "111");
    await submitForm(page.container, /Salvar transportador/);
    assert.ok(!buttonWith(page.container, /Salvar transportador/), "o pop-up fecha");
    assert.equal(propsOf(selectOf(page.container, "reboque-transporter")!).value, "party-new");
    const post = server.calls.filter((c) => c.method === "POST").at(-1)!;
    assert.deepEqual(post.body!.contacts, [{ kind: "PHONE", source: "OPERATOR", phone: "0000000000" }, { kind: "EMAIL", source: "OPERATOR", email: "contato@exemplo.test" }]);
  } finally {
    await page.unmount();
  }
});
