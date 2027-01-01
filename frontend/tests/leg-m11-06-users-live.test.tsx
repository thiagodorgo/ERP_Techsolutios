import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, serialize, text, MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M11-06 — VOLTA do PR #714 (conf-pr714-seg-1-90; estudo estudo-falha-pr714-2). Usuários REAL (`UsersPage`) montada
// com os provedores reais e o hook real (`useUsers` → `listUsersFromApi` → `fetch`), no DOM mínimo da trilha. A rede é o
// único dublê. Prende por comportamento executado (eventos chamados nas props que o React registrou, não SSR):
//   A3 — a linha é focável (tabindex 0, aria-expanded); Enter abre e fecha, Espaço abre (sem rolar a página), Escape
//        fecha; um detalhe aberto por vez;
//   A2 — falha da atualização em segundo plano mantém a lista e acende a faixa "Dados desatualizados" com a hora da
//        última carga boa; "Tentar novamente" com sucesso limpa a faixa; 403 tira a lista;
//   A1 — na ficha (aparência C) o acesso de technician/viewer/perfis do sistema antigo sai da definição REAL do servidor;
//        perfil sem definição sai "indisponível", nunca "sem acesso"; perfil de plataforma é explicado à parte.
// Foco nativo e altura de 44 px são prova do navegador (Playwright), no diário do dev.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: MiniDomElement });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { formatClockTime } = await import("../src/components/patterns/StaleDataBanner");
const { listRoleDefinitions } = await import("../../src/modules/core-saas/permissions/catalog");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-usuarios-volta";
const PERMISSIONS = ["users.read", "users.manage", "roles.manage"];

const USERS_DTO = [
  { id: "u-ana", name: "Ana Gestora", email: "ana@exemplo.invalid", roles: ["manager"], status: "active", createdAt: "2026-01-10T13:00:00.000Z" },
  { id: "u-bia", name: "Bia Consulta", email: "bia@exemplo.invalid", roles: ["viewer"], status: "active", createdAt: "2026-01-11T13:00:00.000Z" },
  { id: "u-caio", name: "Caio Unidade", email: "caio@exemplo.invalid", roles: ["legacy_unit_manager"], status: "active", createdAt: "2026-01-12T13:00:00.000Z" },
  { id: "u-davi", name: "Davi Plataforma", email: "davi@exemplo.invalid", roles: ["super_admin"], status: "active", createdAt: "2026-01-13T13:00:00.000Z" },
  { id: "u-eva", name: "Eva Desconhecida", email: "eva@exemplo.invalid", roles: ["perfil_que_nao_veio"], status: "active", createdAt: "2026-01-14T13:00:00.000Z" },
];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let usersMode: "ok" | "fail" | "forbidden" = "ok";
let usersPayload = USERS_DTO;
let grantRequests: Array<(response: Response) => void> = [];
const calls: string[] = [];

function installFetch({ rolesForbidden = false, users = USERS_DTO }: { readonly rolesForbidden?: boolean; readonly users?: typeof USERS_DTO } = {}) {
  calls.length = 0;
  usersMode = "ok";
  usersPayload = users;
  grantRequests = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (/^\/users\/[^/]+\/permission-grants$/.test(url)) {
      return new Promise<Response>((resolve) => grantRequests.push(resolve));
    }
    if (/^\/users(\?|$)/.test(url)) {
      if (usersMode === "fail") return json(500, { error: { code: "INTERNAL", reason: "internal", message: "falha simulada" } });
      if (usersMode === "forbidden") return json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "sem permissão" } });
      const query = new URL(url, "http://localhost").searchParams;
      const limit = Number(query.get("limit") ?? 20);
      const offset = Number(query.get("offset") ?? 0);
      return json(200, { data: usersPayload.slice(offset, offset + limit), pagination: { limit, offset, total: usersPayload.length } });
    }
    if (/^\/roles(\?|$)/.test(url)) {
      return rolesForbidden
        ? json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "sem permissão" } })
        : json(200, { data: listRoleDefinitions() });
    }
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seed(appearance: "A" | "B" | "C" | null, backendRoles?: string[], permissionKeys = PERMISSIONS) {
  dom.storage.clear();
  setStoredAuthSession({
    ...mockSession,
    user: {
      ...mockSession.user,
      roles: permissionKeys === PERMISSIONS ? mockSession.user.roles : ["Administrador"],
      permissions: [...permissionKeys],
      ...(backendRoles ? { backendRoles } : {}),
    },
  });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Administrador", permissions: permissionKeys, enabledModules: ["users"], scope: "tenant" }),
  );
  if (appearance) dom.storage.set(`techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`, JSON.stringify({ usuarios: appearance }));
}

