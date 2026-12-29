import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import {
  adaptStatementLedger,
  describeBalance,
  formatBalance,
  formatInstallment,
  formatSignedAmount,
  getEntryTypeLabel,
  interpretRemoveError,
  STATEMENT_LOCKED_MESSAGE,
} from "../src/modules/fleet/statement/statement.adapter";

// Traço de menos tipográfico (U+2212) usado nos valores/saldo com sinal.
const MINUS = "−";
const SAMPLE_ID = "11111111-1111-4111-8111-111111111111";

// ── Adapter (puro) — rótulos PT-BR, sinal/semântica de valor e saldo, trava RN-EXT-01, §2.8 ──

test("extrato: rótulos PT-BR dos tipos de lançamento (§3)", () => {
  assert.equal(getEntryTypeLabel("damage"), "Dano");
  assert.equal(getEntryTypeLabel("fine"), "Multa");
  assert.equal(getEntryTypeLabel("remuneration"), "Remuneração");
  assert.equal(getEntryTypeLabel("adjustment"), "Ajuste");
  assert.equal(getEntryTypeLabel("unknown"), "—");
});

test("extrato: valor da parcela com sinal por direção (crédito + / débito −)", () => {
  const credit = formatSignedAmount(100, "credit");
  const debit = formatSignedAmount(100, "debit");
  assert.ok(credit.startsWith("+"), `crédito deve começar com +: ${credit}`);
  assert.ok(debit.startsWith(MINUS), `débito deve começar com −: ${debit}`);
  assert.match(credit, /R\$/);
  assert.match(debit, /R\$/);
});

test("extrato: saldo com sinal e semântica (positivo = a empresa deve ao profissional)", () => {
  assert.ok(formatBalance(150.5).startsWith("+"));
  assert.ok(formatBalance(-150.5).startsWith(MINUS));
  assert.equal(describeBalance(150), "A empresa deve ao profissional");
  assert.equal(describeBalance(-150), "O profissional deve à empresa");
  assert.equal(describeBalance(0), "Sem saldo em aberto");
});

test("extrato: parcela n/N e lançamento único", () => {
  assert.equal(formatInstallment(1, 3), "1/3");
  assert.equal(formatInstallment(2, 3), "2/3");
  assert.equal(formatInstallment(1, 1), "Única");
});

test("extrato: trava RN-EXT-01 — 409 mapeia a mensagem do AutEM", () => {
  assert.match(STATEMENT_LOCKED_MESSAGE, /não podem ser feitas até que todas as parcelas sejam removidas/);
  assert.equal(interpretRemoveError({ status: 409 }), STATEMENT_LOCKED_MESSAGE);
  // 404/erro genérico NÃO usa a mensagem da trava.
  assert.notEqual(interpretRemoveError({ status: 404 }), STATEMENT_LOCKED_MESSAGE);
});

test("extrato: §2.8/LGPD — o adapter só surfacea campos allowlistados (sem tenant_id/CNH)", () => {
  const ledger = adaptStatementLedger(
    {
      operatorProfileId: SAMPLE_ID,
      professionalName: "Maria Souza",
      summary: { currentBalance: -50, totalDebits: 50, totalCredits: 0, count: 1 },
      items: [
        {
          id: "aaaaaaaa-1111-4111-8111-111111111111",
          operatorProfileId: SAMPLE_ID,
          groupId: "bbbbbbbb-1111-4111-8111-111111111111",
          entryType: "adjustment",
          direction: "debit",
          amount: 50,
          installmentNumber: 1,
          installmentTotal: 1,
          dueDate: "2026-08-01T00:00:00.000Z",
          status: "pending",
          runningBalance: -50,
          // campos que o backend NUNCA envia — se vazarem, o adapter deve descartá-los:
          tenantId: "ten-secreto",
          cnhNumber: "123456789",
          sourceId: "src-cru",
        },
      ],
      pagination: { limit: 20, offset: 0, total: 1 },
    },
    SAMPLE_ID,
    "api",
  );

  assert.equal(ledger.items.length, 1);
  const entry = ledger.items[0];
  assert.equal(entry.amount, 50);
  assert.equal(entry.runningBalance, -50);
  assert.ok(!("tenantId" in entry), "adapter não deve carregar tenantId");
  assert.ok(!("cnhNumber" in entry), "adapter não deve carregar cnhNumber");
  assert.ok(!("sourceId" in entry), "adapter não deve carregar sourceId cru");
});

