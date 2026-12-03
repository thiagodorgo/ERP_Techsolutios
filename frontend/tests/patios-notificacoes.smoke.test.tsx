import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { NotificacoesView, NotificationAnomalyNotice, type NotificacoesViewModel } from "../src/modules/patios/notifications/components/NotificacoesView";
import { NotificationActions } from "../src/modules/patios/notifications/components/NotificationActions";
import {
  adaptReceivedDocumentsResponse,
  adaptToNotifyResponse,
  adaptTrailResponse,
  dueLabel,
  formatBusinessDay,
  issueTimestamp,
  queueAvailabilityMessage,
  queueSituationLabel,
  readTarget,
  returnedLetterPresentation,
  responseLabel,
  toNotifyQuery,
  todayBusinessDay,
  trailQuery,
} from "../src/modules/patios/notifications/notifications.adapter";
import { debounce } from "../src/modules/patios/notifications/debounce";
import type { ToNotifyResult, TrailResult } from "../src/modules/patios/notifications/notifications.types";

// B-LEG-M01-08 — tela "Notificações ao proprietário" e leitura dos DTOs. Dados sintéticos.

const QUEUE: ToNotifyResult = adaptToNotifyResponse({
  items: [
    {
      processId: "p-1",
      plate: "TST1A23",
      brand: "MARCA X",
      model: "MODELO Y",
      color: "CINZA",
      enteredAt: "2026-11-18T13:00:00.000Z",
      processStatus: "ACTIVE_CUSTODY",
      kind: "OWNER_INITIAL",
      kindLabel: "Notificação inicial ao proprietário",
      dueAt: "2026-11-28T13:00:00.000Z",
      overdue: true,
      daysToDue: -2,
      notificationId: "n-1",
      notificationStatus: "DUE",
      notificationStatusLabel: "Devida",
    },
    { processId: "", kind: "OWNER_INITIAL", dueAt: "2026-11-28T13:00:00.000Z" },
  ],
  total: 1,
  page: 1,
  pageSize: 25,
  counts: { overdue: 1, dueSoon: 0, due8To14: 0, due15To21: 1, dueAfter21: 0, all: 2 },
  lastAutomaticRefreshAt: "2026-11-30T13:00:00.000Z",
  nextAutomaticRefreshAt: "2026-11-30T14:00:00.000Z",
  preferredChannel: "EDICT",
});

const TRAIL: TrailResult = adaptTrailResponse({
  items: [
    {
      id: "n-9",
      processId: "p-9",
      kind: "COMPLEMENTARY_EDICT",
      kindLabel: "Edital complementar",
      status: "ISSUED",
      statusLabel: "Emitida",
      dueAt: "2026-10-01T13:00:00.000Z",
      issuedAt: "2026-10-02T15:00:00.000Z",
      channel: "EDICT",
      channelLabel: "Edital",
      recipientRef: null,
      reason: null,
      vehicle: { processId: "p-9", plate: "TST9Z99", brand: null, model: null, color: null, enteredAt: null, processStatus: "ACTIVE_CUSTODY" },
      tenantId: "nunca-deveria-aparecer",
    },
  ],
  total: 1,
  page: 1,
  pageSize: 25,
  counts: { DUE: 0, ISSUED: 1, WAIVED: 0, FAILED: 0 },
});

function model(overrides: Partial<NotificacoesViewModel> = {}): NotificacoesViewModel {
  return {
    status: "ready",
    stale: false,
    lastUpdatedAt: null,
    queue: QUEUE,
    trail: TRAIL,
    target: null,
    plate: "",
    page: 1,
    pageSize: 25,
    openKey: null,
    onTarget: () => undefined,
    onPlate: () => undefined,
    onPage: () => undefined,
    onPageSize: () => undefined,
    onToggle: () => undefined,
    onRetry: () => undefined,
    renderQueueDetail: () => <div>detalhe da fila</div>,
    renderTrailDetail: () => <div>detalhe da trilha</div>,
    onOpenNextStep: () => undefined,
    ...overrides,
  };
}

