import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M01-01 (fatia 01c) — T-15: o modal "Registrar saída" da ficha do processo, com a rede dublada que fala o contrato
// do servidor (`POST /impound-processes/:id/exits` e `POST /impound-processes/:id/judicial-exit`, 201 `{data}` e os 4xx
// com `reason`). Prova: o modal valida antes de enviar e envia o corpo do contrato; sem permissão nenhum gesto aparece e
// o 403 do servidor não deixa nada acionável nem altera nada; o débito mostrado é EXATAMENTE o texto que o servidor
// devolveu (antes, o saldo da guia; depois, o `debtOpenAmount` do ato) — a tela não soma, não recalcula e não quita
// (CA-01C-04, mutação M-34).
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
void dom;

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ExitProcessModal, exitActions, exitDateProblem, judicialLock } = await import("../src/modules/patios/processes/components/ExitProcessModal");
const { ProcessExitDetail } = await import("../src/modules/patios/processes/components/ProcessExitDetail");
const { adaptProcessExitActResponse } = await import("../src/modules/patios/processes/processes.adapter");
const { formatMoney } = await import("../src/modules/patios/charges/charges.adapter");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const CONTEXT = { token: "token-teste", tenantId: "org-saidas", branchId: "fil-1", role: "Operação", permissions: ["impound:transition", "release:process"] };

const PROCESS = {
  id: "proc-saida",
  vehiclePlate: "SAI1D23",
  vehicleChassis: null,
  vehicleBrand: "Fiat",
  vehicleModel: "Strada",
  vehicleColor: "Branca",
  yardId: "yard-1",
  status: "ACTIVE_CUSTODY",
  statusLabel: "Custódia ativa",
  enteredAt: "2026-10-01T12:00:00.000Z",
} as unknown as Parameters<typeof ExitProcessModal>[0]["process"];

/** O saldo da guia de débitos (servidor) e o débito que o servidor grava no ato: DIFERENTES de propósito. */
const STATEMENT_BALANCE = "1234.50";
const SERVER_DEBT_ON_EXIT = "987.65";

type Call = { readonly method: string; readonly url: string; readonly body: Record<string, unknown> | null };
const calls: Call[] = [];
let response: { status: number; body: unknown } = { status: 201, body: {} };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function actBody(kind: "OTHER_DESTINATION" | "JUDICIAL") {
  return {
    data: {
      id: "saida-1",
      processId: PROCESS.id,
      kind,
      destinationType: kind === "JUDICIAL" ? null : "AUTHORITY",
      destinationLabel: kind === "JUDICIAL" ? "Ordem judicial" : "Órgão público",
      destinationRef: null,
      destinationYardId: null,
      exitAt: "2026-12-18T12:00:00.000Z",
      recordedAt: "2026-12-18T12:00:01.000Z",
      reason: kind === "JUDICIAL" ? null : "Requisição por ofício",
      courtCaseNumber: kind === "JUDICIAL" ? "0001234-56.2026.8.26.0100" : null,
      courtName: kind === "JUDICIAL" ? "1ª Vara Cível" : null,
      officerName: kind === "JUDICIAL" ? "Oficial de teste" : null,
      orderReference: kind === "JUDICIAL" ? "Mandado 77" : null,
      debtOpenAmount: kind === "JUDICIAL" ? SERVER_DEBT_ON_EXIT : null,
      termDocumentId: kind === "JUDICIAL" ? "doc-termo" : null,
    },
  };
}

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push({ method: init?.method ?? "GET", url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    if (url.startsWith("/yards")) return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    return json(response.status, response.body);
  }) as typeof fetch;
}

type Mounted = { container: MiniDomNode; done: unknown[]; unmount: () => Promise<void> };

async function mount(props: { canJudicial: boolean; debtBalance: string | null; status?: string; initialKind?: "other" | "judicial"; appearance?: "A" | "B" | "C" }): Promise<Mounted> {
  installFetch();
  const done: unknown[] = [];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(ExitProcessModal, {
        process: { ...PROCESS, status: (props.status ?? "ACTIVE_CUSTODY") as typeof PROCESS.status },
        context: CONTEXT,
        canJudicial: props.canJudicial,
        debtBalance: props.debtBalance,
        currency: "BRL",
        initialKind: props.initialKind,
        appearance: props.appearance ?? "A",
        onClose: () => undefined,
        onDone: (act: unknown) => done.push(act),
      }),
    );
  });
  await settle();
  return {
    container,
    done,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const field = (container: MiniDomNode, name: string) => elements(container, (el) => el.getAttribute("data-campo") === name)[0];
const submitButton = (container: MiniDomNode) => elements(container, (el) => el.localName === "button" && el.getAttribute("data-acao") === "registrar-saida")[0];

async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo não encontrado");
  const onChange = propsOf(el).onChange as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onChange, "function");
  await act(async () => onChange!({ target: { value }, currentTarget: { value } }));
  await settle();
}

