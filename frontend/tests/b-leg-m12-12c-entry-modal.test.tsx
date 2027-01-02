import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

// B-LEG-M12-12C — a entrada manual com data declarada e itens de cobrança (T-F1..T-F10 do plano): o campo
// "Entrada (data e hora)" no passo 2, o payload com a data e os itens confirmados, o erro do servidor que volta ao
// passo do campo sem gravar nada, a seção "Itens de cobrança da entrada" no passo 3 com a diária só como prévia, os
// estados da prévia (carregando, erro que não trava o salvar, vazio com o aviso do servidor) e o rascunho.
// Dados sintéticos.

import { EntryChargeItemsSection, NovoProcessoFooter, NovoProcessoModal } from "../src/modules/patios/processes/components/NovoProcessoModal";
import { ProcessIdentityCard } from "../src/modules/patios/processes/components/ProcessIdentityCard";
import {
  adaptEntryChargePreviewResponse,
  adaptProcessDetailResponse,
  chargeItemFromPreview,
  describeProcessCreateFailure,
  entryDateInputValue,
  entryDateIsAnotherDay,
  entryDateToIso,
  processCreateFieldStep,
  selectEntryChargeItems,
  validateProcessCreate,
} from "../src/modules/patios/processes/processes.adapter";
import { EMPTY_PROCESS_DRAFT, processDraftKey, readProcessDraft, writeProcessDraft } from "../src/modules/patios/processes/processes.draft";
import { buildProcessCreateBody } from "../src/modules/patios/processes/processes.service";
import type { EntryChargePreviewState } from "../src/modules/patios/processes/processes.types";

const PROFILE = "11111111-1111-4111-8111-111111111111";
const YARD = "22222222-2222-4222-8222-222222222222";
const TARIFF_REMOVAL = "55555555-5555-4555-8555-555555555555";
const CATALOG_REMOVAL = "66666666-6666-4666-8666-666666666666";
const TARIFF_EXTRA = "77777777-7777-4777-8777-777777777777";
const CATALOG_EXTRA = "88888888-8888-4888-8888-888888888888";
const TARIFF_DAILY = "99999999-9999-4999-8999-999999999999";

const minimum = {
  profileId: PROFILE,
  originAuthority: "Autoridade Municipal",
  yardId: YARD,
  vehiclePlate: "ABC1D23",
  ownerName: "Proprietário Sintético",
  vehicleBrand: "Fabricante",
  vehicleModel: "Modelo",
  vehicleTypeId: "55555555-5555-4555-8555-555555555555",
  vehicleColor: "Cor",
  removalDocumentNumber: "REM-001",
} as const;

// A resposta da prévia como o servidor a manda (camelCase, dentro de `data`).
const PREVIEW_RESPONSE = {
  data: {
    currency: "BRL",
    items: [
      {
        source: "PROFILE_REMOVAL",
        kind: "REMOVAL",
        tariffId: TARIFF_REMOVAL,
        serviceCatalogId: CATALOG_REMOVAL,
        serviceCatalogName: "Remoção leve",
        kindLabel: "Remoção",
        billingModeLabel: "Por valor",
        quantity: "1",
        unitAmount: "210.00",
        totalAmount: "210.00",
      },
      {
        source: "PROFILE_REMOVAL",
        kind: "REMOVAL",
        tariffId: TARIFF_EXTRA,
        serviceCatalogId: CATALOG_EXTRA,
        serviceCatalogName: "Quilômetro adicional",
        kindLabel: "Remoção",
        billingModeLabel: "Por unidade",
        quantity: "2",
        unitAmount: "35.50",
        totalAmount: "71.00",
      },
    ],
    daily: { tariffId: TARIFF_DAILY, serviceCatalogName: "Diária de pátio", billingModeLabel: "Por dia", quantity: "1", unitAmount: "40.00", currency: "BRL" },
    warnings: [],
  },
};

class MemoryStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.has(key) ? (this.items.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

function section(state: EntryChargePreviewState, selected: readonly string[] = []): string {
  return renderToString(<EntryChargeItemsSection state={state} selected={selected} onToggle={() => undefined} onRetry={() => undefined} />);
}

function readyState(): EntryChargePreviewState {
  return { status: "ready", preview: adaptEntryChargePreviewResponse(PREVIEW_RESPONSE) };
}

function inputValue(html: string, type: string): string | null {
  const tag = html.match(new RegExp(`<input[^>]*type="${type}"[^>]*>`))?.[0];
  return tag?.match(/value="([^"]*)"/)?.[1] ?? null;
}