async function mount(appearance: "A" | "B" | "C" | null = null, backendRoles?: string[], rolesForbidden = false, permissionKeys = PERMISSIONS, users = USERS_DTO) {
  seed(appearance, backendRoles, permissionKeys);
  installFetch({ rolesForbidden, users });
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/users"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))));
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("P-USERS: tela carrega as páginas reais antes de filtrar e paginar 105 pessoas", async () => {
  const users = Array.from({ length: 105 }, (_, i) => ({ ...USERS_DTO[1], id: `p-${i}`, name: `Pessoa ${String(i).padStart(3, "0")}`, email: `p${i}@example.invalid` }));
  const m = await mount("A", undefined, false, PERMISSIONS, users);
  try {
    assert.ok(calls.includes("GET /users?limit=100"));
    assert.ok(calls.includes("GET /users?limit=100&offset=100"));
    assert.match(text(m.container), /de 105/);
    assert.doesNotMatch(text(m.container), /primeiros 100/);
  } finally { await m.unmount(); }
});

const rows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row") && el.hasAttribute("aria-expanded"));
const rowOf = (container: MiniDomNode, name: string) => rows(container).find((el) => text(el).includes(name));
const detailRows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-detail-row"));
const staleBanner = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("data-state") === "stale")[0];

async function key(el: MiniDomElement | undefined, name: string) {
  assert.ok(el, `linha para a tecla ${name} não encontrada`);
  const onKeyDown = propsOf(el).onKeyDown as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onKeyDown, "function", "a linha precisa reagir ao teclado (onKeyDown)");
  let prevented = false;
  await act(async () => {
    onKeyDown!({ key: name, preventDefault() { prevented = true; }, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
  return { prevented };
}

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

/** O auto-refresh da tela (useAutoRefresh) registra um intervalo; o mini-DOM o captura e o teste dispara o tick. */
async function backgroundTick() {
  const live = dom.intervals.filter((entry) => entry.fn);
  assert.ok(live.length > 0, "auto-refresh não registrou intervalo");
  await act(async () => {
    for (const entry of live) entry.fn!();
  });
  await settle();
}

test("controle de chamado aparece somente para administrador nas três aparências", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    for (const role of ["tenant_admin", "manager", "operator", "super_admin", "platform_admin"]) {
      const page = await mount(appearance, [role]);
      try {
        await key(rowOf(page.container, "Ana Gestora"), "Enter");
        const buttons = elements(page.container, (el) => el.localName === "button" && text(el).trim() === "Inserir chamado");
        assert.equal(buttons.length, role === "tenant_admin" ? 1 : 0, `${appearance}: ${role}`);
      } finally { await page.unmount(); }
    }
  }
});

test("diálogo de chamado trata carga, erro, 403, repetição e resposta tardia nas três aparências", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const page = await mount(appearance, ["tenant_admin"]);
    try {
      await key(rowOf(page.container, "Ana Gestora"), "Enter");
      const open = () => press(elements(page.container, (el) => el.localName === "button" && text(el).trim() === "Inserir chamado")[0]);
      const trigger = elements(page.container, (el) => el.localName === "button" && text(el).trim() === "Inserir chamado")[0];
      trigger.focus();
      await open();
      assert.equal(dom.doc.activeElement.getAttribute("aria-label"), "Fechar", "foco entra no diálogo");
      assert.match(text(page.container), /Consultando liberação/);
      assert.equal(grantRequests.length, 1);
      await act(async () => grantRequests.shift()!(json(500, { error: { code: "INTERNAL", message: "falha" } })));
      await settle();
      assert.match(text(page.container), /Não foi possível consultar a liberação/);
      await press(elements(page.container, (el) => el.localName === "button" && text(el).trim() === "Tentar novamente")[0]);
      assert.match(text(page.container), /Consultando liberação/);
      await act(async () => grantRequests.shift()!(json(403, { error: { code: "FORBIDDEN", message: "sem permissão" } })));
      await settle();
      assert.match(text(page.container), /Acesso não permitido/);
      assert.doesNotMatch(text(page.container), /Consultando liberação|Acesso efetivo:/);
      assert.equal(elements(page.container, (el) => el.localName === "button" && ["Tentar novamente", "Ligar", "Desligar"].includes(text(el).trim())).length, 0, "sem permissão não há o que repetir nem ligar");
      await press(elements(page.container, (el) => el.localName === "button" && text(el).trim() === "Fechar")[0]);
      await open();
      const oldResponse = grantRequests.shift()!;
      await press(elements(page.container, (el) => el.localName === "button" && text(el).trim() === "Fechar")[0]);
      assert.equal(dom.doc.activeElement, trigger, "foco volta ao acionador");
      await open();
      assert.equal(grantRequests.length, 1);
      await act(async () => oldResponse(json(200, { data: [] })));
      await settle();
      assert.match(text(page.container), /Consultando liberação/, "resposta do diálogo fechado não altera o novo");
      await act(async () => grantRequests.shift()!(json(200, { data: [] })));
      await settle();
      assert.match(text(page.container), /Acesso efetivo:/);
    } finally { await page.unmount(); }
  }
});

