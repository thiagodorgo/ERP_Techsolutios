import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-DEPLOY-ACESSOS-INICIAIS · F3 (CA-09, T-09) — a Nova OS lista as viaturas pela rota mínima, sem o cadastro de viaturas
// liberado. O formulário real com os provedores reais; só a rede é dublada.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { WorkOrderForm } = await import("../src/modules/work-orders/components/WorkOrderForm");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fleet = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `v${i + 1}`, plate: `AAA${String(i + 1).padStart(4, "0")}`, model: "Guincho", type: null }));
const page = (items: unknown[], total = items.length) => json(200, { items, pagination: { limit: 100, offset: 0, total } });

type Reply = (search: string | null) => Response | Promise<Response>;
const paths: string[] = [];
let vehicles: Reply = () => page([]);

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://localhost");
  paths.push(url.pathname);
  if (url.pathname === "/yards") return page([{ id: "patio-1", name: "Pátio Central", active: true }]);
  if (url.pathname === "/vehicles" && init?.method === "POST") return json(403, { error: { code: "FORBIDDEN", reason: "module_not_enabled", message: "x" } });
  if (url.pathname === "/work-orders/vehicle-options") return vehicles(url.searchParams.get("search"));
  return page([]);
}) as typeof fetch;

const WITHOUT_FLEET = ["work_orders:create", "vehicles:create"];
const WITH_FLEET = [...WITHOUT_FLEET, "vehicles:read", "screen:registry.vehicles"];

async function onForm(reply: Reply, permissions: readonly string[], run: (screen: ReturnType<typeof screenOf>) => Promise<void>) {
  vehicles = reply;
  paths.length = 0;
  dom.storage.clear();
  // Sem o papel de plataforma da sessão de exemplo, que teria tudo.
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, roles: ["operator"], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: [], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    const form = h(WorkOrderForm, { onCancel: () => {}, onSubmit: async () => {} });
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, form))))));
    await settle();
    await run(screenOf());
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