// ── Render (SSR) — cabeçalho, seleção, estados §7 e gating de ação ──

function installBrowserTestGlobals() {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();

  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  const windowStub = {
    localStorage,
    addEventListener: (event: string, listener: EventListener) => {
      const eventListeners = listeners.get(event) ?? new Set<EventListener>();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    },
    removeEventListener: (event: string, listener: EventListener) => {
      listeners.get(event)?.delete(listener);
    },
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach((listener) => listener(event));
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
  };

  Object.defineProperty(globalThis, "window", { configurable: true, value: windowStub });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => null, createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) },
  });

  return { clear: () => storage.clear(), localStorage };
}

const browser = installBrowserTestGlobals();

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-industrial-01",
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: "fil-sp-01",
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderStatement(permissions: readonly string[], path: string): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ExtratoProfissionalPage } = await import("../src/modules/fleet/statement/pages/ExtratoProfissionalPage");
  const { Routes, Route } = await import("react-router-dom");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <Routes>
              <Route path="/fleet/statement" element={<ExtratoProfissionalPage />} />
              <Route path="/fleet/statement/:operatorProfileId" element={<ExtratoProfissionalPage />} />
            </Routes>
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("extrato: cabeçalho, seletor de profissional e ação 'Novo ajuste' (com create)", async () => {
  const html = await renderStatement(
    ["professional_statements:read", "professional_statements:create", "professional_statements:update"],
    "/fleet/statement",
  );

  assert.match(html, /Extrato do Profissional/);
  assert.match(html, /Selecionar profissional/); // aria-label do seletor
  assert.match(html, /Selecione um profissional/); // prompt de seleção (§7 sem seleção)
  assert.match(html, /Novo ajuste/);
  // §2.8/LGPD — nenhum dado sensível na tela.
  assert.doesNotMatch(html, /CNH/i);
});

test("extrato: esconde 'Novo ajuste' sem permissão de criação (backend é a autoridade)", async () => {
  const html = await renderStatement(["professional_statements:read"], "/fleet/statement");

  assert.match(html, /Extrato do Profissional/);
  assert.doesNotMatch(html, /Novo ajuste/);
});

test("extrato: deep-link por profissional mostra saldo corrente e estado vazio (D-007, mock não fabrica)", async () => {
  const html = await renderStatement(
    ["professional_statements:read", "professional_statements:create", "professional_statements:update"],
    `/fleet/statement/${SAMPLE_ID}`,
  );

  assert.match(html, /Extrato do Profissional/);
  assert.match(html, /Saldo corrente/);
  // Saldo derivado 0 no mock → semântica "Sem saldo em aberto".
  assert.match(html, /Sem saldo em aberto/);
  // §7 empty — mock honesto não fabrica linhas.
  assert.match(html, /Sem lançamentos/);
  assert.doesNotMatch(html, /CNH/i);
});

// ── B-GRV-EXTRATO-AJUSTE-REENVIO — a página real, com efeitos, no DOM mínimo do repositório; `fetch` é o único dublê ──

type StatementCall = { readonly method: string; readonly url: string; readonly body?: Record<string, unknown> };

