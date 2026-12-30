import assert from "node:assert/strict";
import test, { after } from "node:test";

import { fixtureMenuResponse } from "./helpers/fixture-menu";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO · F1a (T-13 a T-15) — em Remunerações, o que se liquida é o que o título e o período
// mostram. O `App` REAL na rota `/finance/commissions`, com a API dublada pelo contrato: cada leitura devolve as linhas
// do profissional e do período PEDIDOS, e o teste segura a resposta que quiser para ela chegar por último.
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
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { App } = await import("../src/App");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;

const settle = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// =============================== Backend dublado ===============================

const ANA = { profileId: "11111111-1111-4111-8111-111111111111", userId: "aaaaaaaa-1111-4111-8111-111111111111", name: "ANA" };
const BRUNO = { profileId: "22222222-2222-4222-8222-222222222222", userId: "bbbbbbbb-2222-4222-8222-222222222222", name: "BRUNO" };
const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };
const DECEMBER = { from: "2026-12-01", to: "2026-12-31" };
const PERMISSIONS = ["dashboard:read", "commissions:read", "commissions:settle", "operator_profiles:read"];

type Call = { readonly method: string; readonly path: string; readonly query: URLSearchParams; readonly body: Record<string, unknown> | null };
type Reply = (call: Call) => Response | undefined | Promise<Response | undefined>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let calls: Call[] = [];

/** O número da linha diz de quem e de que mês ela é: `calc-ANA-2026-11`. */
const lineId = (payeeId: string | null, to: string | null) =>
  `calc-${payeeId === ANA.userId ? "ANA" : "BRUNO"}-${(to ?? "sem-fim").slice(0, 7)}`;

function calculations(call: Call): Response {
  const payeeId = call.query.get("payee_id");
  const to = call.query.get("to");
  const items = [
    {
      id: lineId(payeeId, to),
      payee_id: payeeId,
      amount: payeeId === ANA.userId ? 900 : 100,
      status: "approved",
      source_type: "work_order",
      source_id: "os-1",
      settled_at: null,
      settlement_ref: null,
      created_at: `${(to ?? "2026-12-31").slice(0, 7)}-10T10:00:00.000Z`,
    },
  ];
  return json(200, { items, pagination: { limit: 100, offset: 0, total: 1 } });
}

const settled = () => json(200, { data: { settlementDate: "2026-12-22", settledCount: 1, settledTotal: 100, lines: [] } });

function stubApi(custom: Reply = () => undefined) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // As telas liberadas vêm do menu do servidor.
    const menu = fixtureMenuResponse(input, init?.method);
    if (menu) return menu;
    const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://localhost");
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    calls.push(call);
    const answer = await custom(call);
    if (answer) return answer;
    if (call.path === "/operator-profiles") {
      const items = [ANA, BRUNO].map((p) => ({ id: p.profileId, user_id: p.userId, full_name: p.name, is_active: true }));
      return json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
    }
    if (call.path === "/commissions/statements/summary") {
      return json(200, { data: { items: [{ payee_id: ANA.userId, total: 900, count: 1 }], total: 900 } });
    }
    if (call.path === "/commissions/calculations") return calculations(call);
    if (call.path === "/commissions/settlements") return settled();
    return json(404, { error: { code: "NOT_FOUND", message: "x" } });
  }) as typeof fetch;
}

const reads = () => calls.filter((call) => call.path === "/commissions/calculations");
const settlements = () => calls.filter((call) => call.path === "/commissions/settlements");

/** Segura a PRIMEIRA chamada que casar; `release` solta e a resposta chega depois de todas as outras. */
function hold(match: (call: Call) => boolean) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let taken = false;
  const wait = async (call: Call) => {
    if (taken || !match(call)) return;
    taken = true;
    await gate;
  };
  return { wait, release, held: () => taken };
}

// =============================== Tela ===============================

function LocationProbe() {
  const location = useLocation();
  return h("span", { "data-probe": "", "data-search": location.search });
}

type Screen = ReturnType<typeof screenOf>;

