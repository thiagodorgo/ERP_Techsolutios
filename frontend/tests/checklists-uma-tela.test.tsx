import assert from "node:assert/strict";
import test from "node:test";

// D-DONO-2912-CHECKLISTS-UMA-TELA — abas por permissão, menu com uma entrada, ordem arrastada que vai em orderIndex e a
// faixa de fotos (D-FOTOS-DESLIZANTES).
process.env.VITE_USE_MOCKS = "true";

const store = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
  clear: () => store.clear(),
};
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage,
    location: { pathname: "/operations/checklists" },
    addEventListener() {},
    dispatchEvent: () => true,
    removeEventListener() {},
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  },
});
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });

async function renderTela(permissions: readonly string[], path: string): Promise<string> {
  const React = (await import("react")).default;
  const { renderToString } = await import("react-dom/server");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionSnapshotProvider } = await import("../src/providers/PermissionProvider");
  const { ChecklistsPage } = await import("../src/modules/checklists/pages/ChecklistsPage");
  store.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  store.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "t", tenantName: "Organização", tenantStatus: "active", branchId: "f", branchName: "Filial", role: "Gestor", permissions, enabledModules: ["tenant_checklist"], scope: "branch" }),
  );
  return renderToString(
    React.createElement(MemoryRouter, { initialEntries: [path] },
      React.createElement(AuthProvider, null,
        React.createElement(TenantProvider, null,
          // As duas telas liberadas pelo menu do servidor: quem decide a aba aqui é a permissão de ação.
          React.createElement(PermissionSnapshotProvider, { navigation: { effectivePermissions: [...permissions], allowedScreenPermissions: ["screen:operations.checklists", "screen:tenant.checklists"], loading: false, error: null, refetch: async () => undefined }, children: React.createElement(ChecklistsPage) })))),
  );
}