function withStorage<T>(storage: MemoryStorage, run: () => T): T {
  const g = globalThis as unknown as { window?: Record<string, unknown> };
  const previous = g.window;
  g.window = { ...(previous ?? {}), localStorage: storage };
  try {
    return run();
  } finally {
    g.window = previous;
  }
}

test("T-F1: o passo 2 tem \"Entrada (data e hora)\" com a ajuda, e o valor inicial é agora", () => {
  const before = Date.now();
  const html = withStorage(new MemoryStorage(), () => renderToString(<NovoProcessoModal context={{ tenantId: "org-f1" }} onClose={() => undefined} onCreated={() => undefined} />));
  assert.match(html, /Entrada \(data e hora\)/);
  assert.match(html, /Padrão: agora\. Não aceita data futura\./);
  const value = inputValue(html, "datetime-local");
  assert.ok(value, "o campo de data e hora existe");
  const shown = new Date(value).getTime();
  assert.ok(Math.abs(shown - before) <= 2 * 60_000, `valor inicial ${value} é agora (±2 min)`);
});

test("T-F2: o corpo da criação leva entered_at com o valor do campo e o motivo só quando informado", () => {
  const iso = entryDateToIso("2026-12-01T08:30");
  assert.ok(iso, "a data do campo vira ISO");
  const body = buildProcessCreateBody({ ...minimum, enteredAt: iso, entryDateReason: "Lançado no dia seguinte" });
  assert.equal(body.entered_at, iso);
  assert.equal(body.entry_date_reason, "Lançado no dia seguinte");
  assert.equal(new Date(body.entered_at as string).getTime(), new Date(2026, 11, 1, 8, 30).getTime());
  const plain = buildProcessCreateBody({ ...minimum });
  assert.equal("entered_at" in plain, false);
  assert.equal("entry_date_reason" in plain, false);
  assert.equal("charge_items" in plain, false);
});

test("T-F3: 422 entry_date_in_future com campo enteredAt volta ao passo 2, marca o campo e diz que nada foi gravado", () => {
  const failure = describeProcessCreateFailure({ status: 422, reason: "entry_date_in_future", field: "enteredAt" });
  assert.equal(failure.field, "enteredAt");
  assert.equal(failure.step, 1);
  assert.equal(processCreateFieldStep("enteredAt"), 1);
  assert.equal(processCreateFieldStep("entryDateReason"), 1);
  assert.equal(processCreateFieldStep("chargeItems"), 2);
  assert.match(failure.message, /futuro/);
  assert.match(failure.message, /Volte ao passo 2/);
  assert.match(failure.message, /Nada foi gravado\./);
  assert.equal(failure.refreshPreview, false);
  // Preço mudado entre a prévia e o salvar: volta ao passo 3 e pede uma prévia nova.
  const stale = describeProcessCreateFailure({ status: 422, reason: "entry_charge_preview_stale", field: "chargeItems" });
  assert.deepEqual([stale.field, stale.step, stale.refreshPreview], ["chargeItems", 2, true]);
  assert.match(stale.message, /Nada foi gravado\./);
});

test("T-F4: 403 late_entry_grant_required tem mensagem própria sobre a autorização diária", () => {
  const failure = describeProcessCreateFailure({ status: 403, reason: "late_entry_grant_required" });
  assert.match(failure.message, /autorização diária de lançamento fora do prazo/);
  assert.match(failure.message, /Nada foi gravado\./);
  const generic = describeProcessCreateFailure({ status: 403 });
  assert.doesNotMatch(generic.message, /autorização diária/);
});