function screenOf(root: MiniDomElement) {
  const label = (el: MiniDomElement) => `${text(el)} ${el.getAttribute("aria-label") ?? ""}`;
  const find = (tag: string, match: (el: MiniDomElement) => boolean, what: string, scope: MiniDomElement = root) => {
    const found = elements(scope, (el) => el.localName === tag && match(el));
    assert.equal(found.length, 1, `esperava um só ${what}, achei ${found.length}`);
    return found[0];
  };
  const dialogs = () => elements(root, (el) => el.getAttribute("role") === "dialog");
  const dialog = (name: string) => dialogs().find((el) => el.getAttribute("aria-label") === name);
  const change = async (el: MiniDomElement, value: string) => {
    await act(async () => {
      (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } });
    });
    await settle();
  };
  const click = async (el: MiniDomElement) => {
    assert.notEqual(propsOf(el).disabled, true, `botão desligado: ${label(el)}`);
    await act(async () => el.click());
    await settle();
  };
  const button = (name: string, scope?: MiniDomElement) => find("button", (el) => label(el).includes(name), `botão ${name}`, scope);
  const field = (name: string, scope?: MiniDomElement) => find("input", (el) => el.getAttribute("aria-label") === name, `campo ${name}`, scope);
  /** O campo da PÁGINA: a janela do filtro tem outro com o mesmo nome. */
  const pageField = (name: string) => {
    const inDialogs = new Set(dialogs().flatMap((el) => elements(el, () => true)));
    return find("input", (el) => el.getAttribute("aria-label") === name && !inDialogs.has(el), `campo ${name} da página`);
  };
  return {
    text: () => text(root),
    search: () => new URLSearchParams(find("span", (el) => el.hasAttribute("data-probe"), "marcador do endereço").getAttribute("data-search") ?? ""),
    dialog,
    change,
    click,
    button,
    pageField,
    pageValue: (name: string) => propsOf(pageField(name)).value,
    conferenceTitle: () => /Conferência — (ANA|BRUNO)/.exec(text(root))?.[1],
    rows: () => elements(root, (el) => el.localName === "tr").length - elements(root, (el) => el.localName === "thead").length,
    confirmFilter: async (who: typeof ANA, period: { from?: string; to?: string }) => {
      if (!dialog("Conferir remunerações")) await click(button("Trocar filtro"));
      const modal = dialog("Conferir remunerações");
      assert.ok(modal, "a janela do filtro abriu");
      if (period.from !== undefined) await change(field("Início do período", modal), period.from);
      if (period.to !== undefined) await change(field("Fim do período", modal), period.to);
      await change(find("select", () => true, "seletor de profissional", modal), who.profileId);
      await click(button("Confirmar", modal));
    },
    /** O detalhamento fica no detalhe da linha: abre a única linha da lista. */
    openRow: async () => click(find("tr", (el) => el.getAttribute("data-row-key") !== null, "linha da lista")),
    selectAll: async () => {
      const box = field("Selecionar todas as remunerações");
      await act(async () => {
        (propsOf(box).onChange as (event: unknown) => void)({ target: box, currentTarget: box });
      });
      await settle();
    },
    openSettlement: async () => {
      await click(button("Liquidar remunerações selecionadas"));
      const modal = dialog("Liquidar remunerações");
      assert.ok(modal, "a janela de liquidação abriu");
      return modal;
    },
    confirmSettlement: async () => {
      const modal = dialog("Liquidar remunerações");
      assert.ok(modal, "a janela de liquidação está aberta");
      await click(button("Confirmar liquidação", modal));
    },
  };
}

async function onScreen(run: (screen: Screen) => Promise<void>, custom?: Reply, path = "/finance/commissions") {
  const organization = "org-1";
  dom.storage.clear();
  dom.win.localStorage.setItem(
    "erp-techsolutions.auth-session",
    JSON.stringify({
      ...mockSession,
      provider: "local-jwt",
      accessToken: "tok-1",
      refreshToken: "ref-1",
      tenant: { id: organization, name: "Guincho Exemplo" },
      user: { ...mockSession.user, id: "u-1", roles: ["Financeiro"], backendRoles: ["finance"], permissions: PERMISSIONS },
      mustChangePassword: false,
    }),
  );
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: organization,
      tenantName: "Guincho Exemplo",
      tenantStatus: "active",
      branchId: "filial-1",
      branchName: "Matriz",
      role: "Financeiro",
      permissions: PERMISSIONS,
      enabledModules: [],
      scope: "tenant",
    }),
  );
  stubApi(custom);
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [path] }, h(App), h(LocationProbe))));
    // A página é carregada sob demanda: espera a janela do filtro ganhar os dois profissionais.
    const ready = () => elements(container, (el) => el.localName === "option" && ["ANA", "BRUNO"].includes(text(el))).length >= 2;
    for (let i = 0; i < 400 && !ready(); i++) await settle(1);
    assert.ok(ready(), `a tela não abriu: ${text(container).slice(0, 300)}`);
    await run(screenOf(container));
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