test("[A3] a linha é focável e o teclado abre/fecha o detalhe: Enter, Espaço, Escape; um aberto por vez", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(rows(container).length, USERS_DTO.length, serialize(container).slice(0, 400));
    const ana = rowOf(container, "Ana Gestora");
    assert.equal(ana?.getAttribute("tabindex"), "0", "linha focável");
    assert.equal(ana?.getAttribute("aria-expanded"), "false");
    assert.equal(detailRows(container).length, 0);

    const enter = await key(rowOf(container, "Ana Gestora"), "Enter");
    assert.equal(enter.prevented, true);
    assert.equal(rowOf(container, "Ana Gestora")?.getAttribute("aria-expanded"), "true", "Enter abre");
    assert.equal(detailRows(container).length, 1);

    await key(rowOf(container, "Ana Gestora"), "Enter");
    assert.equal(rowOf(container, "Ana Gestora")?.getAttribute("aria-expanded"), "false", "Enter de novo fecha");
    assert.equal(detailRows(container).length, 0);

    const space = await key(rowOf(container, "Ana Gestora"), " ");
    assert.equal(space.prevented, true, "Espaço não rola a página");
    assert.equal(rowOf(container, "Ana Gestora")?.getAttribute("aria-expanded"), "true", "Espaço abre");

    await key(rowOf(container, "Ana Gestora"), "Escape");
    assert.equal(rowOf(container, "Ana Gestora")?.getAttribute("aria-expanded"), "false", "Escape fecha");
    assert.equal(detailRows(container).length, 0);

    await key(rowOf(container, "Ana Gestora"), "Enter");
    await key(rowOf(container, "Bia Consulta"), "Enter");
    assert.equal(rowOf(container, "Ana Gestora")?.getAttribute("aria-expanded"), "false", "abrir outra fecha a primeira");
    assert.equal(rowOf(container, "Bia Consulta")?.getAttribute("aria-expanded"), "true");
    assert.equal(detailRows(container).length, 1, "um detalhe aberto por vez");

    // Tecla qualquer não mexe no detalhe.
    const other = await key(rowOf(container, "Bia Consulta"), "a");
    assert.equal(other.prevented, false);
    assert.equal(rowOf(container, "Bia Consulta")?.getAttribute("aria-expanded"), "true");
  } finally {
    await unmount();
  }
});

