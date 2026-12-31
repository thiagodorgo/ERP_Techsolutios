import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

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

/** O mandado guardado que a leitura da ficha devolve para a saída judicial (B-SAIDA-JUDICIAL-MANDADO). */
const MANDADO = { id: "mand-1", entityType: "custody_document", entityId: PROCESS.id, fileName: "mandado.pdf", contentType: "application/pdf", sizeBytes: 100, status: "stored", documentType: "mandado", uploadedAt: "2026-12-18T11:00:00.000Z" };

type Call = { readonly method: string; readonly url: string; readonly body: Record<string, unknown> | null };
const calls: Call[] = [];
let attachmentsReadStatus = 200;
let fichaWithoutDocuments = false;
let response: { status: number; body: unknown } = { status: 201, body: {} };
let statementResponse: { status: number; body: unknown } = { status: 200, body: { data: { processId: PROCESS.id, currency: "BRL", lines: [], total: "410.00", paidTotal: "0.00", balance: "410.00" } } };
let custodyDocuments: ReadonlyArray<{ id: string; documentType?: string; uploadedAt?: string; uploadedByName?: string | null; status?: string }> = [];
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
      authorizationDocumentKind: kind === "OTHER_DESTINATION" ? "RELEASE_DOCUMENT" : null,
    },
  };
}

/** A leitura da ficha alimenta as duas listas (outro destino e ordem judicial). O MANDADO entra SEMPRE (o filtro por
    tipo o esconde quando o tipo não é aceito); `custodyDocuments` é o extra que cada teste define. */
function fichaBody() {
  const documents = [MANDADO, ...custodyDocuments].map((item) => {
    const row = item as { id: string; documentType?: string; fileName?: string; uploadedAt?: string; uploadedByName?: string | null };
    return { id: row.id, documentType: row.documentType, fileName: row.fileName ?? null, uploadedAt: row.uploadedAt, uploadedByName: row.uploadedByName ?? null };
  });
  return { data: { id: PROCESS.id, vehiclePlate: PROCESS.vehiclePlate, status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", ...(fichaWithoutDocuments ? {} : { exitDocuments: documents }) } };
}

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const isForm = init?.body instanceof FormData;
    calls.push({
      method: init?.method ?? "GET",
      url,
      body: isForm ? { __form_data: true } : init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    });
    if (url.startsWith("/attachments")) {
      if ((init?.method ?? "GET") === "POST") return json(200, { data: { id: "doc-novo", entityType: "custody_document", entityId: PROCESS.id, status: "stored" } });
      return json(404, { error: { code: "ERR", reason: "not_found", message: "a saída não lista o acervo de anexos" } });
    }
    if (url === `/impound-processes/${PROCESS.id}` && (init?.method ?? "GET") === "GET") {
      if (attachmentsReadStatus !== 200) return json(attachmentsReadStatus, { error: { code: "ERR", reason: "forbidden", message: "x" } });
      return json(200, fichaBody());
    }
    if (url === `/impound-processes/${PROCESS.id}/charges/statement`) return json(statementResponse.status, statementResponse.body);
    if (url.startsWith("/yards")) return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    return json(response.status, response.body);
  }) as typeof fetch;
}

type Mounted = { container: MiniDomNode; done: unknown[]; refreshCount: () => number; unmount: () => Promise<void> };