async function submit(container: MiniDomNode) {
  const form = elements(container, (el) => el.localName === "form" && el.getAttribute("data-modal") === "registrar-saida")[0];
  assert.ok(form, "formulário do modal");
  const onSubmit = propsOf(form!).onSubmit as (ev: unknown) => void;
  await act(async () => onSubmit({ preventDefault() {} }));
  await settle();
}

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as (ev: unknown) => void;
  await act(async () => onClick({ preventDefault() {}, stopPropagation() {} }));
  await settle();
}

const posts = () => calls.filter((call) => call.method === "POST");

test("T-15a Sem permissão, nenhum gesto de saída; ordem judicial só com quem libera veículos", () => {
  const can = (granted: readonly string[]) => (permission: string) => granted.includes(permission);
  assert.deepEqual(exitActions(can([]), "ACTIVE_CUSTODY"), { register: false, judicial: false }, "sem impound:transition, nada");
  assert.deepEqual(exitActions(can(["release:process"]), "ACTIVE_CUSTODY"), { register: false, judicial: false });
  assert.deepEqual(exitActions(can(["impound:transition"]), "ACTIVE_CUSTODY"), { register: true, judicial: false });
  assert.deepEqual(exitActions(can(["impound:transition", "release:process"]), "JUDICIAL_HOLD"), { register: true, judicial: true });
  for (const status of ["RECEPTION", "RELEASED", "REMOVED_OTHER_DESTINATION", "REMOVED_JUDICIAL", "IN_REMOVAL"]) {
    assert.deepEqual(exitActions(can(["impound:transition", "release:process"]), status as never), { register: false, judicial: false }, `sem saída em ${status}`);
  }
});

test("T-15b Outro destino: valida antes de enviar e envia o corpo do contrato", async () => {
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  const m = await mount({ canJudicial: false, debtBalance: STATEMENT_BALANCE });
  try {
    assert.doesNotMatch(text(m.container), /Ordem judicial/, "sem release:process, a ordem judicial não aparece");
    // Sem motivo: não envia e diz o que falta.
    await submit(m.container);
    assert.equal(posts().length, 0, "nada enviado sem motivo");
    assert.match(text(m.container), /Informe o motivo da saída/);
    // Data no futuro: não envia.
    await type(field(m.container, "reason"), "Requisição por ofício");
    await type(field(m.container, "exitAt"), "2099-01-01T10:00");
    await submit(m.container);
    assert.equal(posts().length, 0, "nada enviado com data no futuro");
    assert.match(text(m.container), /A saída não pode ser no futuro/);
    // Antes da entrada: não envia.
    assert.equal(exitDateProblem("2026-09-30T10:00", "2026-10-01T12:00:00.000Z"), "A saída não pode ser antes da entrada no pátio.");

    await type(field(m.container, "exitAt"), "2026-12-01T09:30");
    await submit(m.container);
    const sent = posts();
    assert.equal(sent.length, 1, "um envio");
    assert.equal(sent[0]!.url, `/impound-processes/${PROCESS.id}/exits`);
    const body = sent[0]!.body!;
    assert.equal(body.destination_type, "AUTHORITY");
    assert.equal(body.reason, "Requisição por ofício");
    assert.equal(body.exit_at, new Date("2026-12-01T09:30").toISOString());
    assert.equal(m.done.length, 1, "o ato volta para a ficha");
  } finally {
    await m.unmount();
  }
});

test("T-15c Outro pátio exige pátio e vaga de destino", async () => {
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  const m = await mount({ canJudicial: false, debtBalance: STATEMENT_BALANCE });
  try {
    await type(field(m.container, "destination"), "SAME_TENANT_YARD");
    await type(field(m.container, "reason"), "Transferência");
    await submit(m.container);
    assert.equal(posts().length, 0, "sem pátio e vaga de destino, nada é enviado");
    assert.match(text(m.container), /Escolha o pátio de destino/);
  } finally {
    await m.unmount();
  }
});

test("T-15d 403 e 409 do servidor: aviso de que nada mudou, nenhum ato, nenhum gesto novo", async () => {
  for (const [status, reason, message] of [
    [403, "forbidden", /não permite/],
    [409, "debt_not_calculated", /Nada foi alterado/],
  ] as const) {
    response = { status, body: { error: { code: "ERR", reason, message: "x" } } };
    const m = await mount({ canJudicial: false, debtBalance: STATEMENT_BALANCE });
    try {
      await type(field(m.container, "reason"), "Requisição por ofício");
      await submit(m.container);
      assert.equal(posts().length, 1);
      assert.equal(m.done.length, 0, `${status}: nenhum ato registrado na ficha`);
      const alertText = text(m.container);
      assert.match(alertText, /Não foi possível registrar a saída/);
      assert.match(alertText, message);
      assert.equal(elements(m.container, (el) => el.getAttribute("data-saida-registrada") !== null).length, 0, "nenhum aviso de saída registrada");
    } finally {
      await m.unmount();
    }
  }
});