function screenOf() {
  const body = dom.doc.body;
  const plates = () => elements(body, (el) => el.localName === "option" && /^AAA\d{4} - /.test(text(el))).map((el) => text(el).slice(0, 7));
  const search = () => elements(body, (el) => el.localName === "label" && text(el).startsWith("Buscar viatura pela placa"))[0];
  return {
    text: () => text(body),
    plates,
    search,
    newVehicle: () => elements(body, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Cadastrar nova viatura")[0],
    // O campo de pátio também tem "Tentar de novo": vale o do aviso das viaturas.
    retryVehicles: () => {
      const alert = elements(body, (el) => el.getAttribute("role") === "alert" && text(el).includes("viaturas"))[0];
      return alert ? elements(alert, (el) => el.localName === "button")[0] : undefined;
    },
    click: async (el: MiniDomElement) => {
      await act(async () => el.click());
      await settle();
    },
    type: async (value: string) => {
      const input = elements(search()!, (el) => el.localName === "input")[0]!;
      await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
      await settle();
    },
  };
}

test("[CA-09] quem cria OS sem o cadastro de viaturas vê as 21; não há '+ Novo' nem busca", async () => {
  await onForm(() => page(fleet(21)), WITHOUT_FLEET, async (screen) => {
    assert.equal(screen.plates().length, 21);
    assert.equal(screen.newVehicle(), undefined, "'+ Novo' só para quem tem a tela de Viaturas");
    assert.equal(screen.search(), undefined);
    assert.ok(!paths.includes("/vehicles"), "o cadastro de viaturas não é consultado");
  });
});

test("[CA-09] com a tela de Viaturas, o '+ Novo' aparece", async () => {
  await onForm(() => page(fleet(1)), WITH_FLEET, async (screen) => {
    assert.ok(screen.newVehicle());
  });
});

test("[CA-09] lista vazia e falha de rede são avisos diferentes, e a falha tem nova tentativa", async () => {
  await onForm(() => page([]), WITHOUT_FLEET, async (screen) => {
    assert.match(screen.text(), /Nenhuma viatura cadastrada\./);
    assert.doesNotMatch(screen.text(), /Não foi possível carregar as viaturas/);
  });
  let down = true;
  await onForm(() => (down ? json(500, { error: { code: "X", message: "x" } }) : page(fleet(2))), WITHOUT_FLEET, async (screen) => {
    assert.match(screen.text(), /Não foi possível carregar as viaturas\. Tente de novo\./);
    assert.doesNotMatch(screen.text(), /Nenhuma viatura cadastrada/);
    down = false;
    paths.length = 0;
    await screen.click(screen.retryVehicles()!);
    assert.deepEqual(paths, ["/work-orders/vehicle-options"], "a nova tentativa pede só as viaturas");
    assert.equal(screen.plates().length, 2);
    assert.doesNotMatch(screen.text(), /Não foi possível carregar as viaturas/);
  });
});

test("[CA-09] o servidor recusa: aviso de acesso, não de lista vazia nem de falha", async () => {
  await onForm(() => json(403, { error: { code: "FORBIDDEN", message: "x" } }), WITHOUT_FLEET, async (screen) => {
    assert.match(screen.text(), /Seu perfil não permite escolher viatura\./);
    assert.doesNotMatch(screen.text(), /Nenhuma viatura cadastrada|Não foi possível carregar as viaturas/);
  });
});

test("[CA-09] com 101, mostra 100 e acha a que não coube pela placa", async () => {
  const all = fleet(101);
  await onForm((term) => (term ? page(all.filter((v) => v.plate.includes(term))) : page(all.slice(0, 100), 101)), WITHOUT_FLEET, async (screen) => {
    assert.match(screen.text(), /Mostrando 100 de 101\. Digite a placa\./);
    await screen.type("AAA0101");
    assert.deepEqual(screen.plates(), ["AAA0101"]);
    assert.ok(screen.search(), "a busca continua na tela");
  });
});

test("[CA-09] resposta atrasada de uma busca não substitui a da busca atual", async () => {
  const all = fleet(101);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await onForm(
    async (term) => {
      if (term === "AAA000") await gate;
      return term ? page(all.filter((v) => v.plate.includes(term))) : page(all.slice(0, 100), 101);
    },
    WITHOUT_FLEET,
    async (screen) => {
      await screen.type("AAA000");
      await screen.type("AAA0101");
      release();
      await settle();
      assert.deepEqual(screen.plates(), ["AAA0101"]);
    },
  );
});

test("[CA-09] cadastro rápido com o módulo Frota desligado: diz o motivo", async () => {
  await onForm(() => page(fleet(1)), WITH_FLEET, async (screen) => {
    await screen.click(screen.newVehicle()!);
    const change = async (id: string, value: string) => {
      const field = elements(dom.doc.body, (el) => el.getAttribute("id") === id)[0]!;
      await act(async () => (propsOf(field).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
    };
    await change("vehicle-field-plate", "BBB1B11");
    await change("vehicle-field-model", "Guincho");
    await change("vehicle-field-base-yard", "patio-1");
    const forms = elements(dom.doc.body, (el) => el.localName === "form" && elements(el, (child) => child.getAttribute("id") === "vehicle-field-plate").length === 1);
    await act(async () => (propsOf(forms[forms.length - 1]!).onSubmit as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
    await settle();
    assert.match(screen.text(), /O cadastro de viaturas precisa do módulo Frota, que está desligado nesta organização\./);
  });
});

test("endereço com sugestão só para quem tem geographic:read; sem ela, campo comum e nenhum aviso", async () => {
  for (const allowed of [false, true]) {
    await onForm(() => page([]), allowed ? [...WITHOUT_FLEET, "geographic:read"] : WITHOUT_FLEET, async () => {
      const combos = elements(dom.doc.body, (el) => el.localName === "input" && el.getAttribute("role") === "combobox");
      assert.equal(combos.length > 0, allowed);
      assert.ok(elements(dom.doc.body, (el) => el.localName === "label" && text(el).startsWith("Endereço de origem")).length > 0, "o campo continua lá");
      assert.ok(!text(dom.doc.body).includes("sugestões de endereço"));
    });
  }
});