async function mount(props: { canOther?: boolean; canJudicial: boolean; canAttach?: boolean; debtBalance: string | null; status?: string; initialKind?: "other" | "judicial"; appearance?: "A" | "B" | "C"; canReadDebt?: boolean; attachmentsStatus?: number }): Promise<Mounted> {
  attachmentsReadStatus = props.attachmentsStatus ?? 200;
  installFetch();
  const done: unknown[] = [];
  let refreshCount = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(ExitProcessModal, {
        process: { ...PROCESS, status: (props.status ?? "ACTIVE_CUSTODY") as typeof PROCESS.status },
        context: CONTEXT,
        canOther: props.canOther ?? true,
        canJudicial: props.canJudicial,
        canAttach: props.canAttach ?? false,
        canReadDebt: props.canReadDebt ?? false,
        onRefreshStatement: async () => { refreshCount++; },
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
    refreshCount: () => refreshCount,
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

async function chooseDocument(container: MiniDomNode, id: string) {
  const el = elements(container, (node) => node.localName === "input" && node.getAttribute("data-documento-id") === id)[0];
  assert.ok(el, `radio do documento ${id}`);
  const onChange = propsOf(el).onChange as ((ev: unknown) => void) | undefined;
  await act(async () => onChange?.({}));
  await settle();
}

const posts = () => calls.filter((call) => call.method === "POST");

/** Os quatro papéis, com as chaves que cada um tem de verdade para sair com o veículo. */
const OPERATOR = ["impound:transition", "release:process"];
const APPROVER = [...OPERATOR, "release:approve"];
const can = (granted: readonly string[]) => (permission: string) => granted.includes(permission);
const NONE = { register: false, other: false, judicial: false };

test("a tela so oferece o que o servidor aceita (gestos por perfil)", async () => {
  const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog.js");
  const real = (key: string) => (ROLE_PERMISSIONS as Readonly<Record<string, readonly string[]>>)[key]!;
  for (const status of ["ACTIVE_CUSTODY", "JUDICIAL_HOLD"] as const) {
    for (const key of ["legacy_yard_operator", "legacy_release_operator"]) {
      assert.deepEqual(exitActions(can(real(key)), status), { register: true, other: false, judicial: true }, `${key}: só a ordem judicial`);
    }
    for (const key of ["legacy_yard_supervisor", "legacy_unit_manager", "manager", "tenant_admin"]) {
      assert.deepEqual(exitActions(can(real(key)), status), { register: true, other: true, judicial: true }, key);
    }
    assert.deepEqual(exitActions(can(["impound:transition", "release:approve"]), status), { register: true, other: true, judicial: false });
    for (const granted of [[], ["impound:transition"], ["release:process"], ["release:approve"], ["release:approve", "release:process"]]) {
      assert.deepEqual(exitActions(can(granted), status), NONE, granted.join("+") || "sem nada");
    }
  }
  for (const status of ["RECEPTION", "RELEASED", "REMOVED_OTHER_DESTINATION", "REMOVED_JUDICIAL", "IN_REMOVAL"]) {
    assert.deepEqual(exitActions(can(APPROVER), status as never), NONE, `sem saída em ${status}`);
  }
  assert.equal(exitDateProblem("2026-09-30T10:00", "2026-10-01T12:00:00.000Z"), "A saída não pode ser antes da entrada no pátio.");
});

test("a tela so oferece o que o servidor aceita (o plantao abre direto na ordem judicial)", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const m = await mount({ canOther: false, canJudicial: true, debtBalance: STATEMENT_BALANCE, appearance });
    try {
      assert.ok(field(m.container, "courtCaseNumber"), `${appearance}: já nos campos da ordem`);
      assert.doesNotMatch(text(m.container), /Outro destino/, "a escolha não aparece");
      assert.equal(propsOf(submitButton(m.container)!).disabled, false);
    } finally {
      await m.unmount();
    }
  }
});

test("outro destino envia o contrato do servidor (caminho inteiro na tela)", async () => {
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  for (const appearance of ["A", "B", "C"] as const) {
    const m = await mount({ canJudicial: false, canAttach: true, debtBalance: STATEMENT_BALANCE, appearance });
    try {
      assert.ok(field(m.container, "destinationType"), `${appearance}: o formulário de outro destino abre`);
      assert.ok(field(m.container, "documentKind"), `${appearance}: o tipo do documento é declarado`);
      assert.ok(field(m.container, "authorityReference"), `${appearance}: o número é pedido`);
      assert.ok(field(m.container, "reason"), `${appearance}: o motivo da saída é pedido`);
      assert.doesNotMatch(text(m.container), /Ordem judicial/, "sem a escolha quando a pessoa só autoriza");

      await chooseDocument(m.container, "doc-1");
      await type(field(m.container, "authorityReference"), "Ofício 123/2026");
      await type(field(m.container, "reason"), "Veículo reivindicado pelo órgão");
      await type(field(m.container, "exitAt"), "2026-12-01T09:30");
      await submit(m.container);

      if (appearance === "B") {
        assert.equal(posts().length, 0, "a B mostra o passo de conferir antes de enviar");
        assert.ok(elements(m.container, (el) => el.getAttribute("data-passo") === "conferir")[0]);
        await press(elements(m.container, (el) => el.localName === "button" && text(el).includes("Voltar"))[0]);
        await submit(m.container);
        await submit(m.container);
      }

      const sent = posts();
      assert.equal(sent.length, 1, `${appearance}: um envio`);
      assert.equal(sent[0]!.url, `/impound-processes/${PROCESS.id}/exits`);
      const body = sent[0]!.body as Record<string, unknown>;
      assert.deepEqual(Object.keys(body).sort(), ["authority_reference", "confirmed_debt_amount", "destination_type", "document_id", "document_kind", "exit_at", "reason"], "o corpo exato do contrato");
      assert.equal(body.confirmed_debt_amount, STATEMENT_BALANCE, "o valor que estava na tela, para o servidor conferir");
      assert.equal(body.destination_type, "AUTHORITY");
      assert.equal(body.document_id, "doc-1");
      assert.equal(body.document_kind, "RELEASE_DOCUMENT");
      assert.equal(body.authority_reference, "Ofício 123/2026");
      assert.equal(m.done.length, 1, `${appearance}: o ato chega à ficha (o carro saiu)`);
      const act = m.done[0] as { authorizationDocumentKind: string | null };
      assert.equal(act.authorizationDocumentKind, "RELEASE_DOCUMENT", "a resposta diz o que o documento é");
    } finally {
      await m.unmount();
    }
  }
});

test("outro destino: furto exige o boletim com número e delegacia", async () => {
  response = { status: 201, body: { ...actBody("OTHER_DESTINATION"), data: { ...actBody("OTHER_DESTINATION").data, destinationType: "THEFT_REPORT", destinationLabel: "Comunicação de furto", authorizationDocumentKind: "POLICE_REPORT" } } };
  custodyDocuments = [{ id: "doc-b", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: STATEMENT_BALANCE });
  try {
    await type(field(m.container, "destinationType"), "THEFT_REPORT");
    assert.ok(field(m.container, "authorityReference"), "número do boletim");
    assert.ok(field(m.container, "issuerBody"), "delegacia aparece no furto");
    assert.equal(field(m.container, "issuerName"), undefined, "quem mandou não aparece no furto");
    assert.match(text(m.container), /Boletim de furto/);
    assert.equal(field(m.container, "documentKind"), undefined, "o tipo não é escolhido: furto é boletim");

    await chooseDocument(m.container, "doc-b");
    await type(field(m.container, "authorityReference"), "BO 456/2026");
    await type(field(m.container, "issuerBody"), "Delegacia Central");
    await type(field(m.container, "reason"), "Furto comunicado pelo proprietário");
    await submit(m.container);

    const sent = posts();
    assert.equal(sent.length, 1);
    const body = sent[0]!.body as Record<string, unknown>;
    assert.equal(body.destination_type, "THEFT_REPORT");
    assert.equal(body.document_kind, "POLICE_REPORT");
    assert.equal(body.issuer_body, "Delegacia Central");
    assert.equal("issuer_name" in body, false);
    assert.equal(m.done.length, 1);
  } finally {
    await m.unmount();
  }
});

test("outro destino: ordem escrita envia quem mandou e o órgão", async () => {
  response = { status: 201, body: { ...actBody("OTHER_DESTINATION"), data: { ...actBody("OTHER_DESTINATION").data, authorizationDocumentKind: "WRITTEN_ORDER" } } };
  custodyDocuments = [{ id: "doc-o", documentType: "mandado", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: "350.00" });
  try {
    await type(field(m.container, "documentKind"), "WRITTEN_ORDER");
    assert.ok(field(m.container, "issuerName"), "quem mandou aparece na ordem escrita");
    assert.ok(field(m.container, "issuerBody"), "o órgão aparece na ordem escrita");

    await chooseDocument(m.container, "doc-o");
    await type(field(m.container, "authorityReference"), "Ordem 9/2026");
    await type(field(m.container, "issuerName"), "Delegado Exemplo");
    await type(field(m.container, "issuerBody"), "Delegacia de Trânsito");
    await type(field(m.container, "reason"), "Ordem escrita recebida");
    await submit(m.container);

    const sent = posts();
    assert.equal(sent.length, 1);
    const body = sent[0]!.body as Record<string, unknown>;
    assert.equal(body.document_kind, "WRITTEN_ORDER");
    assert.equal(body.issuer_name, "Delegado Exemplo");
    assert.equal(body.issuer_body, "Delegacia de Trânsito");
    assert.equal(m.done.length, 1);
  } finally {
    await m.unmount();
  }
});

test("outro destino: recusa do servidor vira frase clara e nenhuma saída", async () => {
  response = { status: 409, body: { error: { code: "ERR", reason: "exit_debts_unsettled", message: "x" } } };
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: "350.00" });
  try {
    await chooseDocument(m.container, "doc-1");
    await type(field(m.container, "authorityReference"), "Ofício 123/2026");
    await type(field(m.container, "reason"), "Veículo reivindicado pelo órgão");
    await submit(m.container);
    assert.equal(m.done.length, 0, "nenhum ato registrado");
    assert.match(text(m.container), /Há valor a pagar/, "a recusa fala o que fazer em português");
    assert.match(text(m.container), /A saída não foi realizada/);
    assert.equal(posts().length, 1, "a tentativa chegou ao servidor");
  } finally {
    await m.unmount();
  }
});

