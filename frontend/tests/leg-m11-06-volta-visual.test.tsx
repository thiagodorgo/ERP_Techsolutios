import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, serialize, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M11-06 — conserto na leva do PR #714 (conferência visual, prints 01/04/06):
//   V1 — o perfil cuja definição não veio do servidor aparecia com a CHAVE TÉCNICA crua no chip, na legenda
//        "Perfis de acesso", na ficha (Perfis:), no rodapé da matriz e em "O que este acesso permite" (§3: a UI
//        nunca mostra termo técnico). Rótulo humano e neutro, por uma função única (`roleLabel`).
//   V2 — a seta da linha aponta para baixo quando fechada e para cima quando aberta; nunca para o lado.
// A tela REAL (`UsersPage`) é montada com os provedores e o hook reais; a rede é o único dublê.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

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
const { userRoleLabel } = await import("../src/modules/users/users.adapter");
const { listRoleDefinitions } = await import("../../src/modules/core-saas/permissions/catalog");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-usuarios-visual";
const PERMISSIONS = ["users.read", "users.manage", "roles.manage"];
const UNKNOWN_ROLE = "perfil_sem_definicao";
const NEUTRAL_LABEL = "Perfil sem definição";

const USERS_DTO = [
  { id: "u-ana", name: "Ana Gestora", email: "ana@exemplo.invalid", roles: ["manager"], status: "active", createdAt: "2026-01-10T13:00:00.000Z" },
  { id: "u-caio", name: "Caio Unidade", email: "caio@exemplo.invalid", roles: ["legacy_unit_manager"], status: "active", createdAt: "2026-01-12T13:00:00.000Z" },
  { id: "u-davi", name: "Davi Plataforma", email: "davi@exemplo.invalid", roles: ["super_admin"], status: "active", createdAt: "2026-01-13T13:00:00.000Z" },
  { id: "u-eva", name: "Eva Sem Definição", email: "eva@exemplo.invalid", roles: [UNKNOWN_ROLE], status: "active", createdAt: "2026-01-14T13:00:00.000Z" },
];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (/^\/users(\?|$)/.test(url)) return json(200, { items: USERS_DTO, pagination: { limit: 200, offset: 0, total: USERS_DTO.length } });
    if (/^\/roles(\?|$)/.test(url)) return json(200, { data: listRoleDefinitions() });
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

async function mount(appearance: "A" | "B" | "C") {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Administrador", permissions: PERMISSIONS, enabledModules: ["users"], scope: "tenant" }),
  );
  dom.storage.set(`techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`, JSON.stringify({ usuarios: appearance }));
  installFetch();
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

const rows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row") && el.hasAttribute("aria-expanded"));
const rowOf = (container: MiniDomNode, name: string) => rows(container).find((el) => text(el).includes(name));
const detailRows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-detail-row"));

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "linha a acionar não encontrada");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", "a linha abre o detalhe pelo clique");
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

function chevronClass(row: MiniDomElement | undefined): string {
  assert.ok(row, "linha sem seta");
  const holder = elements(row, (el) => hasClass(el, "pat-chevron-icon"))[0];
  assert.ok(holder, `linha sem .pat-chevron-icon: ${serialize(row).slice(0, 300)}`);
  const icon = elements(holder, (el) => el.localName === "svg")[0];
  assert.ok(icon, `seta sem SVG: ${serialize(holder)}`);
  return icon.getAttribute("class") ?? "";
}

test("[V1] o perfil sem definição ganha rótulo humano e neutro na função única da tela; o perfil conhecido não muda", () => {
  assert.equal(userRoleLabel(UNKNOWN_ROLE), NEUTRAL_LABEL);
  assert.equal(userRoleLabel("perfil_que_nao_veio"), NEUTRAL_LABEL);
  assert.equal(userRoleLabel("manager"), "Gestor Operacional");
  assert.equal(userRoleLabel("legacy_unit_manager"), "Gestor de unidade");
  assert.equal(userRoleLabel("super_admin"), "Super Admin");
  assert.doesNotMatch(userRoleLabel(UNKNOWN_ROLE), /_/);
});

test("[V1] nenhuma das três aparências mostra a chave técnica do perfil sem definição", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const { container, unmount } = await mount(appearance);
    try {
      assert.equal(rows(container).length, USERS_DTO.length, serialize(container).slice(0, 400));
      await press(rowOf(container, "Eva Sem Definição"));
      const body = text(container);
      assert.doesNotMatch(body, new RegExp(UNKNOWN_ROLE), `aparência ${appearance} vazou a chave técnica`);
      assert.doesNotMatch(body, /[a-z]+_[a-z_]+/, `aparência ${appearance} tem termo técnico na tela: ${body.slice(0, 600)}`);
      assert.ok(body.includes(NEUTRAL_LABEL), `aparência ${appearance} sem o rótulo neutro`);

      const eva = rowOf(container, "Eva Sem Definição");
      assert.ok(eva);
      const chip = elements(eva, (el) => hasClass(el, "pat-role-chip"))[0];
      assert.equal(text(chip), NEUTRAL_LABEL, `chip da aparência ${appearance}`);

      const detail = detailRows(container)[0];
      assert.ok(detail, `detalhe não abriu na aparência ${appearance}`);
      const ficha = text(detail);
      assert.match(ficha, new RegExp(`Perfis:\\s*${NEUTRAL_LABEL}`), `ficha da aparência ${appearance}`);
      if (appearance === "C") {
        assert.match(ficha, /O que este acesso permite/);
        assert.match(ficha, new RegExp(`a definição de ${NEUTRAL_LABEL} não veio do servidor`), "explicação do acesso na aparência C");
      }
    } finally {
      await unmount();
    }
  }
});

test("[V1] o rodapé da matriz da aparência C nomeia o perfil sem definição com o rótulo neutro", async () => {
  const { container, unmount } = await mount("C");
  try {
    const note = elements(container, (el) => hasClass(el, "users-matrix__outside"))[0];
    assert.ok(note, `rodapé da matriz ausente: ${serialize(container).slice(0, 600)}`);
    assert.match(text(note), new RegExp(`${NEUTRAL_LABEL} \\(1\\): definição indisponível — o acesso desses usuários não está explicado aqui\\.`));
    assert.doesNotMatch(text(note), new RegExp(UNKNOWN_ROLE));
  } finally {
    await unmount();
  }
});

test("[V2] a seta aponta para baixo com a linha fechada e para cima com a linha aberta", async () => {
  const { container, unmount } = await mount("C");
  try {
    const closed = chevronClass(rowOf(container, "Eva Sem Definição"));
    assert.match(closed, /chevron-down/, `linha fechada: ${closed}`);
    assert.doesNotMatch(closed, /chevron-(left|right|up)/);

    await press(rowOf(container, "Eva Sem Definição"));
    assert.equal(rowOf(container, "Eva Sem Definição")?.getAttribute("aria-expanded"), "true");
    const open = chevronClass(rowOf(container, "Eva Sem Definição"));
    assert.match(open, /chevron-up/, `linha aberta: ${open}`);
    assert.doesNotMatch(open, /chevron-(left|right|down)/);
    assert.match(chevronClass(rowOf(container, "Ana Gestora")), /chevron-down/, "as outras linhas seguem fechadas");

    await press(rowOf(container, "Eva Sem Definição"));
    assert.match(chevronClass(rowOf(container, "Eva Sem Definição")), /chevron-down/, "fechar volta a seta para baixo");
  } finally {
    await unmount();
  }
});