test("T-15e Ordem judicial: trava sem débito calculado e em bloqueio; o débito mostrado é o texto do servidor", async () => {
  // Travas: bloqueio judicial e débito sem cálculo.
  assert.equal(judicialLock({ status: "JUDICIAL_HOLD" } as never, STATEMENT_BALANCE), "hold");
  assert.equal(judicialLock({ status: "ACTIVE_CUSTODY" } as never, null), "debt");
  assert.equal(judicialLock({ status: "ACTIVE_CUSTODY" } as never, "0.00"), "debt");
  assert.equal(judicialLock({ status: "ACTIVE_CUSTODY" } as never, STATEMENT_BALANCE), null);

  let m = await mount({ canJudicial: true, debtBalance: null, initialKind: "judicial" });
  try {
    assert.match(text(m.container), /O débito ainda não foi calculado/);
    assert.equal(propsOf(submitButton(m.container)!).disabled, true, "sem débito calculado, o registro fica travado");
  } finally {
    await m.unmount();
  }

  response = { status: 201, body: actBody("JUDICIAL") };
  m = await mount({ canJudicial: true, debtBalance: STATEMENT_BALANCE, initialKind: "judicial" });
  try {
    // Antes de registrar: o saldo da guia, como o servidor devolveu, só formatado.
    const before = elements(m.container, (el) => el.hasAttribute("data-valor-debito"))[0];
    assert.ok(before);
    assert.equal(text(before!), `Débito apurado: ${formatMoney(STATEMENT_BALANCE, "BRL")}`);

    await submit(m.container);
    assert.equal(posts().length, 0, "obrigatórios vazios: nada enviado");
    assert.match(text(m.container), /Informe o número do processo judicial/);

    await type(field(m.container, "courtCaseNumber"), "0001234-56.2026.8.26.0100");
    await type(field(m.container, "courtName"), "1ª Vara Cível");
    await type(field(m.container, "officerName"), "Oficial de teste");
    await type(field(m.container, "officerFunctionalId"), "MAT-123");
    await type(field(m.container, "orderReference"), "Mandado 77");
    await submit(m.container);
    const sent = posts();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.url, `/impound-processes/${PROCESS.id}/judicial-exit`);
    assert.deepEqual(Object.keys(sent[0]!.body!).sort(), ["court_case_number", "court_name", "exit_at", "officer_functional_id", "officer_name", "order_reference"]);
    assert.equal(sent[0]!.body!.officer_functional_id, "MAT-123");
    assert.equal(/1234[.,]5|987[.,]65/.test(JSON.stringify(sent[0]!.body)), false, "a tela não envia valor de dinheiro");

    // Depois: o ato traz o débito que o SERVIDOR gravou, sem conta nenhuma do cliente.
    assert.equal(m.done.length, 1);
    const act = m.done[0] as { debtOpenAmount: string | null };
    assert.equal(act.debtOpenAmount, SERVER_DEBT_ON_EXIT, "o débito do ato é o texto do servidor");
  } finally {
    await m.unmount();
  }

  // O adaptador repassa o texto do servidor; ausente fica ausente (nunca 0, nunca o saldo).
  assert.equal(adaptProcessExitActResponse(actBody("JUDICIAL"))?.debtOpenAmount, SERVER_DEBT_ON_EXIT);
  assert.equal(adaptProcessExitActResponse({ data: { ...actBody("JUDICIAL").data, debtOpenAmount: undefined } })?.debtOpenAmount, null);

  // O aviso da ficha mostra exatamente o débito do ato.
  const detailContainer = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(detailContainer as unknown as Element);
  try {
    await act(async () => {
      root.render(h(ProcessExitDetail, { act: adaptProcessExitActResponse(actBody("JUDICIAL"))!, currency: "BRL" }));
    });
    const debt = elements(detailContainer, (el) => el.getAttribute("data-campo-saida") === "Débito na saída")[0];
    assert.ok(debt);
    assert.equal(text(debt!), `${formatMoney(SERVER_DEBT_ON_EXIT, "BRL")} · em aberto`);
    assert.doesNotMatch(text(detailContainer), new RegExp(formatMoney(STATEMENT_BALANCE, "BRL").replace(/[.$]/g, "\\$&")), "o saldo antigo não aparece no lugar do débito do ato");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(detailContainer);
  }
});

test("T-15f As 3 aparências do modal: A e C registram direto, B confere antes", async () => {
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  for (const appearance of ["A", "B", "C"] as const) {
    const m = await mount({ canJudicial: true, debtBalance: STATEMENT_BALANCE, appearance });
    try {
      const form = elements(m.container, (el) => el.localName === "form")[0];
      assert.equal(form?.getAttribute("data-aparencia-modal"), appearance);
      await type(field(m.container, "reason"), "Requisição por ofício");
      await submit(m.container);
      if (appearance === "B") {
        assert.equal(posts().length, 0, "a B mostra o passo de conferir antes de enviar");
        assert.ok(elements(m.container, (el) => el.getAttribute("data-passo") === "conferir")[0]);
        await press(elements(m.container, (el) => el.localName === "button" && text(el).includes("Voltar"))[0]);
        assert.ok(field(m.container, "reason"), "Voltar devolve aos campos");
        await submit(m.container);
        await submit(m.container);
      }
      assert.equal(posts().length, 1, `${appearance}: um envio`);
      assert.equal(m.done.length, 1);
    } finally {
      await m.unmount();
    }
  }
});