test("T-06 a tela manda e repete a chave, explica o conflito e a incerteza, e relê ao falhar a exclusão", async () => {
  // Instalado aqui, e não no topo: os testes acima rodam sobre o stub deles. Vem antes de carregar o react-dom/client.
  const { installMiniDom, elements, propsOf, text } = await import("./helpers/mini-dom");
  const previousMocks = process.env.VITE_USE_MOCKS;
  const previousFetch = globalThis.fetch;
  const dom = installMiniDom();
  process.env.VITE_USE_MOCKS = "false";
  process.env.VITE_API_BASE_URL = "/api/v1";

  const calls: StatementCall[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const refusal = (status: number, reason: string) => json(status, { error: { code: "PROFESSIONAL_STATEMENT_CONFLICT", reason, message: "english text" } });
  const GROUP_ID = "bbbbbbbb-1111-4111-8111-111111111111";
  const installment = {
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    operatorProfileId: SAMPLE_ID,
    groupId: GROUP_ID,
    entryType: "adjustment",
    direction: "debit",
    description: "Adiantamento de dezembro",
    amount: 100,
    currency: "BRL",
    installmentNumber: 1,
    installmentTotal: 1,
    dueDate: "2027-01-10T12:00:00.000Z",
    competencia: "2027-01",
    status: "pending",
    runningBalance: -100,
    createdAt: "2026-12-22T12:00:00.000Z",
  };
  const group = { groupId: GROUP_ID, operatorProfileId: SAMPLE_ID, installmentTotal: 1, totalAmount: 100, installments: [installment] };
  let items: unknown[] = [];
  let nextWrite: () => Response = () => json(599, {});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: String(input), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined };
    calls.push(call);
    if (call.method !== "GET") return nextWrite();
    if (call.url.includes("/professional-statements")) {
      return json(200, {
        operatorProfileId: SAMPLE_ID,
        professionalName: "Profissional",
        summary: { currentBalance: -100 * items.length, totalDebits: 100 * items.length, totalCredits: 0, count: items.length },
        items,
        pagination: { limit: 100, offset: 0, total: items.length },
      });
    }
    return json(200, { data: [], items: [], pagination: { limit: 100, offset: 0, total: 0 } });
  }) as typeof fetch;

  const ledgerReads = () => calls.filter((call) => call.method === "GET" && call.url.includes("/professional-statements")).length;
  const adjustmentsSent = () => calls.filter((call) => call.method === "POST" && call.url.endsWith("/professional-statements"));

  const { createRoot } = await import("react-dom/client");
  const { Routes, Route } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ExtratoProfissionalPage } = await import("../src/modules/fleet/statement/pages/ExtratoProfissionalPage");

  const permissions = ["professional_statements:read", "professional_statements:create", "professional_statements:update"];
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", role: "Financeiro", permissions, enabledModules: [], scope: "tenant" }),
  );

  const act = (React as unknown as { act: (work: () => Promise<void> | void) => Promise<void> }).act;
  const settle = async () => {
    for (let turn = 0; turn < 8; turn += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  };
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const screen = () => text(container);
  const button = (label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
  const click = async (label: string) => {
    const el = button(label);
    assert.ok(el, `botão "${label}" ausente`);
    await act(async () => void (propsOf(el).onClick as (event: unknown) => void)({ stopPropagation() {} }));
    await settle();
  };
  const type = async (id: string, value: string) => {
    const el = elements(container, (candidate) => candidate.getAttribute("id") === id)[0];
    assert.ok(el, `campo ${id} ausente`);
    await act(async () => void (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
  };
  const send = async (respond: () => Response) => {
    nextWrite = respond;
    const form = elements(container, (el) => el.localName === "form")[0];
    assert.ok(form, "o pop-up continua aberto");
    const before = ledgerReads();
    await act(async () => void (await (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} })));
    await settle();
    return { reread: ledgerReads() > before, open: elements(container, (el) => el.localName === "form").length === 1 };
  };
  const fill = async () => {
    await click("Novo ajuste");
    await type("statement-adj-amount", "100,00");
    await type("statement-adj-description", "Adiantamento de dezembro");
    await type("statement-adj-first-due", "2027-01-10");
  };

  try {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/fleet/statement/${SAMPLE_ID}`]}>
          <AuthProvider>
            <TenantProvider>
              <PermissionProvider>
                <Routes>
                  <Route path="/fleet/statement/:operatorProfileId" element={<ExtratoProfissionalPage />} />
                </Routes>
              </PermissionProvider>
            </TenantProvider>
          </AuthProvider>
        </MemoryRouter>,
      );
    });
    await settle();
    await fill();

    const UNCERTAIN = "Não deu para confirmar se o ajuste foi gravado. Tente de novo aqui: ele não será gravado duas vezes.";
    const CONFLICT = "Este ajuste já foi registrado com outros dados. Confira o extrato antes de tentar de novo.";
    const RETRY = "Nada foi gravado; tente de novo.";
    const REPLAYED = "Este ajuste já estava registrado; nada foi duplicado.";
    const attempts: ReadonlyArray<readonly [string, () => Response, string]> = [
      ["sem rede", () => { throw new TypeError("Failed to fetch"); }, UNCERTAIN],
      ["500", () => json(500, { error: { code: "X", message: "x" } }), UNCERTAIN],
      ["201 cortado", () => new Response("{", { status: 201 }), UNCERTAIN],
      ["201 sem o ajuste", () => json(201, { data: {} }), UNCERTAIN],
      ["409 statement_retry", () => refusal(409, "statement_retry"), RETRY],
      ["409 client_action_conflict", () => refusal(409, "client_action_conflict"), CONFLICT],
      ["200 repetido", () => json(200, { data: group, replayed: true }), REPLAYED],
    ];
    for (const [label, respond, message] of attempts) {
      const outcome = await send(respond);
      assert.deepEqual(outcome, { reread: true, open: true }, `${label}: relê o extrato sem fechar o pop-up`);
      assert.deepEqual(
        [UNCERTAIN, CONFLICT, RETRY, REPLAYED].filter((candidate) => screen().includes(candidate)),
        [message],
        `${label}: só a frase certa`,
      );
      assert.equal(screen().includes("Não foi possível registrar o ajuste"), false, `${label}: nunca diz que falhou quando pode ter gravado`);
      assert.doesNotMatch(screen(), /Failed to fetch|english text/, `${label}: nada em inglês`);
    }

    const keys = adjustmentsSent().map((call) => call.body?.client_action_id);
    assert.equal(keys.length, attempts.length);
    assert.equal(typeof keys[0] === "string" && keys[0].length > 0, true, "o pedido leva a chave");
    assert.deepEqual(new Set(keys).size, 1, "todo reenvio do mesmo formulário repete a mesma chave");

    // Já gravado: não há mais o que registrar; só fechar.
    assert.equal(button("Registrar ajuste"), undefined);
    assert.equal(button("Cancelar"), undefined);
    await click("Fechar");
    assert.equal(elements(container, (el) => el.localName === "form").length, 0);

    // Formulário novo = pedido novo; o 201 fecha e avisa, como sempre.
    await fill();
    items = [installment];
    assert.deepEqual(await send(() => json(201, { data: group })), { reread: true, open: false });
    assert.ok(screen().includes("Ajuste registrado no extrato."), "aviso do ajuste novo");
    assert.notEqual(adjustmentsSent().at(-1)?.body?.client_action_id, keys[0], "outro formulário, outra chave");

    // Exclusão que falha: a mensagem é em português e a lista é relida.
    nextWrite = () => { throw new TypeError("Failed to fetch"); };
    let before = ledgerReads();
    // "Retirar" fica no detalhe da linha.
    await act(async () => elements(container, (el) => el.getAttribute("data-row-key") === installment.id)[0]!.click());
    await click("Retirar");
    assert.ok(screen().includes("Não deu para confirmar se o lançamento foi retirado."), "sem rede: não afirma o que não sabe");
    assert.doesNotMatch(screen(), /Failed to fetch/);
    assert.equal(ledgerReads(), before + 1, "sem rede: relê a lista");
    nextWrite = () => refusal(404, "statement_group_not_found");
    items = [];
    before = ledgerReads();
    await click("Retirar");
    assert.ok(screen().includes("Este lançamento já tinha sido retirado do extrato."), "404: diz o que aconteceu");
    assert.equal(ledgerReads(), before + 1, "404: relê a lista");
    assert.equal(button("Retirar"), undefined, "a linha retirada some da lista");
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = previousFetch;
    if (previousMocks === undefined) delete process.env.VITE_USE_MOCKS;
    else process.env.VITE_USE_MOCKS = previousMocks;
  }
});
