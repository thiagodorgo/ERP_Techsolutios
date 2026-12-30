import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { GuiaDebitos } from "../src/modules/patios/charges/components/GuiaDebitos";
import { buildInput, LancamentoChargeModal, MANUAL_CHARGE_OPTIONS } from "../src/modules/patios/charges/components/LancamentoChargeModal";
import type { ChargeStatementView } from "../src/modules/patios/charges/charges.types";

// Refs INTERNAS (formato UUID) — tariffId/adjustmentOfChargeId NUNCA devem aparecer no DOM (§2.8/allowlist).
const TARIFF_UUID = "550e8400-e29b-41d4-a716-446655440000";
const ADJ_TARGET_UUID = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// Statement REAL (shape de charge.dto.ts toChargeStatementDto; B-LEG-M03-03e-a: com pago, saldo e os campos novos): REMOVAL + 2 DAILY (periodSeq) + ADJUSTMENT
// negativo; teto atingido (THIRTY_DAYS_LEGACY, capReached); reconciliação pendente (overAccruedDailies).
const STATEMENT: ChargeStatementView = {
  processId: "p1",
  currency: "BRL",
  lines: [
    { id: "l-removal", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "REMOVAL", kindLabel: "Remoção", periodSeq: null, refDate: "2026-07-19", description: "Remoção do veículo", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: null, settledAt: null },
    { id: "l-daily-3", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "DAILY", kindLabel: "Diária", periodSeq: 3, refDate: "2026-07-20", description: null, quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", currency: "BRL", tariffId: TARIFF_UUID, adjustmentOfChargeId: null, settledAt: null },
    { id: "l-daily-4", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "DAILY", kindLabel: "Diária", periodSeq: 4, refDate: "2026-07-21", description: null, quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", currency: "BRL", tariffId: TARIFF_UUID, adjustmentOfChargeId: null, settledAt: null },
    { id: "l-adj", serviceCatalogName: null, billingMode: null, informedQuantity: null, franchiseApplied: null, capApplied: null, capReached: null, kind: "ADJUSTMENT", kindLabel: "Ajuste (correção retroativa)", periodSeq: null, refDate: null, description: "Estorno de diária indevida", quantity: "1.00", unitAmount: "50.00", totalAmount: "-50.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: ADJ_TARGET_UUID, settledAt: null },
  ],
  subtotals: [
    { kind: "REMOVAL", kindLabel: "Remoção", total: "150.00", paid: "0.00", balance: "150.00" },
    { kind: "DAILY", kindLabel: "Diária", total: "100.00", paid: "0.00", balance: "100.00" },
    { kind: "ADJUSTMENT", kindLabel: "Ajuste (correção retroativa)", total: "-50.00", paid: "0.00", balance: "-50.00" },
  ],
  total: "200.00",
  paidTotal: "0.00",
  balance: "200.00",
  asOfSource: "now",
  projectedLines: null,
  projectedTotal: null,
  projectedBalance: null,
  projectionBlocked: null,
  cap: { model: "ROLLING_24H", cap: "THIRTY_DAYS_LEGACY", capCount: 30, nDue: 32, nCharged: 32, nAccrue: 30, capReached: true, dailyFreeAllowance: null, dailyItemCap: null },
  asOf: "2026-07-27T12:00:00.000Z",
  reconciliationPending: true,
  overAccruedDailies: 2,
};

function renderGuia(overrides: Partial<Parameters<typeof GuiaDebitos>[0]> = {}): string {
  return renderToString(
    <GuiaDebitos statement={STATEMENT} loading={false} error={null} denied={false} canCreate onRetry={() => {}} onLaunch={() => {}} {...overrides} />,
  );
}

test("F4: linha DAILY usa periodSeq como identificador PRIMÁRIO + janela de 24h; refDate é legenda SECUNDÁRIA", () => {
  const html = renderGuia();

  // periodSeq é o identificador primário (ordinal DST-imune) — uma linha por diária.
  assert.match(html, /Diária #3/);
  assert.match(html, /Diária #4/);
  // A janela de 24h é rotulada (ROLLING_24H = §21 §1º).
  assert.match(html, /Janela de 24h/);
  // refDate aparece SÓ como legenda secundária, prefixada por "ref." (nunca o título da linha).
  assert.match(html, /ref\. 20\/07\/2026/);
  // F4 — o periodSeq PRECEDE a legenda de refDate no DOM (a data não é o identificador primário).
  assert.ok(html.indexOf("Diária #3") < html.indexOf("ref. 20/07/2026"), "Diária #N precede ref. da refDate");
  // O ISO cru da refDate NUNCA é renderizado como chave (não-injetivo no DST).
  assert.doesNotMatch(html, /2026-07-20/);
});

test("subtotais por kind + total + painel do teto + selo âmbar 'Teto atingido'; dinheiro em BRL (nunca float cru)", () => {
  const html = renderGuia();

  assert.match(html, /Subtotal · Remoção/);
  assert.match(html, /Subtotal · Diária/);
  // B2 — sob reconciliação pendente (STATEMENT.reconciliationPending=true), o rótulo do total é "apurado"
  // (memória de cálculo), NÃO "devido" (o ledger append-only ainda inclui diárias que o PR-10 estornará).
  assert.match(html, /Total apurado \(memória de cálculo\)/);
  assert.doesNotMatch(html, /Total devido/);

  // Painel do teto (cap.model / capCount / nAccrue) + selo âmbar quando capReached.
  assert.match(html, /Teto de diárias/);
  assert.match(html, /Teto atingido/);
  assert.match(html, /Diária de 24h/); // rótulo PT-BR do modelo ROLLING_24H
  assert.match(html, /30 diárias/); // capCount

  // Dinheiro formatado (Decimal→BRL): R$, decimais com vírgula, negativo do ADJUSTMENT com -R$.
  assert.match(html, /R\$/);
  assert.match(html, /150,00/);
  assert.match(html, /200,00/);
  assert.match(html, /-R\$/);
});

test("banner de reconciliação pendente (read-only, PR-10) quando reconciliationPending/overAccruedDailies", () => {
  const html = renderGuia();
  assert.match(html, /Reconciliação pendente/);
  assert.match(html, /2 diárias acumuladas além do congelamento/);
  // sem pendência → sem banner E o total volta a "Total devido" (B2).
  const clean = renderGuia({ statement: { ...STATEMENT, reconciliationPending: false, overAccruedDailies: 0 } });
  assert.doesNotMatch(clean, /Reconciliação pendente/);
  assert.match(clean, /Total devido/);
  assert.doesNotMatch(clean, /Total apurado/);
});

test("§2.8/allowlist + white-label: nenhum UUID cru (tariffId/adjustmentOfChargeId), sem 'tenant'/'polícia'", () => {
  const html = renderGuia();
  assert.doesNotMatch(html, UUID_RE);
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
});

test("EmptyState honesto (D-007): guia sem lançamentos → 'Nenhum encargo registrado'", () => {
  const emptyHtml = renderGuia({ statement: { ...STATEMENT, lines: [], subtotals: [], total: "0.00", cap: null, reconciliationPending: false, overAccruedDailies: 0 } });
  assert.match(emptyHtml, /Nenhum encargo registrado/);
  // mock/sem statement (null) também cai no empty honesto.
  const nullHtml = renderGuia({ statement: null, canCreate: false });
  assert.match(nullHtml, /Nenhum encargo registrado/);
});

test("estados: skeleton na 1ª carga; erro + 'Tentar novamente'; acesso-negado quando denied", () => {
  const loadingHtml = renderToString(<GuiaDebitos statement={null} loading error={null} denied={false} canCreate={false} onRetry={() => {}} onLaunch={() => {}} />);
  assert.match(loadingHtml, /ui-skeleton/);

  const errorHtml = renderToString(<GuiaDebitos statement={null} loading={false} error="Falha" denied={false} canCreate={false} onRetry={() => {}} onLaunch={() => {}} />);
  assert.match(errorHtml, /Tentar novamente/);

  const deniedHtml = renderToString(<GuiaDebitos statement={null} loading={false} error={null} denied canCreate={false} onRetry={() => {}} onLaunch={() => {}} />);
  assert.match(deniedHtml, /Sem acesso à guia de débitos/);
});

test("T-44 pago e saldo do servidor; o simulador some sem a permissão e aparece com ela", () => {
  // Valores deliberadamente distintos de qualquer conta local: a guia só formata o que o servidor mandou.
  const html = renderGuia({ statement: { ...STATEMENT, paidTotal: "12.34", balance: "187.66" } });
  assert.match(html, /Pago/);
  assert.match(html, /R\$\s*12,34/);
  assert.match(html, /Saldo devido/);
  assert.match(html, /R\$\s*187,66/);
  assert.doesNotMatch(renderGuia({ canProject: false, onAsOfDateChange: () => {} }), /Retirar em|Filtrar/);
  // A data da simulação fica recolhida no botão Filtrar.
  assert.match(renderGuia({ canProject: true, onAsOfDateChange: () => {} }), /aria-expanded="false"[^>]*>Filtrar</);
  const blocked = renderGuia({ statement: { ...STATEMENT, asOfSource: "requested", projectionBlocked: "no_current_tariff" } });
  assert.match(blocked, /Simulação indisponível/);
  assert.match(renderGuia({ stale: true, lastUpdatedAt: "2026-07-27T12:00:00.000Z" }), /Dados desatualizados/);
});

test("gate charging:create — sem a permissão o botão 'Lançar encargo' some; com a permissão aparece", () => {
  assert.match(renderGuia({ canCreate: true }), /Lançar encargo/);
  assert.doesNotMatch(renderGuia({ canCreate: false }), /Lançar encargo/);
});

test("seletor de lançamento NÃO oferece DAILY (engine-only); só ADDITIONAL | ADJUSTMENT", () => {
  assert.equal(MANUAL_CHARGE_OPTIONS.length, 2);
  assert.deepEqual(
    MANUAL_CHARGE_OPTIONS.map((option) => option.value),
    ["ADDITIONAL", "ADJUSTMENT"],
  );
  assert.ok(MANUAL_CHARGE_OPTIONS.every((option) => option.value !== "DAILY"));

  const modalHtml = renderToString(
    <LancamentoChargeModal processId="p1" lines={STATEMENT.lines} currency="BRL" context={{}} onClose={() => {}} onDone={() => {}} onRefresh={() => {}} />,
  );
  assert.match(modalHtml, /Adicional/);
  assert.match(modalHtml, /Ajuste \(correção retroativa\)/);
  // Estado inicial = ADDITIONAL: o seletor de tipo não tem "Diária" e não há seletor de alvo.
  assert.doesNotMatch(modalHtml, /Diária/);
  assert.doesNotMatch(modalHtml, /\btenant\b/i);
  assert.doesNotMatch(modalHtml, /pol[íi]cia/i);
});

test("buildInput: ADDITIONAL calcula qtd×valor (canônico 0.00); ADJUSTMENT exige alvo + delta assinado não-zero", () => {
  const add = buildInput("ADDITIONAL", { description: "Içamento", quantity: "2", unitValue: "150,00", adjustmentTarget: "", adjustmentValue: "", currency: "BRL" });
  assert.deepEqual(add, { kind: "ADDITIONAL", description: "Içamento", quantity: "2.00", unitAmount: "150.00", currency: "BRL" });

  // ADJUSTMENT sem alvo → erro (o backend exige adjustment_of_charge_id).
  assert.equal(typeof buildInput("ADJUSTMENT", { description: "x", quantity: "1", unitValue: "", adjustmentTarget: "", adjustmentValue: "-50,00", currency: "BRL" }), "string");

  // ADJUSTMENT válido: total assinado (delta), magnitude em unit_amount (>= 0), quantidade 1.
  const adj = buildInput("ADJUSTMENT", { description: "Estorno", quantity: "1", unitValue: "", adjustmentTarget: "l-removal", adjustmentValue: "-50,00", currency: "BRL" });
  assert.deepEqual(adj, { kind: "ADJUSTMENT", description: "Estorno", adjustmentOfChargeId: "l-removal", totalAmount: "-50.00", unitAmount: "50.00", quantity: "1", currency: "BRL" });

  // Ajuste zero é recusado (não altera o ledger).
  assert.equal(typeof buildInput("ADJUSTMENT", { description: "x", quantity: "1", unitValue: "", adjustmentTarget: "l-removal", adjustmentValue: "0", currency: "BRL" }), "string");

  // Descrição é normalizada (trim) — a obrigatoriedade é validada no modal (handleSubmit), não em buildInput.
  const trimmed = buildInput("ADDITIONAL", { description: "  Içamento  ", quantity: "1", unitValue: "10", adjustmentTarget: "", adjustmentValue: "", currency: "BRL" });
  assert.equal(typeof trimmed === "object" ? trimmed.description : "", "Içamento");
});

test("T-09 a tela manda e repete a chave e mostra repetição, conflito e incerteza", async (t) => {
  const { installMiniDom, elements, propsOf, text } = await import("./helpers/mini-dom");
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const act = (React as unknown as { act: (work: () => Promise<void>) => Promise<void> }).act;
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const name of ["window", "document"]) Reflect.deleteProperty(globalThis, name);
  });

  const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const refusal = (status: number, reason: string) => json(status, { error: { code: "X", reason, message: "mensagem interna" } });
  const networkDown = async (): Promise<Response> => {
    throw new TypeError("fetch failed");
  };
  const REPLAYED = "Esta cobrança já estava registrada; nada foi lançado de novo.";
  const CONFLICT = "Este envio já foi registrado com outros dados. Confira a guia antes de tentar de novo.";
  const UNCERTAIN = "Não deu para confirmar se a cobrança foi gravada. Tente de novo aqui: ela não será lançada duas vezes.";

  async function open(replies: Array<() => Promise<Response>>, currency = "BRL") {
    const seen = { bodies: [] as Record<string, unknown>[], refreshed: 0, done: 0, closed: 0 };
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      seen.bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return replies.shift()!();
    }) as typeof fetch;
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    await act(async () => {
      root.render(
        <LancamentoChargeModal
          processId="p1" lines={STATEMENT.lines} currency={currency} context={{}}
          onClose={() => { seen.closed += 1; }} onDone={() => { seen.done += 1; }} onRefresh={() => { seen.refreshed += 1; }}
        />,
      );
    });
    const field = (label: string) => elements(elements(dom.doc.body, (el) => el.localName === "label" && text(el).startsWith(label))[0]!, (el) => el.localName === "input")[0]!;
    const type = (label: string, value: string) =>
      act(async () => (propsOf(field(label)).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
    const select = (label: string, value: string) => act(async () => {
      const wrapper = elements(dom.doc.body, (el) => el.localName === "label" && text(el).startsWith(label))[0]!;
      const control = elements(wrapper, (el) => el.localName === "select")[0]!;
      (propsOf(control).onChange as (event: unknown) => void)({ target: { value } });
    });
    const button = (label: string) => elements(dom.doc.body, (el) => el.localName === "button" && text(el) === label)[0];
    const submit = () =>
      act(async () => {
        await (propsOf(elements(dom.doc.body, (el) => el.localName === "form")[0]!).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} });
      });
    const alert = () => elements(dom.doc.body, (el) => el.getAttribute("role") === "alert").map(text).join("");
    await type("Descrição", "Içamento");
    await type("Valor unitário", "100,00");
    return { seen, field, type, select, button, submit, alert, unmount: () => act(async () => root.unmount()) };
  }

  await t.test("rede caída e 5xx: incerteza, guia recarregada, e o reenvio repete a mesma chave", async () => {
    const view = await open([networkDown, json(503, {}), json(200, { data: { id: "c1" }, replayed: true })]);
    await view.submit();
    assert.equal(view.alert(), `Resposta não recebida${UNCERTAIN}`);
    assert.deepEqual([view.seen.refreshed, view.seen.done, view.seen.closed], [1, 0, 0]);
    await view.submit();
    assert.equal(view.alert(), `Resposta não recebida${UNCERTAIN}`);
    await view.submit();
    assert.equal(view.alert(), `Cobrança já registrada${REPLAYED}`);
    const keys = view.seen.bodies.map((body) => body.client_action_id);
    assert.match(String(keys[0]), UUID_V4);
    assert.deepEqual(new Set(keys).size, 1, `a mesma chave nos ${keys.length} envios`);
    assert.deepEqual(view.seen.bodies[2], view.seen.bodies[0], "o mesmo pedido");
    assert.deepEqual([view.seen.refreshed, view.seen.done], [3, 0]);
    assert.equal(view.button("Registrar encargo"), undefined, "depois da repetição não há o que registrar");
    await view.submit();
    assert.equal(view.seen.bodies.length, 3, "e o formulário não envia de novo");
    await act(async () => (propsOf(view.button("Fechar")!).onClick as () => void)());
    assert.equal(view.seen.closed, 1);
    await view.unmount();
  });

  await t.test("depois da incerteza, nenhuma frase diz que não foi lançado sem o servidor decidir", async () => {
    const view = await open([networkDown, refusal(403, "permission_required"), refusal(422, "invalid"), json(201, { data: { id: "c2" } })]);
    await view.submit();
    await view.submit();
    assert.equal(view.alert(), `Resposta não recebida${UNCERTAIN}`);
    await view.type("Valor unitário", "x");
    await view.submit();
    assert.match(view.alert(), /^Confira o preenchimento/);
    await view.type("Valor unitário", "100,00");
    await view.submit();
    assert.match(view.alert(), /^Não foi possível lançarLançamento não permitido/);
    await view.submit();
    assert.deepEqual([view.seen.done, view.alert()], [1, ""], "o 201 segue como hoje: recarrega e fecha pelo onDone");
    await view.unmount();
  });

  await t.test("P-03-9 mostra por que o desconto de transporte foi recusado e permite corrigir o valor", async () => {
    const view = await open([refusal(422, "transport_discount_exceeds_net"), json(201, { data: { id: "ajuste" } })]);
    try {
      await view.select("Tipo de encargo", "ADJUSTMENT");
      await view.select("Encargo a corrigir", "l-removal");
      await view.type("Valor do ajuste", "-150,01");
      await view.submit();
      assert.equal(view.alert(), "Não foi possível lançarO desconto excede o valor líquido do transporte. Reduza o desconto.");
      assert.equal(view.field("Valor do ajuste").getAttribute("aria-invalid"), "true");
      const alertId = view.field("Valor do ajuste").getAttribute("aria-describedby");
      assert.ok(alertId);
      assert.equal(elements(dom.doc.body, (el) => el.getAttribute("id") === alertId)[0]?.getAttribute("role"), "alert");
      assert.equal(propsOf(view.button("Registrar encargo")!).disabled, true);
      await view.submit();
      assert.equal(view.seen.bodies.length, 1);
      assert.deepEqual([view.seen.refreshed, view.seen.done, view.seen.closed], [0, 0, 0]);
      await view.type("Valor do ajuste", "-150,00");
      assert.equal(view.alert(), "");
      assert.equal(view.field("Valor do ajuste").getAttribute("aria-invalid"), null);
      await view.submit();
      assert.deepEqual(view.seen.bodies.map((body) => body.total_amount), ["-150.01", "-150.00"]);
      assert.deepEqual([view.seen.done, view.alert()], [1, ""]);
    } finally {
      await view.unmount();
    }
  });

  await t.test("P-03-9 informa quando a moeda do desconto difere da moeda do transporte", async () => {
    const view = await open([refusal(422, "transport_discount_currency_mismatch")], "USD");
    try {
      await view.select("Tipo de encargo", "ADJUSTMENT");
      await view.select("Encargo a corrigir", "l-removal");
      await view.type("Valor do ajuste", "-10,00");
      await view.submit();
      assert.equal(view.alert(), "Não foi possível lançarO desconto precisa usar a mesma moeda da cobrança do transporte.");
      assert.equal(view.seen.bodies[0]?.currency, "USD");
      assert.deepEqual([view.seen.refreshed, view.seen.done, view.seen.closed], [0, 0, 0]);
    } finally {
      await view.unmount();
    }
  });

  await t.test("falha inesperada do banco chega como 400 invalid_request: também é incerteza; o 400 de valor é recusa", async () => {
    for (const [reason, title] of [["invalid_request", "Resposta não recebida"], ["invalid_amount", "Não foi possível lançar"]] as const) {
      const view = await open([refusal(400, reason)]);
      await view.submit();
      assert.ok(view.alert().startsWith(title), `${reason}: ${view.alert()}`);
      await view.unmount();
    }
  });

  await t.test("conflito pela razão, não pelo status: a chave usada avisa e recarrega; o 409 de reboque fica como hoje", async () => {
    const conflict = await open([refusal(409, "client_action_conflict")]);
    await conflict.submit();
    assert.equal(conflict.alert(), `Confira a guia${CONFLICT}`);
    assert.deepEqual([conflict.seen.refreshed, conflict.seen.closed], [1, 0]);
    await conflict.unmount();

    const removal = await open([refusal(409, "removal_already_charged")]);
    await removal.submit();
    assert.equal(removal.alert(), "Não foi possível lançarConflito ao registrar o encargo. Recarregue a guia e tente novamente.");
    assert.equal(removal.seen.refreshed, 0);
    await removal.unmount();
  });

  await t.test("cada abertura do pop-up tem a sua chave; sem gerador seguro, nada é enviado", async () => {
    const keys: unknown[] = [];
    for (let i = 0; i < 2; i += 1) {
      const view = await open([json(201, { data: { id: "c" } })]);
      await view.submit();
      keys.push(view.seen.bodies[0]!.client_action_id);
      await view.unmount();
    }
    assert.notEqual(keys[0], keys[1]);
    const crypto = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: {} });
    try {
      const view = await open([]);
      await view.submit();
      assert.match(view.alert(), /não conseguiu criar uma chave segura/);
      assert.equal(view.seen.bodies.length, 0);
      await view.unmount();
    } finally {
      Object.defineProperty(globalThis, "crypto", crypto);
    }
  });

  await t.test("as duas telas do dossiê recarregam a guia sem fechar o pop-up", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["pages/ProcessoDossiePage.tsx", "components/VehicleDossieModal.tsx"]) {
      const source = readFileSync(new URL(`../src/modules/patios/processes/${file}`, import.meta.url), "utf8");
      assert.match(source, /onRefresh=\{\(\) => reloadStatement\(\)\}/, file);
    }
  });
});