const isRead = (who: typeof ANA, to: string) => (call: Call) =>
  call.path === "/commissions/calculations" && call.query.get("payee_id") === who.userId && call.query.get("to") === to;

const paid = () => settlements().map((call) => call.body?.calculationIds);

// =============================== T-13 ===============================

test("liquidar paga só o que o título e o período mostram, mesmo com a resposta anterior chegando por último", async (t) => {
  await t.test("troca de profissional", async () => {
    const late = hold(isRead(ANA, DECEMBER.to));
    await onScreen(
      async (screen) => {
        await screen.confirmFilter(ANA, DECEMBER);
        assert.ok(late.held(), "a leitura da ANA está presa");
        await screen.confirmFilter(BRUNO, DECEMBER);
        late.release();
        await settle();
        assert.equal(screen.conferenceTitle(), "BRUNO");
        await screen.selectAll();
        await screen.openSettlement();
        await screen.confirmSettlement();
        assert.deepEqual(paid(), [["calc-BRUNO-2026-12"]]);
      },
      async (call) => void (await late.wait(call)),
    );
  });

  await t.test("troca de período pelos campos da página", async () => {
    const late = hold(isRead(ANA, NOVEMBER.to));
    await onScreen(
      async (screen) => {
        await screen.confirmFilter(ANA, NOVEMBER);
        assert.ok(late.held(), "a leitura de novembro está presa");
        await screen.change(screen.pageField("Fim do período"), DECEMBER.to);
        late.release();
        await settle();
        assert.equal(screen.pageValue("Fim do período"), DECEMBER.to);
        await screen.selectAll();
        await screen.openSettlement();
        await screen.confirmSettlement();
        assert.deepEqual(paid(), [["calc-ANA-2026-12"]]);
      },
      async (call) => void (await late.wait(call)),
    );
  });

  await t.test("período trocado com a janela de liquidação aberta: janela e seleção somem", async () => {
    await onScreen(async (screen) => {
      await screen.confirmFilter(ANA, NOVEMBER);
      await screen.selectAll();
      await screen.openSettlement();
      await screen.change(screen.pageField("Fim do período"), DECEMBER.to);
      assert.equal(screen.dialog("Liquidar remunerações"), undefined, "a janela do período anterior fechou");
      assert.equal(propsOf(screen.button("Liquidar remunerações selecionadas")).disabled, true, "nada selecionado no período novo");
      assert.deepEqual(paid(), []);
    });
  });

  await t.test("período trocado com a liquidação em andamento", async () => {
    const posting = hold((call) => call.path === "/commissions/settlements");
    await onScreen(
      async (screen) => {
        await screen.confirmFilter(ANA, NOVEMBER);
        await screen.selectAll();
        await screen.openSettlement();
        await screen.confirmSettlement();
        assert.ok(posting.held(), "a liquidação de novembro está em andamento");
        await screen.change(screen.pageField("Fim do período"), DECEMBER.to);
        posting.release();
        await settle();
        assert.doesNotMatch(screen.text(), /Liquidação concluída/, "o aviso de novembro não aparece em dezembro");
        await screen.selectAll();
        await screen.openSettlement();
        await screen.confirmSettlement();
        assert.deepEqual(paid(), [["calc-ANA-2026-11"], ["calc-ANA-2026-12"]]);
      },
      async (call) => void (await posting.wait(call)),
    );
  });

  await t.test("detalhamento por OS: a resposta do período anterior não fica no novo", async () => {
    const late = hold((call) => call.path === "/commissions/calculations" && call.query.get("to") === NOVEMBER.to);
    await onScreen(
      async (screen) => {
        await screen.click(screen.button("Voltar", screen.dialog("Conferir remunerações")));
        await screen.openRow();
        await screen.click(screen.button("Ver detalhamento por OS de"));
        assert.ok(late.held(), "o detalhamento de novembro está preso");
        await screen.change(screen.pageField("Fim do período"), DECEMBER.to);
        late.release();
        await settle();
        assert.match(screen.text(), /10\/12\/2026/);
        assert.doesNotMatch(screen.text(), /10\/11\/2026/);
      },
      async (call) => void (await late.wait(call)),
      `/finance/commissions?from=${NOVEMBER.from}&to=${NOVEMBER.to}`,
    );
  });
});