test("outro destino: documentação obrigatória não sai sem o documento escolhido", async () => {
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: STATEMENT_BALANCE });
  try {
    await type(field(m.container, "authorityReference"), "Ofício 123/2026");
    await type(field(m.container, "reason"), "Veículo reivindicado pelo órgão");
    await submit(m.container);
    assert.equal(posts().length, 0, "sem documento, nada sai da tela");
    assert.match(text(m.container), /Escolha ou anexe o documento/);
  } finally {
    await m.unmount();
  }
});

test("a tela so oferece o que o servidor aceita (cada recusa explicada)", async () => {
  const { processExitErrorMessage } = await import("../src/modules/patios/processes/processes.service");
  const generic = new Set([403, 409, 422].map((status) => processExitErrorMessage(null, status)));
  for (const [reason, status] of [
    ["exit_authorization_required", 403], ["repair_uses_release_flow", 409], ["yard_transfer_unavailable", 409], ["authority_reference_required", 422],
    ["release_document_required", 422], ["exit_document_kind_mismatch", 422], ["order_issuer_required", 422], ["police_report_station_required", 422],
    ["police_report_is_seizure_number", 422], ["release_second_person_required", 409], ["exit_debts_unsettled", 409], ["exit_no_charges_posted", 409], ["judicial_order_document_required", 422],
    ["charges_missing", 409], ["exit_blocked_by_renajud", 409],
  ] as const) {
    const message = processExitErrorMessage(reason, status);
    assert.equal(generic.has(message), false, `${reason} tem frase própria`);
    assert.doesNotMatch(message, /_|tenant|release/i, reason);
  }
});