test("[A2] falha em segundo plano mantém a lista e mostra 'Dados desatualizados' com a hora da última carga boa; o retry limpa", async () => {
  const before = new Date().toISOString();
  const { container, unmount } = await mount();
  const afterLoad = new Date().toISOString();
  try {
    assert.equal(rows(container).length, USERS_DTO.length);
    assert.equal(staleBanner(container), undefined, "sem faixa com dado fresco");

    usersMode = "fail";
    await backgroundTick();
    assert.equal(rows(container).length, USERS_DTO.length, "a última carga boa continua na tela");
    const banner = staleBanner(container);
    assert.ok(banner, `faixa de dados desatualizados ausente: ${serialize(container).slice(0, 600)}`);
    const shown = /última atualização às (\d\d:\d\d)/.exec(text(banner))?.[1];
    assert.ok(shown && [formatClockTime(before), formatClockTime(afterLoad)].includes(shown), `hora da carga boa: ${text(banner)}`);
    assert.equal(elements(container, (el) => el.getAttribute("role") === "alert").length, 0, "falha em segundo plano não vira banner de erro");

    // Retry que falha de novo: a lista continua e a faixa também.
    const retry = elements(banner, (el) => el.localName === "button" && text(el).trim() === "Tentar novamente")[0];
    await press(retry);
    assert.equal(rows(container).length, USERS_DTO.length);
    assert.ok(staleBanner(container));

    // Retry com sucesso: dados novos, faixa some.
    usersMode = "ok";
    usersPayload = USERS_DTO.slice(0, 2);
    await press(elements(staleBanner(container)!, (el) => el.localName === "button")[0]);
    assert.equal(staleBanner(container), undefined, "sucesso limpa a faixa");
    assert.equal(rows(container).length, 2);
  } finally {
    await unmount();
  }
});

test("[A2] primeira carga que falha é erro (sem faixa e sem última carga); 403 em segundo plano tira a lista", async () => {
  seed(null);
  const first = await (async () => {
    const m = await mount();
    return m;
  })();
  try {
    usersMode = "forbidden";
    await backgroundTick();
    assert.equal(rows(first.container).length, 0, "403 tira a lista mesmo com dado na tela");
    assert.equal(staleBanner(first.container), undefined);
    const alert = elements(first.container, (el) => el.getAttribute("data-state") === "forbidden")[0];
    assert.ok(alert, "estado de acesso não permitido");
    assert.match(text(alert), /Acesso não permitido/);
  } finally {
    await first.unmount();
  }

  dom.storage.clear();
  const second = await (async () => {
    seed(null);
    installFetch();
    usersMode = "fail";
    dom.intervals.length = 0;
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    await act(async () => {
      root.render(h(MemoryRouter, { initialEntries: ["/users"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))));
    });
    await settle();
    return { container, root };
  })();
  try {
    assert.equal(staleBanner(second.container), undefined, "sem carga boa não há faixa de desatualizado");
    assert.match(text(second.container), /Não foi possível carregar os usuários\./);
  } finally {
    await act(async () => second.root.unmount());
    dom.doc.body.removeChild(second.container);
  }
});

test("[A1] ficha unificada explica o acesso pela definição real: viewer e perfil antigo têm acesso; desconhecido é indisponível; plataforma à parte", async () => {
  const { container, unmount } = await mount("C");
  try {
    assert.equal(elements(container, (el) => el.getAttribute("data-aparencia") === "B").length, 1);
    const detailText = async (name: string) => {
      await press(rowOf(container, name));
      const detail = detailRows(container)[0];
      assert.ok(detail, `detalhe de ${name} não abriu`);
      return text(detail);
    };

    const bodies = new Map<string, string>();
    for (const name of ["Bia Consulta", "Caio Unidade"]) {
      const body = await detailText(name);
      bodies.set(name, body);
      assert.match(body, /O que este acesso permite/);
      const altera = /Altera:\s*([^:]*?)(Só consulta|$)/.exec(body)?.[1]?.trim();
      const consulta = /Só consulta:\s*([^:]*?)(Outras permissões|Sessões abertas|$)/.exec(body)?.[1]?.trim();
      assert.ok(altera !== undefined && consulta !== undefined, body);
      assert.ok(!(altera === "—" && consulta === "—"), `${name}: a ficha não pode negar o acesso que o servidor concede (${body})`);
      assert.doesNotMatch(body, /Acesso indisponível|Resumo incompleto/);
    }

    const caio = bodies.get("Caio Unidade") ?? "";
    assert.match(caio, /Pátios/, "o gestor de unidade do sistema antigo mexe em Pátios");

    const eva = await detailText("Eva Desconhecida");
    assert.match(eva, /Acesso indisponível: a definição de Perfil sem definição não veio do servidor\./);
    assert.doesNotMatch(eva, /perfil_que_nao_veio/, "a chave técnica não chega à tela (VOLTA visual V1, §3)");
    assert.doesNotMatch(eva, /Altera:/, "sem perfil conhecido a ficha não afirma 'Altera: —'");

    const davi = await detailText("Davi Plataforma");
    assert.match(davi, /Plataforma:.*o acesso vem da plataforma/);
    assert.doesNotMatch(davi, /Altera: —/);
  } finally {
    await unmount();
  }
});