// =============================== T-14 ===============================

test("confirmar o filtro guarda a data inicial e a final", async (t) => {
  const cases = [
    { name: "as duas datas", start: "", picked: DECEMBER, expected: DECEMBER },
    { name: "só a inicial", start: "", picked: { from: DECEMBER.from }, expected: { from: DECEMBER.from, to: "" } },
    { name: "só a final", start: "", picked: { to: DECEMBER.to }, expected: { from: "", to: DECEMBER.to } },
    { name: "página já em outro período", start: `?from=${NOVEMBER.from}&to=${NOVEMBER.to}`, picked: DECEMBER, expected: DECEMBER },
    { name: "apagar a inicial", start: `?from=${NOVEMBER.from}&to=${NOVEMBER.to}`, picked: { from: "" }, expected: { from: "", to: NOVEMBER.to } },
  ];
  for (const { name, start, picked, expected } of cases) {
    await t.test(name, async () => {
      await onScreen(
        async (screen) => {
          await screen.confirmFilter(ANA, picked);
          const read = reads().at(-1);
          assert.ok(read, "a conferência leu a lista");
          assert.deepEqual(
            {
              address: { from: screen.search().get("from") ?? "", to: screen.search().get("to") ?? "" },
              page: { from: screen.pageValue("Início do período"), to: screen.pageValue("Fim do período") },
              read: { from: read.query.get("from") ?? "", to: read.query.get("to") ?? "" },
            },
            { address: expected, page: expected, read: expected },
          );
        },
        undefined,
        `/finance/commissions${start}`,
      );
    });
  }
});

// =============================== T-15 ===============================

const CHANGED = /A lista mudou desde a conferência\. Nada foi pago\. Confira de novo\./;

test("a liquidação leva o profissional e o período conferidos, e a recusa relê a lista", async (t) => {
  await t.test("corpo enviado com o profissional e as duas datas", async () => {
    await onScreen(async (screen) => {
      await screen.confirmFilter(ANA, DECEMBER);
      await screen.selectAll();
      await screen.openSettlement();
      await screen.confirmSettlement();
      assert.equal(settlements().length, 1);
      const { settlementDate, ...sent } = settlements()[0].body ?? {};
      assert.match(String(settlementDate), /^\d{4}-\d{2}-\d{2}$/);
      assert.deepEqual(sent, { calculationIds: ["calc-ANA-2026-12"], payeeId: ANA.userId, ...DECEMBER });
    });
  });

  await t.test("sem período, as datas não vão", async () => {
    await onScreen(async (screen) => {
      await screen.confirmFilter(ANA, {});
      await screen.selectAll();
      await screen.openSettlement();
      await screen.confirmSettlement();
      assert.deepEqual(Object.keys(settlements()[0].body ?? {}).sort(), ["calculationIds", "payeeId", "settlementDate"]);
    });
  });

  for (const [name, reason, changed] of [
    ["recusa porque a lista mudou: avisa, relê e limpa a seleção", "settlement_selection_changed", true],
    ["outro 409 não diz que a lista mudou", "calculation_state_changed", false],
  ] as const) {
    await t.test(name, async () => {
      await onScreen(
        async (screen) => {
          await screen.confirmFilter(ANA, DECEMBER);
          await screen.selectAll();
          await screen.openSettlement();
          const before = reads().length;
          await screen.confirmSettlement();
          assert.equal(CHANGED.test(screen.text()), changed);
          assert.match(screen.text(), /Não concluído/);
          assert.equal(reads().length - before, changed ? 1 : 0);
          assert.equal(propsOf(screen.button("Liquidar remunerações selecionadas")).disabled, changed);
        },
        (call) =>
          call.path === "/commissions/settlements"
            ? json(409, { error: { code: "COMMISSION_SETTLEMENT_CONFLICT", reason, message: "server text" } })
            : undefined,
      );
    });
  }
});