test("a tela so oferece o que o servidor aceita (mover vaga so no patio atual)", async () => {
  const { SpotPickerModal, messageFor } = await import("../src/modules/patios/processes/components/SpotPickerModal");
  const { ApiError } = await import("../src/services/api/client");
  const yards = ["yard-1", "yard-2"].map((id) => ({ id, name: `Pátio ${id}` }));
  const offered = async (currentYardId: string | null) => {
    // Os pátios vêm da consulta própria da escolha de vaga (impound:allocate), não mais do mapa de pátios (yard:read).
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      assert.match(url, /\/impound-processes\/spot-options(\?|$)/, "a janela só consulta as opções de vaga");
      return json(200, { data: { yards: url.includes("yard_id=") ? [] : yards, spots: [] } });
    }) as typeof fetch;
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => {
        root.render(h(SpotPickerModal, { processId: PROCESS.id, mode: "move", fromSpotId: "vaga-1", currentYardId, context: CONTEXT, onClose: () => undefined, onDone: () => undefined }));
      });
      await settle();
      return elements(container, (el) => el.localName === "option").map((el) => String(propsOf(el).value)).filter((value) => value.startsWith("yard-"));
    } finally {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    }
  };
  assert.deepEqual(await offered("yard-1"), ["yard-1"]);
  assert.deepEqual(await offered(null), ["yard-1", "yard-2"], "em remoção, todos os que a pessoa alcança");
  for (const reason of ["yard_transfer_unavailable", "process_left_yard"]) {
    const refused = Object.assign(Object.create(ApiError.prototype) as object, { status: 409, reason });
    assert.doesNotMatch(messageFor(refused), /não está mais livre/, reason);
  }
});

test("T-15d 403 e 409 do servidor: aviso, nenhum ato, nenhum gesto novo", async () => {
  for (const [status, reason, message] of [
    [403, "forbidden", /não permite/],
    [409, "debt_not_calculated", /Confira a ficha e o extrato/],
  ] as const) {
    response = { status, body: { error: { code: "ERR", reason, message: "x" } } };
    const m = await mount({ canOther: false, canJudicial: true, debtBalance: STATEMENT_BALANCE });
    try {
      await fillOrder(m.container);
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

async function selectMandado(container: MiniDomNode) {
  const radio = elements(container, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).name === "mandado")[0];
  assert.ok(radio, "mandado guardado para escolher");
  const onChange = propsOf(radio).onChange as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onChange, "function");
  await act(async () => onChange!({}));
  await settle();
}

async function fillOrder(container: MiniDomNode) {
  for (const [name, value] of [
    ["courtCaseNumber", "0001234-56.2026.8.26.0100"], ["courtName", "1ª Vara Cível"], ["officerName", "Oficial de teste"], ["officerFunctionalId", "MAT-123"], ["orderReference", "Mandado 77"],
  ] as const) await type(field(container, name), value);
  await selectMandado(container);
}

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

    await fillOrder(m.container);
    // Data no futuro: não envia.
    await type(field(m.container, "exitAt"), "2099-01-01T10:00");
    await submit(m.container);
    assert.equal(posts().length, 0, "nada enviado com data no futuro");
    assert.match(text(m.container), /A saída não pode ser no futuro/);
    await type(field(m.container, "exitAt"), "2026-12-01T09:30");
    await submit(m.container);
    const sent = posts();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.url, `/impound-processes/${PROCESS.id}/judicial-exit`);
    assert.deepEqual(Object.keys(sent[0]!.body!).sort(), ["confirmed_debt_amount", "court_case_number", "court_name", "document_id", "exit_at", "officer_functional_id", "officer_name", "order_reference"]);
    assert.equal(sent[0]!.body!.confirmed_debt_amount, STATEMENT_BALANCE, "o valor que estava na tela, para o servidor conferir");
    assert.equal(sent[0]!.body!.officer_functional_id, "MAT-123");
    assert.equal(sent[0]!.body!.exit_at, new Date("2026-12-01T09:30").toISOString());
    assert.equal(/987[.,]65/.test(JSON.stringify(sent[0]!.body)), false, "a tela não manda o valor a gravar: só o conferido");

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
    // O aviso da saída judicial leva ao termo guardado; a saída para outro destino não tem esse termo.
    let opened = 0;
    const termButton = () => elements(detailContainer, (el) => el.localName === "button" && /Imprimir termo de liberação/.test(text(el)))[0];
    await act(async () => { root.render(h(ProcessExitDetail, { act: adaptProcessExitActResponse(actBody("OTHER_DESTINATION"))!, onOpenTerm: () => { opened += 1; } })); });
    assert.equal(termButton(), undefined);
    await act(async () => { root.render(h(ProcessExitDetail, { act: adaptProcessExitActResponse(actBody("JUDICIAL"))!, currency: "BRL", onOpenTerm: () => { opened += 1; } })); });
    await act(async () => (propsOf(termButton()!).onClick as () => void)());
    assert.equal(opened, 1);
    assert.doesNotMatch(text(detailContainer), new RegExp(formatMoney(STATEMENT_BALANCE, "BRL").replace(/[.$]/g, "\\$&")), "o saldo antigo não aparece no lugar do débito do ato");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(detailContainer);
  }
});