const tabs = (html: string) => [...html.matchAll(/class="ckl-tab[^"]*"[^>]*>([^<]+)</g)].map((match) => match[1]);
const current = (html: string) => html.match(/class="ckl-tab is-active"[^>]*>([^<]+)</)?.[1];
const RUNS = ["checklist_runs:read"];
const BUILD = ["tenant_checklists:read"];

test("cada aba com a permissão que tinha: quem só tem uma vê só ela, mesmo pedindo a outra pelo endereço", async () => {
  const both = await renderTela([...RUNS, ...BUILD], "/operations/checklists");
  assert.deepEqual(tabs(both), ["Vistorias", "Montagem"]);
  assert.equal(current(both), "Vistorias");
  assert.equal(current(await renderTela([...RUNS, ...BUILD], "/operations/checklists?aba=montagem")), "Montagem");

  const onlyRuns = await renderTela(RUNS, "/operations/checklists?aba=montagem");
  assert.deepEqual(tabs(onlyRuns), ["Vistorias"]);
  assert.match(onlyRuns, /As vistorias da equipe de campo/);
  assert.doesNotMatch(onlyRuns, /Monte os checklists/);

  const onlyBuild = await renderTela(BUILD, "/operations/checklists");
  assert.deepEqual(tabs(onlyBuild), ["Montagem"]);
  assert.match(onlyBuild, /Monte os checklists/);
  assert.doesNotMatch(onlyBuild, /As vistorias da equipe de campo/);
});

test("uma entrada no menu: aparece com qualquer das duas permissões e respeita o menu do servidor", async () => {
  const { buildSidebarNav, computeHiddenNavPaths } = await import("../src/layouts/appSidebarNav");
  const RUNS_PATH = "/operations/checklists";
  const BUILD_PATH = "/administrator/checklists";
  const governed = [RUNS_PATH, BUILD_PATH];
  const shown = (menu: readonly string[], permissions: readonly string[]) =>
    !computeHiddenNavPaths(menu.map((path) => ({ path })), governed, permissions).has(RUNS_PATH);

  assert.equal(shown([RUNS_PATH], RUNS), true);
  assert.equal(shown([BUILD_PATH], BUILD), true, "só Montagem: o servidor omite Vistorias e a entrada continua");
  assert.equal(shown([], [...RUNS, ...BUILD]), false, "o servidor omitiu as duas");
  assert.equal(shown([RUNS_PATH, BUILD_PATH], []), false, "sem nenhuma das permissões");

  for (const role of ["Administrador", "Financeiro", "Estoque"]) {
    const labels = buildSidebarNav([role]).flatMap((group) => group.items.map((item) => item.label));
    assert.equal(labels.filter((label) => /checklist/i.test(label)).length, 1, role);
  }
});

test("arrastar: leva para qualquer posição e seção, e a ordem salva vai em orderIndex", async () => {
  const model = await import("../src/modules/checklists/checklist-editor.model");
  const component = (id: string, orderIndex: number, sectionIndex: number) => ({
    id, componentKey: id, type: "observation", label: id, required: false, orderIndex, config: { sectionIndex }, validationRules: {}, visibilityRules: {},
  });
  const draft = {
    name: "Coleta", description: "", type: "towing_collection", sections: ["A", "B"],
    components: [component("veiculo", 0, 0), component("fotos", 1, 0), component("assinatura", 2, 1)],
  } as unknown as Parameters<typeof model.moveEditorComponentTo>[0];
  const order = (value: typeof draft) => model.buildUpdateInputFromEditorDraft(value, {}, "x").components!.map((item) => `${item.componentKey}:${item.orderIndex}:${(item.config as { sectionIndex: number }).sectionIndex}`);

  const first = model.moveEditorComponentTo(draft, "assinatura", 0, "veiculo");
  assert.deepEqual(order(first), ["assinatura:0:0", "veiculo:1:0", "fotos:2:0"]);
  assert.deepEqual(order(model.moveEditorComponentTo(draft, "veiculo", 1, null)), ["fotos:0:0", "assinatura:1:1", "veiculo:2:1"]);
  // Soltar onde já está não suja o rascunho.
  assert.equal(model.moveEditorComponentTo(draft, "veiculo", 0, "fotos"), draft);
  assert.equal(model.moveEditorComponentTo(draft, "fotos", 0, null), draft);
  assert.equal(model.moveEditorComponentTo(draft, "fotos", 0, "fotos"), draft);
  assert.equal(model.moveEditorComponentTo(draft, "fotos", 7, null), draft);
});

test("faixa de fotos: conta, marca o que falta sem foto de exemplo, legenda e nenhuma seta antes de medir", async () => {
  const React = (await import("react")).default;
  const { renderToString } = await import("react-dom/server");
  const { PhotoStrip, photoStripSummary } = await import("../src/components/photo-strip");
  const items = [
    { id: "1", caption: "Frente", src: "blob:frente" },
    { id: "2", caption: "Traseira", src: null },
    { id: "3", caption: "Lateral", src: undefined },
  ];
  assert.equal(photoStripSummary(items), "2 fotos · 1 falta");
  const html = renderToString(React.createElement(PhotoStrip, { items, label: "Fotos da coleta" }));
  assert.equal((html.match(/<img /g) ?? []).length, 1, "só a foto entregue vira imagem");
  assert.match(html, /aria-label="Abrir foto: Frente"/);
  assert.match(html, /vehicle-empty[\s\S]*Falta/);
  for (const caption of ["Frente", "Traseira", "Lateral"]) assert.match(html, new RegExp(`<figcaption[^>]*>${caption}</figcaption>`));
  assert.doesNotMatch(html, /Próximas fotos|Fotos anteriores|role="dialog"/);
});

test("duplicar: rascunho novo com os mesmos campos, na ordem, e nome que o servidor aceita", async () => {
  const { buildDuplicateInput } = await import("../src/modules/checklists/pages/TenantChecklistsPage");
  const component = (componentKey: string, orderIndex: number) => ({
    id: `id-${componentKey}`, componentKey, type: "observation", label: componentKey, required: true, orderIndex,
    config: { sectionIndex: 0 }, validationRules: { min: 1 }, visibilityRules: {},
  });
  const source = {
    id: "c1", name: "Coleta", description: "d", type: "towing_collection", status: "published", schema: { sections: ["A"] },
    components: [component("b", 1), component("a", 0)],
  } as unknown as Parameters<typeof buildDuplicateInput>[0];
  const input = buildDuplicateInput(source, [source]);
  assert.equal(input.name, "Cópia de Coleta");
  assert.deepEqual([input.type, input.description, input.schema], ["towing_collection", "d", { sections: ["A"] }]);
  assert.deepEqual(input.components.map((item) => item.componentKey), ["a", "b"]);
  assert.deepEqual(input.components[0], { componentKey: "a", type: "observation", label: "a", required: true, orderIndex: 0, config: { sectionIndex: 0 }, validationRules: { min: 1 }, visibilityRules: {} });
  const taken = (name: string, status = "draft") => ({ ...source, name, status });
  assert.equal(buildDuplicateInput(source, [taken("Cópia de Coleta")]).name, "Cópia 2 de Coleta");
  assert.equal(buildDuplicateInput(source, [taken("Cópia de Coleta", "inactive")]).name, "Cópia de Coleta");
});