function render(viewModel: NotificacoesViewModel): string {
  return renderToString(
    <MemoryRouter initialEntries={["/patios/notificacoes"]}>
      <NotificacoesView {...viewModel} />
    </MemoryRouter>,
  );
}

test("adaptador: descarta linha sem processo (D-007) e lê a trilha sem levar campo fora da lista", () => {
  assert.equal(QUEUE.items.length, 1, "a linha sem processo não é completada");
  assert.equal(QUEUE.items[0]!.notificationStatusLabel, "Devida");
  assert.equal(TRAIL.items.length, 1);
  assert.equal("tenantId" in (TRAIL.items[0] as object), false);
  assert.deepEqual(TRAIL.counts, { DUE: 0, ISSUED: 1, WAIVED: 0, FAILED: 0 });
});

test("blocos e consultas: cada bloco vira a consulta certa ao servidor", () => {
  assert.equal(readTarget("vencidas"), "vencidas");
  assert.equal(readTarget("inventado"), null);
  assert.equal(toNotifyQuery("vencidas", "", 1, 25), "page=1&pageSize=25&window=overdue");
  assert.equal(toNotifyQuery("vencem-7-dias", " abc ", 2, 25), "page=2&pageSize=25&window=due_soon&plate=abc");
  assert.equal(trailQuery("emitidas", "", 1, 25), "page=1&pageSize=25&status=ISSUED");
  assert.equal(trailQuery("registradas", "", 1, 25), "page=1&pageSize=25");
});

test("textos: prazo, dia de negócio e prazo de resposta do ofício", () => {
  assert.equal(dueLabel({ overdue: true, daysToDue: -2 }), "Vencida há 2 dias");
  assert.equal(dueLabel({ overdue: false, daysToDue: 1 }), "Vence em 1 dia");
  assert.equal(dueLabel({ overdue: true, daysToDue: 0 }), "Venceu hoje");
  assert.equal(queueSituationLabel({ notificationStatusLabel: null, overdue: true }), "Prazo vencido · entra para registro em até 1 hora");
  assert.equal(queueAvailabilityMessage({ notificationId: null, overdue: true }), "O prazo venceu. A notificação entra para registro na próxima atualização automática da fila, em até 1 hora.");
  assert.equal(/varredura/i.test(queueSituationLabel({ notificationStatusLabel: null, overdue: true })), false);
  assert.equal(formatBusinessDay("2026-11-02"), "02/11/2026");
  assert.equal(responseLabel({ responseState: "OVERDUE", responseDueOn: "2026-11-10" }), "Prazo de resposta vencido (10/11/2026)");
  assert.equal(todayBusinessDay(new Date("2026-12-01T02:30:00.000Z")), "2026-11-30", "23h30 em São Paulo ainda é o dia 30");
});

test("item futuro sem notificação materializada não oferece ação de emissão", () => {
  const html = renderToString(
    <NotificationActions
      context={{}}
      processId="processo-futuro"
      kind="OWNER_INITIAL"
      preferredChannel="POSTAL"
      onDone={() => undefined}
    />,
  );
  assert.doesNotMatch(html, /Registrar emissão/);
});

test("ofícios: leitura defensiva do retorno do servidor", () => {
  const items = adaptReceivedDocumentsResponse({
    items: [
      { id: "d-1", processId: "p-1", receivedOn: "2026-11-02", description: "Ofício sintético", responseState: "OVERDUE", responseDueOn: "2026-11-10", voided: false },
      { id: "d-2", processId: "p-1", receivedOn: "2026-11-03" },
    ],
  });
  assert.deepEqual(items.map((item) => item.id), ["d-1"], "sem descrição não vira ofício");
  assert.equal(items[0]!.responseState, "OVERDUE");
});