test("T-15f As 3 aparências do modal: A e C registram direto, B confere antes", async () => {
  response = { status: 201, body: actBody("JUDICIAL") };
  for (const appearance of ["A", "B", "C"] as const) {
    const m = await mount({ canJudicial: true, debtBalance: STATEMENT_BALANCE, initialKind: "judicial", appearance });
    try {
      const form = elements(m.container, (el) => el.localName === "form")[0];
      assert.equal(form?.getAttribute("data-aparencia-modal"), appearance);
      await fillOrder(m.container);
      await submit(m.container);
      if (appearance === "B") {
        assert.equal(posts().length, 0, "a B mostra o passo de conferir antes de enviar");
        assert.ok(elements(m.container, (el) => el.getAttribute("data-passo") === "conferir")[0]);
        await press(elements(m.container, (el) => el.localName === "button" && text(el).includes("Voltar"))[0]);
        assert.ok(field(m.container, "orderReference"), "Voltar devolve aos campos");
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

// B-SAIDA-JUDICIAL-MANDADO (cap1177) — o rodapé com o botão de registrar fica PREGADO (sticky, `.exit-process-footer`) para
// o botão nunca sumir da vista (regra do dono: botão sem precisar rolar). O teste prende a marcação que o CSS usa.
test("T-15g o rodapé da janela fica pregado para o botão de registrar não sumir ao rolar", async () => {
  response = { status: 201, body: actBody("JUDICIAL") };
  for (const appearance of ["A", "B", "C"] as const) {
    const m = await mount({ canOther: false, canJudicial: true, debtBalance: STATEMENT_BALANCE, initialKind: "judicial", appearance });
    try {
      const footer = elements(m.container, (el) => el.getAttribute("data-rodape-modal") !== null);
      assert.equal(footer.length, 1, `${appearance}: um rodapé só`);
      assert.equal(hasClass(footer[0]!, "exit-process-footer"), true, `${appearance}: o rodapé é o sticky`);
      assert.equal(elements(footer[0]!, (el) => el.localName === "button" && el.getAttribute("data-acao") === "registrar-saida").length, 1, `${appearance}: o botão de registrar está no rodapé`);
    } finally {
      await m.unmount();
    }
  }
});
test("o motivo de autorizar sozinho só aparece quando o servidor exigir (release_second_person_required), com foco e sem perder o digitado", async () => {
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  response = { status: 409, body: { error: { code: "ERR", reason: "release_second_person_required", message: "x" } } };
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: STATEMENT_BALANCE });
  try {
    // Por padrão o campo não aparece.
    assert.equal(field(m.container, "samePersonReason"), undefined, "some por padrão");

    await chooseDocument(m.container, "doc-1");
    await type(field(m.container, "authorityReference"), "Ofício 123/2026");
    await type(field(m.container, "reason"), "Veículo reivindicado");
    await submit(m.container);
    assert.equal(m.done.length, 0, "sem o motivo, o servidor recusa e nada sai");

    // A recusa revela o campo, com a frase do servidor e o foco nele.
    assert.ok(field(m.container, "samePersonReason"), "aparece com a recusa do servidor");
    assert.match(text(m.container), /motivo escrito/, "a frase do servidor");
    assert.equal(dom.doc.activeElement, field(m.container, "samePersonReason"), "o foco vai para o campo");
    // O que já foi digitado não se perdeu.
    assert.equal(propsOf(field(m.container, "authorityReference")!).value, "Ofício 123/2026");

    // Preenche o motivo e reenvia: o servidor aceita e o motivo vai no corpo do contrato.
    response = { status: 201, body: actBody("OTHER_DESTINATION") };
    await type(field(m.container, "samePersonReason"), "Conferi sozinho por falta de segundo");
    await submit(m.container);
    const sent = posts();
    assert.equal(sent.length, 2, "uma tentativa recusada e uma aceita");
    assert.equal((sent[1]!.body as Record<string, unknown>).same_person_reason, "Conferi sozinho por falta de segundo");
    assert.equal(m.done.length, 1, "com o motivo, o ato chega à ficha");
  } finally {
    await m.unmount();
  }
});

test("a lista de documentos guardados distingue um do outro: tipo, data e hora e quem guardou", async () => {
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  custodyDocuments = [
    { id: "doc-a", documentType: "oficio", uploadedAt: "2026-12-18T10:15:00.000Z", uploadedByName: "Maria", status: "stored" },
    { id: "doc-b", documentType: "oficio", uploadedAt: "2026-12-19T14:40:00.000Z", uploadedByName: "Maria", status: "stored" },
  ];
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: STATEMENT_BALANCE });
  try {
    const lineA = elements(m.container, (el) => el.getAttribute("data-documento-linha") === "doc-a")[0];
    const lineB = elements(m.container, (el) => el.getAttribute("data-documento-linha") === "doc-b")[0];
    assert.ok(lineA && lineB, "as duas linhas aparecem");
    const ta = text(lineA!);
    const tb = text(lineB!);
    assert.match(ta, /Ofício/, "o tipo");
    assert.match(ta, /Maria/, "quem guardou");
    assert.match(ta, /18\/12\/2026/, "data e hora do primeiro");
    assert.match(tb, /19\/12\/2026/, "data e hora do segundo");
    assert.notEqual(ta, tb, "dois ofícios da mesma pessoa não ficam iguais na lista");
  } finally {
    await m.unmount();
  }
});

test("trocar o destino para furto limpa o documento incompatível (mandado não vira boletim)", async () => {
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  custodyDocuments = [
    { id: "doc-mandado", documentType: "mandado", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" },
    { id: "doc-oficio", documentType: "oficio", uploadedAt: "2026-12-18T10:05:00.000Z", uploadedByName: null, status: "stored" },
  ];
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: STATEMENT_BALANCE });
  try {
    await chooseDocument(m.container, "doc-mandado");
    await type(field(m.container, "destinationType"), "THEFT_REPORT");
    // O mandado some da lista do furto (só ofício) e a escolha é limpa.
    assert.equal(elements(m.container, (el) => el.getAttribute("data-documento-id") === "doc-mandado")[0], undefined, "o mandado não é oferecido no furto");
    assert.ok(elements(m.container, (el) => el.getAttribute("data-documento-id") === "doc-oficio")[0], "o ofício é oferecido no furto");

    // Sem documento compatível escolhido, a validação volta a pedir documento (nada sai da tela).
    await type(field(m.container, "authorityReference"), "BO 456/2026");
    await type(field(m.container, "issuerBody"), "Delegacia Central");
    await type(field(m.container, "reason"), "Furto comunicado");
    await submit(m.container);
    assert.equal(posts().length, 0, "sem documento compatível, nada sai");
    assert.match(text(m.container), /Escolha ou anexe o documento/);

    // Escolhe o ofício e envia: o document_id é o ofício, NUNCA o mandado.
    await chooseDocument(m.container, "doc-oficio");
    await submit(m.container);
    const sent = posts();
    assert.equal(sent.length, 1);
    const body = sent[0]!.body as Record<string, unknown>;
    assert.equal(body.document_id, "doc-oficio");
    assert.equal(body.document_kind, "POLICE_REPORT");
    assert.equal(m.done.length, 1);
  } finally {
    await m.unmount();
  }
});