test("T-F5: o passo 3 mostra os itens com Item · Cobrança · Qtd. · Valor e a diária só como prévia", () => {
  const html = section(readyState(), [TARIFF_REMOVAL, TARIFF_EXTRA]);
  assert.match(html, /Itens de cobrança da entrada/);
  const headers = [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((match) => match[1]);
  assert.deepEqual(headers, ["Item", "Cobrança", "Qtd.", "Valor"]);
  assert.match(html, /Remoção leve — sugerido pelo perfil/);
  assert.match(html, /Quilômetro adicional — sugerido pelo perfil/);
  assert.match(html, /R\$\s*210,00/);
  assert.match(html, /R\$\s*71,00/);
  const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((match) => match[1] ?? "");
  const daily = rows.find((row) => row.includes("sugerido pelo tipo de veículo"));
  assert.ok(daily, "a linha da diária existe");
  assert.match(daily, /prévia/);
  assert.match(daily, /R\$\s*40,00/);
  assert.doesNotMatch(daily, /<input|<select|<textarea/, "a diária não é editável");
  const removal = rows.find((row) => row.includes("Remoção leve"));
  assert.match(removal ?? "", /type="checkbox"[^>]*checked=""|checked=""[^>]*type="checkbox"/, "a remoção sugerida vem marcada");
});

test("T-F6: prévia em erro mostra o aviso e \"Tentar de novo\", e \"Salvar processo\" continua habilitado", () => {
  const html = section({ status: "error" });
  assert.match(html, /Não foi possível calcular a prévia/);
  assert.match(html, /Tentar de novo/);
  const footer = renderToString(<NovoProcessoFooter step={2} saving={false} previewStatus="error" onCancel={() => undefined} onBack={() => undefined} />);
  const save = footer.match(/<button[^>]*type="submit"[^>]*>.*?<\/button>/)?.[0] ?? "";
  assert.match(save, /Salvar processo/);
  assert.doesNotMatch(save, /disabled/, "a prévia é ajuda, não trava");
  assert.match(footer, /pode ser salvo e os itens lançados depois/);
  const saving = renderToString(<NovoProcessoFooter step={2} saving previewStatus="ready" onCancel={() => undefined} onBack={() => undefined} />);
  assert.match(saving.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "", /disabled/);
  // Carregando: esqueleto; sem permissão: a seção some.
  assert.match(section({ status: "loading" }), /Itens de cobrança da entrada/);
  assert.equal(section({ status: "forbidden" }), "");
});

test("T-F7: prévia sem itens mostra o estado vazio com o aviso do servidor", () => {
  const preview = adaptEntryChargePreviewResponse({
    data: { currency: "BRL", items: [], daily: null, warnings: [{ code: "no_published_tariff", message: "Sem tabela publicada para este pátio na data." }] },
  });
  const html = section({ status: "ready", preview });
  assert.match(html, /Nenhum item sugerido para este perfil e tipo de veículo/);
  assert.match(html, /Sem tabela publicada para este pátio na data\./);
  assert.doesNotMatch(html, /<table/);
});

test("T-F8: os itens confirmados vão em charge_items com a tarifa, o serviço e o valor da prévia", () => {
  const preview = adaptEntryChargePreviewResponse(PREVIEW_RESPONSE);
  const confirmed = selectEntryChargeItems(preview, [], false);
  assert.deepEqual(confirmed.map((item) => item.tariffId), [TARIFF_REMOVAL, TARIFF_EXTRA], "sem mexer, todos os sugeridos");
  const body = buildProcessCreateBody({ ...minimum, chargeItems: confirmed });
  assert.deepEqual(body.charge_items, [
    { source: "PROFILE_REMOVAL", kind: "REMOVAL", tariff_id: TARIFF_REMOVAL, service_catalog_id: CATALOG_REMOVAL, quantity: "1", unit_amount: "210.00", currency: "BRL" },
    { source: "PROFILE_REMOVAL", kind: "REMOVAL", tariff_id: TARIFF_EXTRA, service_catalog_id: CATALOG_EXTRA, quantity: "2", unit_amount: "35.50", currency: "BRL" },
  ]);
  // A diária nunca vai na criação: é do motor.
  assert.equal(JSON.stringify(body).includes(TARIFF_DAILY), false);
  // Depois de mexer: só o que ficou marcado, com o valor da prévia NOVA (nunca o guardado).
  const kept = [{ ...chargeItemFromPreview(preview.items[1]!, "BRL"), unitAmount: "1.00" }];
  assert.deepEqual(selectEntryChargeItems(preview, kept, true).map((item) => [item.tariffId, item.unitAmount]), [[TARIFF_EXTRA, "35.50"]]);
  assert.deepEqual(selectEntryChargeItems(preview, [], true), []);
});

test("T-F9: o rascunho guarda a data de entrada e os itens, e o modal volta com eles", () => {
  const storage = new MemoryStorage();
  const key = processDraftKey("org-f9");
  const preview = adaptEntryChargePreviewResponse(PREVIEW_RESPONSE);
  const chargeItems = selectEntryChargeItems(preview, [], false).slice(0, 1);
  writeProcessDraft(key, { ...EMPTY_PROCESS_DRAFT, step: 1, plate: "ABC1D23", enteredAt: "2026-12-01T08:30", enteredAtTouched: true, entryDateReason: "Motivo X", chargeItems, chargeItemsTouched: true }, storage);
  const read = readProcessDraft(key, storage);
  assert.equal(read?.enteredAt, "2026-12-01T08:30");
  assert.equal(read?.entryDateReason, "Motivo X");
  assert.equal(read?.chargeItemsTouched, true);
  assert.deepEqual(read?.chargeItems, chargeItems);
  const html = withStorage(storage, () => renderToString(<NovoProcessoModal context={{ tenantId: "org-f9" }} onClose={() => undefined} onCreated={() => undefined} />));
  assert.match(html, /Passo 2 de 3 · Origem e remoção/);
  assert.equal(inputValue(html, "datetime-local"), "2026-12-01T08:30");
  assert.match(html, /Motivo do lançamento de outro dia/);
  assert.match(html, /value="Motivo X"/);
  // Item de rascunho estragado é descartado, não vira envio.
  storage.setItem(key, JSON.stringify({ step: 1, enteredAt: "2026-12-01T08:30", chargeItems: [{ kind: "DAILY", tariffId: TARIFF_DAILY }, { kind: "REMOVAL", tariffId: "" }] }));
  assert.deepEqual(readProcessDraft(key, storage)?.chargeItems, []);
});

test("T-F10: nenhum identificador de tarifa ou de serviço aparece como texto na tela", () => {
  const preview = adaptEntryChargePreviewResponse(PREVIEW_RESPONSE);
  const html = section({ status: "ready", preview }, [TARIFF_REMOVAL]);
  for (const id of [TARIFF_REMOVAL, CATALOG_REMOVAL, TARIFF_EXTRA, CATALOG_EXTRA, TARIFF_DAILY]) {
    assert.equal(html.includes(id), false, `${id} não aparece`);
  }
  assert.doesNotMatch(html, /tariff|service_catalog|PROFILE_REMOVAL|REMOVAL\b/);
});

test("B-LEG-M12-12C: a tela recusa data futura e pede motivo para data de outro dia", () => {
  const now = new Date(2026, 11, 5, 10, 0);
  assert.deepEqual(validateProcessCreate({ ...minimum, enteredAt: entryDateInputValue(now) }, now), []);
  assert.deepEqual(
    validateProcessCreate({ ...minimum, enteredAt: "2026-12-05T10:05" }, now).map((item) => [item.field, item.message]),
    [["enteredAt", "A data de entrada não pode ser no futuro."]],
  );
  assert.deepEqual(validateProcessCreate({ ...minimum, enteredAt: "não é data" }, now).map((item) => item.field), ["enteredAt"]);
  assert.deepEqual(
    validateProcessCreate({ ...minimum, enteredAt: "2026-12-03T09:00" }, now).map((item) => item.field),
    ["entryDateReason"],
  );
  assert.deepEqual(validateProcessCreate({ ...minimum, enteredAt: "2026-12-03T09:00", entryDateReason: "Lançado depois" }, now), []);
  assert.equal(entryDateIsAnotherDay("2026-12-05T00:01", now), false);
  assert.equal(entryDateIsAnotherDay("2026-12-04T23:59", now), true);
});

test("B-LEG-M12-12C: antes da recepção o dossiê mostra a data informada, que confirma na recepção", () => {
  const base = { id: "p-1", plate: "ABC1D23", status: "AWAITING_RECEPTION", enteredAt: null, declaredEnteredAt: "2026-12-01T11:30:00.000Z" };
  const process = adaptProcessDetailResponse({ data: base });
  assert.equal(process.declaredEnteredAt, "2026-12-01T11:30:00.000Z");
  const html = renderToString(<ProcessIdentityCard process={process} yardName="Pátio Sintético" currentSpot={null} />);
  assert.match(html, /Entrada informada/);
  assert.match(html, /confirma na recepção/);
  const received = adaptProcessDetailResponse({ data: { ...base, enteredAt: "2026-12-01T11:30:00.000Z" } });
  assert.doesNotMatch(renderToString(<ProcessIdentityCard process={received} yardName="Pátio Sintético" currentSpot={null} />), /Entrada informada/);
});