test("troca de organização descarta resposta antiga no mesmo hook", async () => {
  const { useUserPermissionGrants } = await import("../src/modules/users/useUserPermissionGrants");
  installFetch();
  const contextA = { tenantId: "org-a", token: "test" };
  const contextB = { tenantId: "org-b", token: "test" };
  function Probe({ context }: { context: typeof contextA }) {
    const { grants } = useUserPermissionGrants(context, "u-ana");
    return h("p", null, grants === null ? "carregando" : "carregado");
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(Probe, { context: contextA })));
    assert.equal(grantRequests.length, 1);
    const oldResponse = grantRequests.shift()!;
    await act(async () => root.render(h(Probe, { context: contextB })));
    assert.equal(grantRequests.length, 1);
    await act(async () => oldResponse(json(200, { data: [] })));
    await settle();
    assert.equal(text(container), "carregando");
    await act(async () => grantRequests.shift()!(json(200, { data: [] })));
    await settle();
    assert.equal(text(container), "carregado");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});
test("CA-14 D2 Usuários: a visão analítica reúne filtros de situação, matriz e acesso no detalhe", async () => {
  const { container, unmount } = await mount("B");
  try {
    assert.match(text(container), /Quem pode o quê/);
    const moduleButton = elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Quem altera Pátios — filtrar a lista")[0];
    await press(moduleButton);
    assert.ok(rowOf(container, "Caio Unidade"));
    assert.equal(rowOf(container, "Bia Consulta"), undefined);
    await press(moduleButton);

    const situation = elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-label") === "Situação dos usuários")[0];
    assert.ok(situation);
    const inactive = elements(situation, (el) => el.localName === "button" && text(el).startsWith("Inativos"))[0];
    await press(inactive);
    assert.equal(rowOf(container, "Caio Unidade"), undefined);
    await press(inactive);

    await press(rowOf(container, "Caio Unidade"));
    const detail = detailRows(container)[0];
    assert.ok(detail);
    assert.match(text(detail), /O que este acesso permite/);
    assert.match(text(detail), /Pátios/);
    assert.match(text(detail), /Sessões abertas/);
  } finally {
    await unmount();
  }
});

test("CA-14 D2 Usuários: sem acesso à definição dos perfis, matriz e capacidades ficam ocultas", async () => {
  const { container, unmount } = await mount("B", undefined, true);
  try {
    assert.ok(calls.some((call) => /^GET \/roles(?:[?]|$)/.test(call)));
    assert.doesNotMatch(text(container), /Quem pode o quê/);
    await press(rowOf(container, "Caio Unidade"));
    assert.doesNotMatch(text(detailRows(container)[0]), /O que este acesso permite/);
    assert.match(text(detailRows(container)[0]), /Sessões abertas/);
  } finally {
    await unmount();
  }
});

test("Busca lateral de usuários abre o detalhe encontrado por e-mail", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const { container, unmount } = await mount("B");
  try {
    const found = await findPaletteItems("bia@exemplo.invalid");
    assert.deepEqual(found.map((item) => item.label), ["Bia Consulta"]);
    assert.equal(elements(container, (el) => el.getAttribute("aria-label") === "Buscar por nome ou e-mail").length, 0);
    await act(async () => found[0].open());
    assert.equal(rowOf(container, "Bia Consulta")?.getAttribute("aria-expanded"), "true");
    assert.equal(rowOf(container, "Ana Gestora"), undefined);
    usersMode = "forbidden";
    await backgroundTick();
    assert.deepEqual(await findPaletteItems("bia@exemplo.invalid"), []);
  } finally {
    await unmount();
  }
  assert.deepEqual(await findPaletteItems("bia@exemplo.invalid"), []);
});

test("Busca lateral de usuários fica vazia sem permissão de leitura", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const { unmount } = await mount("B", undefined, false, ["roles.manage"]);
  try {
    assert.ok(calls.some((call) => /^GET \/users(?:[?]|$)/.test(call)), "a tela recebeu a lista do dublê");
    assert.deepEqual(await findPaletteItems("bia@exemplo.invalid"), []);
  } finally {
    await unmount();
  }
});