test("trocar destino ou tipo limpa até ofício compatível e os dados do ato anterior", async () => {
  custodyDocuments = [{ id: "doc-oficio", documentType: "oficio", uploadedAt: "2026-12-18T10:05:00.000Z", uploadedByName: null, status: "stored" }];
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  for (const change of ["destination", "kind"] as const) {
    const m = await mount({ canJudicial: false, canAttach: true, debtBalance: STATEMENT_BALANCE });
    try {
      await type(field(m.container, "documentKind"), "WRITTEN_ORDER");
      await chooseDocument(m.container, "doc-oficio");
      await type(field(m.container, "authorityReference"), "Ofício anterior");
      await type(field(m.container, "issuerBody"), "Órgão anterior");
      await type(field(m.container, "issuerName"), "Pessoa anterior");
      await type(field(m.container, "reason"), "Motivo anterior");
      if (change === "destination") {
        await type(field(m.container, "destinationType"), "THEFT_REPORT");
        assert.equal(propsOf(field(m.container, "issuerBody")!).value, "", "órgão não segue para outro destino");
      } else {
        await type(field(m.container, "documentKind"), "RELEASE_DOCUMENT");
      }
      const radio = elements(m.container, (el) => el.getAttribute("data-documento-id") === "doc-oficio")[0];
      assert.ok(radio, "o ofício continua disponível, mas não pode continuar escolhido");
      assert.equal(propsOf(radio!).checked, false, `${change}: documento não continua escolhido`);
      assert.equal(propsOf(field(m.container, "authorityReference")!).value, "", `${change}: número limpo`);
      assert.equal(propsOf(field(m.container, "reason")!).value, "", `${change}: motivo limpo`);
      if (change === "kind") {
        await type(field(m.container, "documentKind"), "WRITTEN_ORDER");
        assert.equal(propsOf(field(m.container, "issuerBody")!).value, "", "órgão não ressurge");
        assert.equal(propsOf(field(m.container, "issuerName")!).value, "", "pessoa não ressurge");
      }
      await submit(m.container);
      assert.equal(posts().length, 0, `${change}: sem novo documento não envia`);
    } finally {
      await m.unmount();
    }
  }
});

test("saída retroativa: texto informa que as diárias são apuradas até o registro", async () => {
  for (const kind of ["other", "judicial"] as const) {
    const m = await mount({ canOther: true, canJudicial: true, canAttach: true, debtBalance: STATEMENT_BALANCE, initialKind: kind });
    try {
      await type(field(m.container, "exitAt"), "2026-12-01T09:30");
      const content = text(m.container);
      assert.match(content, /diárias.*até.*registro/i, `${kind}: prazo é o registro`);
      assert.match(content, /data anterior.*não apaga/i, `${kind}: a data retroativa não apaga diárias`);
      assert.doesNotMatch(content, /diárias param de contar na data da saída/i);
    } finally {
      await m.unmount();
    }
  }
});