test("tela: título, os 6 blocos clicáveis, a fila numa linha por item e nenhum termo técnico", () => {
  const html = render(model());
  assert.match(html, /Notificações ao proprietário/);
  for (const label of ["Prazo vencido", "Vencem em 7 dias", "A notificar", "Emitidas", "Dispensadas", "Falharam"]) {
    assert.ok(html.includes(label), `bloco ${label}`);
  }
  assert.equal((html.match(/pat-kpi pat-kpi--clickable/g) ?? []).length, 6, "os 6 blocos são botões que filtram");
  assert.match(html, /TST1A23/);
  assert.match(html, /Vencida há 2 dias/);
  assert.match(html, /Prazos nas próximas semanas/);
  assert.match(html, /8 a 14 dias/);
  assert.match(html, /Fila atualizada sozinha/);
  assert.match(html, /Próximo passo:/);
  assert.match(html, /Seus filtros e a aba ficam guardados/);
  assert.match(html, /title="28\/11\/2026 · Vencida há 2 dias"/);
  assert.equal(/tenant|OWNER_INITIAL|ISSUED|impound/i.test(html.replace(/data-[a-z-]+="[^"]*"/g, "")), false, "sem termo técnico na tela");
});

test("tela: bloco pressionado mostra o filtro removível e a trilha; estados §7", () => {
  const filtered = render(model({ target: "emitidas" }));
  assert.match(filtered, /Filtro: Emitidas/);
  assert.match(filtered, /TST9Z99/);
  assert.match(filtered, /aria-pressed="true"/);

  assert.match(render(model({ status: "forbidden" })), /Acesso não permitido/);
  assert.match(render(model({ status: "error" })), /Não foi possível carregar as notificações/);
  assert.match(render(model({ status: "loading" })), /aria-busy="true"/);
  assert.match(render(model({ stale: true })), /Dados desatualizados/);
  const empty = render(model({ queue: { ...QUEUE, items: [], total: 0 } }));
  assert.match(empty, /Nenhum prazo de notificação em aberto/);
});

test("tela: a linha aberta mostra o detalhe logo abaixo (um por vez)", () => {
  const html = render(model({ openKey: "p-1:OWNER_INITIAL" }));
  assert.match(html, /detalhe da fila/);
  assert.match(html, /aria-expanded="true"/);
});

test("T12-1 · carta devolvida identifica veículo e orienta edital no destaque", () => {
  const returnedQueue = adaptToNotifyResponse({
    items: [
      {
        processId: "p-returned",
        plate: "TST7A15",
        brand: "MARCA X",
        model: "MODELO Y",
        color: "CINZA",
        enteredAt: "2026-11-10T13:00:00.000Z",
        processStatus: "ACTIVE_CUSTODY",
        kind: "OWNER_INITIAL",
        dueAt: "2026-11-25T13:00:00.000Z",
        overdue: true,
        daysToDue: -5,
        notificationId: "n-returned",
        notificationStatus: "FAILED",
        notificationReason: "Carta devolvida: endereço não encontrado.",
        notificationChannel: "POSTAL",
      },
    ],
    total: 1,
    page: 1,
    pageSize: 25,
    counts: { overdue: 1, dueSoon: 0, due8To14: 0, due15To21: 0, dueAfter21: 0, all: 1 },
  });
  const html = render(model({ queue: returnedQueue }));
  const outliers = html.match(/<div class="nt-outliers"[\s\S]*?<\/div>/)?.[0] ?? "";
  assert.match(outliers, /Carta devolvida/);
  assert.match(outliers, /TST7A15/);
  assert.match(outliers, /edital complementar/i);
  assert.match(outliers, /vencida há 5 dias/i);
});

test("T12-2 · fila e trilha mostram fundamento e próximo passo no detalhe compartilhado", () => {
  const queueItem = adaptToNotifyResponse({
    items: [{ processId: "p-1", plate: "TST7A15", processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", dueAt: "2026-11-25T13:00:00.000Z", overdue: true, daysToDue: -5, notificationStatus: "FAILED", notificationReason: "Carta devolvida: endereço não encontrado.", notificationChannel: "POSTAL" }],
  }).items[0]!;
  const trailItem = adaptTrailResponse({
    items: [{ id: "n-1", processId: "p-1", kind: "OWNER_INITIAL", status: "FAILED", dueAt: "2026-11-25T13:00:00.000Z", channel: "POSTAL", reason: "Carta devolvida: endereço não encontrado.", vehicle: { processId: "p-1", plate: "TST7A15", processStatus: "ACTIVE_CUSTODY" } }],
  }).items[0]!;
  for (const item of [queueItem, trailItem]) {
    const html = renderToString(<NotificationAnomalyNotice item={item} />);
    assert.match(html, /Carta devolvida · (?:<!-- -->)?TST7A15/);
    assert.match(html, /endereço não encontrado/);
    assert.match(html, /Próximo passo sugerido: preparar edital complementar/);
  }
});

test("T12-3 · falha genérica, canal eletrônico, razão ausente e negação não viram carta devolvida", () => {
  const cases = [
    { notificationStatus: "FAILED", notificationChannel: "SNE", notificationReason: "Carta devolvida: endereço não encontrado." },
    { notificationStatus: "FAILED", notificationChannel: "POSTAL", notificationReason: "Serviço temporariamente indisponível." },
    { notificationStatus: "FAILED", notificationChannel: "POSTAL", notificationReason: null },
    { notificationStatus: "FAILED", notificationChannel: "POSTAL", notificationReason: "Carta não devolvida; entrega confirmada." },
  ];
  for (const [index, current] of cases.entries()) {
    const item = adaptToNotifyResponse({ items: [{ processId: `p-${index}`, plate: "TST0A00", processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", dueAt: "2026-11-25T13:00:00.000Z", overdue: true, daysToDue: -5, ...current }] }).items[0]!;
    assert.equal(returnedLetterPresentation(item), null, `controle negativo ${index + 1}`);
  }
});

test("T12-4 · somente atraso estritamente maior que três dias entra no destaque", () => {
  const queue = adaptToNotifyResponse({
    items: [
      { processId: "p-3", plate: "TST3A03", processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", dueAt: "2026-11-27T13:00:00.000Z", overdue: true, daysToDue: -3, notificationStatus: "DUE" },
      { processId: "p-4", plate: "TST4A04", processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", dueAt: "2026-11-26T13:00:00.000Z", overdue: true, daysToDue: -4, notificationStatus: "DUE" },
    ],
    total: 2,
    counts: { overdue: 2, all: 2 },
  });
  const html = render(model({ queue }));
  const outliers = html.match(/<div class="nt-outliers"[\s\S]*?<\/div>/)?.[0] ?? "";
  assert.doesNotMatch(outliers, /TST3A03/);
  assert.match(outliers, /TST4A04/);
  assert.match(outliers, /vencida há 4 dias/i);
});

test("emissão: issuedAt usa a hora real do ato (nunca um instante futuro)", () => {
  const now = new Date("2026-12-01T14:37:00.000Z");
  assert.equal(issueTimestamp("2026-12-01", now), "2026-12-01T14:37:00.000Z");
  assert.equal(issueTimestamp("2026-11-30", now), "2026-11-30T23:59:59-03:00");
  assert.equal(issueTimestamp("", now), undefined);
});

test("debounce: dispara uma única vez depois que a digitação para", async () => {
  let calls = 0;
  const run = debounce(() => { calls += 1; }, 30);
  run(); run(); run();
  assert.equal(calls, 0);
  await delay(70);
  assert.equal(calls, 1);
  run();
  run.cancel();
  await delay(70);
  assert.equal(calls, 1);
});