test("anexar mandado só aparece para quem tem a permissão de anexar", async () => {
  for (const canAttach of [false, true]) {
    const m = await mount({ canOther: false, canJudicial: true, canAttach, debtBalance: STATEMENT_BALANCE, initialKind: "judicial" });
    try {
      const buttons = elements(m.container, (el) => el.getAttribute("data-acao") === "anexar-mandado");
      const inputs = elements(m.container, (el) => el.getAttribute("aria-label") === "Arquivo do mandado judicial");
      assert.equal(buttons.length, canAttach ? 1 : 0, "botão respeita permissão de anexar");
      assert.equal(inputs.length, canAttach ? 1 : 0, "entrada de arquivo também fica oculta");
      assert.ok(elements(m.container, (el) => el.localName === "input" && propsOf(el).name === "mandado")[0], "pode escolher mandado já guardado");
    } finally {
      await m.unmount();
    }
  }
});

test("recusa por débito relê o extrato e mostra saldo novo, sem afirmar que nada mudou", async () => {
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  response = { status: 409, body: { error: { code: "ERR", reason: "exit_debts_unsettled", message: "x" } } };
  for (const mode of ["success", "failure", "no-permission"] as const) {
    statementResponse = mode === "failure" ? { status: 503, body: {} } : { status: 200, body: { data: { processId: PROCESS.id, currency: "BRL", lines: [], total: "410.00", paidTotal: "0.00", balance: "410.00" } } };
    const m = await mount({ canJudicial: false, canAttach: true, canReadDebt: mode !== "no-permission", debtBalance: mode === "no-permission" ? null : "350.00" });
    try {
      await chooseDocument(m.container, "doc-1");
      await type(field(m.container, "authorityReference"), "Ofício 123/2026");
      await type(field(m.container, "reason"), "Requisição");
      await submit(m.container);
      const content = text(m.container);
      assert.match(content, /saída não foi realizada/i);
      assert.doesNotMatch(content, /Nada foi alterado|débito continuam como estavam/i);
      assert.doesNotMatch(content, /350,00/, "saldo anterior não é mostrado como atual");
      assert.equal(m.done.length, 0);
      if (mode === "success") {
        assert.match(content.replace(/\u00a0/g, " "), /extrato atualizado: débito agora de R\$ 410,00/i, "o valor novo está na própria recusa");
        assert.match(content, /410,00/, "mostra o saldo relido");
        assert.equal(m.refreshCount(), 1, "atualiza também a guia de débitos da ficha");
      } else {
        assert.doesNotMatch(content, /410,00/, "não inventa valor");
        assert.match(content, /não foi possível.*extrato/i);
      }
      const reads = calls.filter((call) => call.url.endsWith("/charges/statement"));
      assert.equal(reads.length, mode === "no-permission" ? 0 : 1, "só consulta valor para quem pode ler");
    } finally {
      await m.unmount();
    }
  }
});

test("documentos: recusa e falha de leitura nunca são apresentadas como lista vazia", async () => {
  for (const kind of ["other", "judicial"] as const) {
    for (const status of [403, 503]) {
      const m = await mount({ canOther: true, canJudicial: true, canAttach: false, debtBalance: STATEMENT_BALANCE, initialKind: kind, attachmentsStatus: status });
      try {
        const content = text(m.container);
        if (status === 403) assert.match(content, /não tem acesso aos documentos/i, `${kind}: 403`);
        else assert.match(content, /não foi possível carregar os documentos/i, `${kind}: falha de rede`);
        assert.doesNotMatch(content, /nenhum documento guardado|nenhum mandado guardado/i, `${kind}: erro não prova ausência`);
      } finally {
        await m.unmount();
      }
    }
  }
});

test("o valor confirmado vai no pedido; se o servidor apurou outro, mostra o novo e pede confirmação outra vez", async () => {
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  statementResponse = { status: 200, body: { data: { processId: PROCESS.id, currency: "BRL", lines: [], total: "410.00", paidTotal: "0.00", balance: "410.00" } } };
  for (const kind of ["other", "judicial"] as const) {
    response = { status: 409, body: { error: { code: "ERR", reason: "exit_debt_changed", message: "x" } } };
    const m = await mount({ canOther: true, canJudicial: true, canAttach: true, canReadDebt: true, debtBalance: "350.00", initialKind: kind });
    try {
      if (kind === "other") {
        await chooseDocument(m.container, "doc-1");
        await type(field(m.container, "authorityReference"), "Ofício 123/2026");
        await type(field(m.container, "reason"), "Requisição");
      } else {
        for (const name of ["courtCaseNumber", "courtName", "officerName", "officerFunctionalId", "orderReference"]) await type(field(m.container, name), "X-1");
        const radio = elements(m.container, (node) => node.localName === "input" && propsOf(node).name === "mandado")[0]!;
        await act(async () => (propsOf(radio).onChange as () => void)());
        await settle();
      }
      const posts = () => calls.filter((call) => call.method === "POST" && /exit/.test(call.url));
      await submit(m.container);
      assert.equal(posts()[0]!.body!.confirmed_debt_amount, "350.00", `${kind}: envia o valor que estava na tela`);
      assert.equal(m.done.length, 0);
      assert.match(text(m.container), /valor do débito mudou/i);
      assert.match(text(m.container), /410,00/, `${kind}: mostra o valor novo`);
      response = { status: 201, body: actBody(kind === "judicial" ? "JUDICIAL" : "OTHER_DESTINATION") };
      await submit(m.container);
      assert.equal(posts()[1]!.body!.confirmed_debt_amount, "410.00", `${kind}: a nova confirmação leva o valor novo`);
      assert.equal(m.done.length, 1);
    } finally {
      await m.unmount();
    }
  }
});

test("sem valor relido não há o que confirmar: nada é enviado antes de a pessoa ver o valor", async () => {
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  statementResponse = { status: 503, body: {} };
  response = { status: 201, body: actBody("OTHER_DESTINATION") };
  const m = await mount({ canJudicial: false, canReadDebt: true, debtBalance: null });
  try {
    await chooseDocument(m.container, "doc-1");
    await type(field(m.container, "authorityReference"), "Ofício 123/2026");
    await type(field(m.container, "reason"), "Requisição");
    await submit(m.container);
    assert.equal(calls.filter((call) => call.method === "POST" && /exit/.test(call.url)).length, 0, "sem leitura, sem saída");
    statementResponse = { status: 200, body: { data: { processId: PROCESS.id, currency: "BRL", lines: [], total: "410.00", paidTotal: "0.00", balance: "410.00" } } };
    await submit(m.container);
    assert.match(text(m.container), /410,00/);
    assert.equal(calls.filter((call) => call.method === "POST" && /exit/.test(call.url)).length, 0, "mostrar o valor ainda não é confirmar");
    await submit(m.container);
    assert.equal(calls.find((call) => call.method === "POST" && /exit/.test(call.url))!.body!.confirmed_debt_amount, "410.00");
  } finally {
    await m.unmount();
  }
});

test("ficha sem o campo de documentos é falta de acesso, nunca lista vazia; a tela não lista o acervo de anexos", async () => {
  fichaWithoutDocuments = true;
  try {
    for (const kind of ["other", "judicial"] as const) {
      const m = await mount({ canOther: true, canJudicial: true, canAttach: false, debtBalance: STATEMENT_BALANCE, initialKind: kind });
      try {
        assert.match(text(m.container), /não tem acesso aos documentos/i, kind);
        assert.doesNotMatch(text(m.container), /nenhum documento guardado|nenhum mandado guardado/i, kind);
        assert.deepEqual(calls.filter((call) => call.method === "GET" && call.url.startsWith("/attachments")), []);
      } finally {
        await m.unmount();
      }
    }
  } finally {
    fichaWithoutDocuments = false;
  }
});

test("o arquivo recém-anexado aparece com o nome e fica escolhido na hora", async () => {
  for (const kind of ["other", "judicial"] as const) {
    custodyDocuments = [];
    const m = await mount({ canOther: kind === "other", canJudicial: kind === "judicial", canAttach: true, debtBalance: STATEMENT_BALANCE, initialKind: kind });
    try {
      custodyDocuments = [{ id: "doc-novo", documentType: kind === "judicial" ? "mandado" : "oficio", fileName: "guardado-agora.pdf", uploadedAt: "2026-12-20T09:00:00.000Z", uploadedByName: "Gestor de teste" } as never];
      const input = elements(m.container, (el) => el.localName === "input" && propsOf(el).type === "file")[0]!;
      await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { files: [new File(["x"], "guardado-agora.pdf", { type: "application/pdf" })] } }));
      await settle();
      const radio = elements(m.container, (el) => el.localName === "input" && propsOf(el)["data-documento-id"] === "doc-novo")[0];
      assert.ok(radio, `${kind}: o anexo entrou na lista`);
      assert.equal(propsOf(radio).checked, true, `${kind}: fica escolhido`);
      assert.match(text(m.container), /guardado-agora\.pdf/);
      assert.match(text(m.container), /Gestor de teste/);
    } finally {
      await m.unmount();
      custodyDocuments = [];
    }
  }
});

test("confirmed_debt_amount_invalid aparece no modal sem frase genérica", async () => {
  response = { status: 400, body: { error: { code: "IMPOUND_INVALID", reason: "confirmed_debt_amount_invalid", message: "não mostrar" } } };
  custodyDocuments = [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null, status: "stored" }];
  const m = await mount({ canJudicial: false, canAttach: true, debtBalance: "350.00" });
  try {
    await chooseDocument(m.container, "doc-1");
    await type(field(m.container, "authorityReference"), "Ofício 123/2026");
    await type(field(m.container, "reason"), "Veículo reivindicado pelo órgão");
    await submit(m.container);
    assert.equal(posts().length, 1);
    assert.equal(m.done.length, 0);
    assert.match(text(m.container), /O valor do débito conferido não é válido\. Recarregue a tela e confirme de novo\./);
    assert.doesNotMatch(text(m.container), /Confira os dados da saída: algum campo não foi aceito|confirmed_debt_amount_invalid|não mostrar/);
  } finally {
    await m.unmount();
  }
});
