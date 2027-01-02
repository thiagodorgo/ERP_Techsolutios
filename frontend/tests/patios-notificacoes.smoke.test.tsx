import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { NotificacoesView, NotificationAnomalyNotice, type NotificacoesViewModel } from "../src/modules/patios/notifications/components/NotificacoesView";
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
  assert.equal(dueLabel({ overdue: false, daysToDue: 0 }), "Vence hoje");
  assert.equal(queueSituationLabel({ notificationStatusLabel: null, overdue: true }), "Prazo vencido · entra para registro em até 1 hora");
  assert.equal(queueAvailabilityMessage({ notificationId: null, overdue: true }), "O prazo venceu. A notificação entra para registro na próxima atualização automática da fila, em até 1 hora.");
  assert.equal(/varredura/i.test(queueSituationLabel({ notificationStatusLabel: null, overdue: true })), false);
  assert.equal(formatBusinessDay("2026-11-02"), "02/11/2026");
  assert.equal(responseLabel({ responseState: "OVERDUE", responseDueOn: "2026-11-10" }), "Prazo de resposta vencido (10/11/2026)");
  assert.equal(todayBusinessDay(new Date("2026-12-01T02:30:00.000Z")), "2026-11-30", "23h30 em São Paulo ainda é o dia 30");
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

test("tela (opção C): os 4 blocos do que fazer, a fila agrupada, os dois gráficos que filtram e nenhum termo técnico", () => {
  const html = render(model());
  assert.match(html, /Notificações ao proprietário/);
  for (const label of ["Notificar agora: 1", "Registrar retorno: 0", "Reenviar ou publicar edital: 0", "Vencem em 7 dias: 0"]) {
    assert.ok(html.includes(`aria-label="${label} — filtrar a lista"`), `bloco ${label}`);
  }
  assert.equal((html.match(/class="nt-bloco"/g) ?? []).length, 4, "os 4 blocos são botões que filtram");
  for (const header of ["PLACA", "VEÍCULO", "NOTIFICAÇÃO", "PRAZO OU ENVIO", "ÚLTIMO RETORNO"]) assert.ok(html.includes(header), `coluna ${header}`);
  assert.match(html, /Notificar agora · prazo vencido/, "o grupo diz o próximo passo");
  assert.match(html, /TST1A23/);
  assert.match(html, /há 2 dias/);
  assert.match(html, /ainda não enviada/);
  assert.match(html, /aria-label="Atenção: Vencida há 2 dias"/, "o prazo vencido leva o alerta com o motivo");
  assert.match(html, /title="28\/11\/2026 · Vencida há 2 dias"/);
  assert.match(html, /Situação das notificações/);
  for (const label of ["Emitidas: 1", "Devidas: 0", "Dispensadas: 0", "Falharam: 0", "Vencidos: 1", "Até 7 dias: 0", "8 a 14 dias: 0", "15 a 21 dias: 1", "Mais de 21 dias: 0"]) {
    assert.ok(html.includes(`aria-label="${label} — filtrar a lista"`), `gráfico ${label}`);
  }
  assert.match(html, /Fila atualizada sozinha às (?:<!-- -->)?10:00/);
  assert.doesNotMatch(html, /90 dias|por semana/, "o que o servidor não conta não aparece");
  assert.equal(/tenant|OWNER_INITIAL|ISSUED|impound/i.test(html.replace(/data-[a-z-]+="[^"]*"/g, "")), false, "sem termo técnico na tela");
});

test("tela: bloco pressionado mostra o filtro removível e a trilha; estados §7", () => {
  const filtered = render(model({ target: "emitidas" }));
  assert.match(filtered, /Filtro: Emitidas/);
  assert.match(filtered, /TST9Z99/);
  assert.match(filtered, /aria-pressed="true"/);

  assert.match(render(model({ status: "forbidden" })), /Acesso não permitido/);
  const failed = render(model({ status: "error" }));
  assert.match(failed, /Não foi possível carregar as notificações/);
  assert.match(failed, /Notificar agora: sem dado agora/, "sem leitura boa não se mostra número");
  assert.match(render(model({ status: "loading" })), /aria-busy="true"/);
  assert.match(render(model({ stale: true })), /Dados desatualizados/);
  const empty = render(model({ queue: { ...QUEUE, items: [], total: 0 } }));
  assert.match(empty, /Nada na fila de trabalho/);
});

test("tela: a linha aberta mostra o detalhe logo abaixo (um por vez)", () => {
  const html = render(model({ openKey: "p-1:OWNER_INITIAL" }));
  assert.match(html, /detalhe da fila/);
  assert.match(html, /aria-expanded="true"/);
});

test("T12-1 · carta devolvida cai no grupo próprio, com o veículo e o edital no alerta", () => {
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
  assert.match(html, /Carta devolvida · corrigir endereço, reenviar ou edital/);
  assert.doesNotMatch(html, /Notificar agora · prazo vencido/, "não se mistura com o prazo que ainda não foi enviado");
  assert.match(html, /TST7A15/);
  assert.match(html, /aria-label="Atenção: Carta devolvida: preparar edital complementar\. Vencida há 5 dias"/);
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

test("T12-4 · a fila junta prazos e cartas e separa pelo próximo passo, na ordem da opção C", () => {
  const now = new Date("2026-12-11T13:00:00.000Z");
  const due = (processId: string, plate: string, daysToDue: number) => ({ processId, plate, processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", dueAt: "2026-12-11T13:00:00.000Z", overdue: daysToDue < 0, daysToDue });
  const letter = (id: string, plate: string, delivery: Record<string, unknown>) => ({ id, processId: `p-${id}`, kind: "OWNER_INITIAL", status: "ISSUED", dueAt: "2026-10-01T13:00:00.000Z", channel: "POSTAL", vehicle: { processId: `p-${id}`, plate, processStatus: "ACTIVE_CUSTODY" }, delivery: { dispatchCount: 1, detailed: true, ...delivery } });
  const queue = adaptToNotifyResponse({ items: [due("p-1", "TST0V00", -4), due("p-2", "TST0S00", 7), due("p-3", "TST0D00", 8)], total: 3, counts: { overdue: 1, dueSoon: 1, due8To14: 1, all: 3 } });
  const letters = (items: unknown[]) => adaptTrailResponse({ items }).items;
  const late = letter("a", "TST0L00", { openDispatches: 1, lastSentAt: "2026-11-20T13:00:00.000Z" });
  const open = letter("b", "TST0A00", { openDispatches: 1, lastSentAt: "2026-11-21T13:00:00.000Z" });
  const back = letter("c", "TST0R00", { openDispatches: 0, lastSentAt: "2026-11-01T13:00:00.000Z", lastReturnedAt: "2026-11-09T13:00:00.000Z", lastResult: "ABSENT", returnedUndelivered: true });
  const both = { ...open, delivery: { ...open.delivery, returnedUndelivered: true, lastResult: "ABSENT" } };
  const html = render(model({ now, queue, trail: { ...TRAIL, deliveryCounts: { awaitingReturn: 2, returnedUndelivered: 2 } }, work: { awaiting: letters([late, both]), returned: letters([both, back]) } }));
  const order = ["Notificar agora · prazo vencido", "TST0V00", "AR sem retorno há mais de 20 dias", "TST0L00", "Carta devolvida · corrigir endereço", "TST0R00", "</i>Vencem em 7 dias", "TST0S00", "</i>Aguardando retorno", "TST0A00", "Mais adiante", "TST0D00"];
  const body = html.slice(html.indexOf("<tbody>")).replace(/<!-- -->/g, "");
  const positions = order.map((text) => body.indexOf(text));
  assert.ok(positions.every((position) => position >= 0), `todos os grupos e linhas: ${positions.join(",")}`);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "na ordem do que exige ação primeiro");
  assert.equal((body.match(/data-row-key="b"/g) ?? []).length, 1, "a carta que está nas duas leituras entra uma vez");
});

test("C-54 · no dia do prazo, a linha diz \"vence hoje\" antes da hora e \"venceu hoje\" só depois", () => {
  const today = (overdue: boolean) => render(model({ queue: adaptToNotifyResponse({
    items: [{ processId: "p-1", plate: "TST0H00", processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", dueAt: "2026-12-11T18:00:00.000Z", overdue, daysToDue: 0 }], total: 1,
  }) }));
  const before = today(false);
  assert.match(before, /nt-due--soon">vence hoje/);
  assert.doesNotMatch(before, /venceu hoje|Notificar agora · prazo vencido/i);
  assert.match(today(true), /nt-due--late">venceu hoje/);
});

test("rodapé: uma página mostra o intervalo; com mais páginas, a fila junta diz a página e o limite por lista", () => {
  assert.match(render(model()), /1–(?:<!-- -->)?1 de 1/);
  const many = render(model({ queue: { ...QUEUE, total: 60 }, page: 2 }));
  assert.match(many, /Página 2 de 3 · até 25 de cada lista/);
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

// ── B-LEG-M08-05b — as 3 aparências, os estados §7, a B honesta e o diff sem hex nem termo técnico ──────────────
const DELIVERY_TRAIL: TrailResult = adaptTrailResponse({
  items: [
    {
      id: "n-ar",
      processId: "p-ar",
      kind: "OWNER_INITIAL",
      status: "ISSUED",
      dueAt: "2026-10-18T13:00:00.000Z",
      issuedAt: "2026-10-15T13:00:00.000Z",
      channel: "POSTAL",
      channelLabel: "Postal",
      delivery: { dispatchCount: 2, openDispatches: 0, lastSentAt: "2026-12-05T13:00:00.000Z", lastReturnedAt: "2026-12-09T13:00:00.000Z", lastResult: "WRONG_ADDRESS", lastResultLabel: "Endereço errado", returnedUndelivered: true, detailed: true },
      vehicle: { processId: "p-ar", plate: "EXM2B45", processStatus: "ACTIVE_CUSTODY" },
    },
  ],
  total: 1,
  page: 1,
  pageSize: 25,
  counts: { DUE: 0, ISSUED: 1, WAIVED: 0, FAILED: 0 },
  deliveryCounts: { awaitingReturn: 4, returnedUndelivered: 5 },
});
// B-NOTIF-OPCAO-C: a tela tem um desenho só, o C (decisão do dono, 31/12).
const APPEARANCES = ["C"] as const;
const visible = (html: string) => html.replace(/data-[a-z-]+="[^"]*"/g, "").replace(/class="[^"]*"/g, "");

test("T-F9 · o desenho único cobre carregando, vazio, erro, acesso e desatualizado", () => {
  for (const appearance of APPEARANCES) {
    const ready = render(model());
    assert.match(ready, new RegExp(`data-aparencia="${appearance}"`), `${appearance}: raiz da aparência`);
    assert.match(ready, /TST1A23/, `${appearance}: a mesma fila`);
    const trail = render(model({ trail: DELIVERY_TRAIL, target: "registradas" }));
    assert.match(trail, /EXM2B45/, `${appearance}: a mesma trilha`);
    assert.match(trail, /Endereço errado/, `${appearance}: o último retorno registrado`);
    // os números dos blocos novos vêm do servidor, iguais nas três
    assert.match(visible(trail), /Registrar retorno: 4/, `${appearance}: aguardando retorno = 4`);
    assert.match(visible(trail), /Reenviar ou publicar edital: 5/, `${appearance}: cartas devolvidas = 5`);
    assert.match(render(model({ status: "loading" })), /aria-busy="true"/, `${appearance}: carregando`);
    assert.match(render(model({ queue: { ...QUEUE, items: [], total: 0 } })), /Nada na fila de trabalho/, `${appearance}: vazio`);
    const error = render(model({ status: "error" }));
    assert.match(error, /Não foi possível carregar as notificações/, `${appearance}: erro`);
    assert.match(error, /role="alert"/, `${appearance}: erro anunciado`);
    const forbidden = render(model({ status: "forbidden" }));
    assert.match(forbidden, /Acesso não permitido/, `${appearance}: acesso não permitido`);
    assert.doesNotMatch(forbidden, /TST1A23|Registrar retorno:/, `${appearance}: sem dado para quem não tem acesso`);
    assert.match(render(model({ stale: true, lastUpdatedAt: new Date("2026-12-11T13:42:00.000Z") })), /Dados desatualizados/, `${appearance}: desatualizado`);
  }
  const page = readFileSync(new URL("../src/modules/patios/notifications/pages/NotificacoesPage.tsx", import.meta.url), "utf8");
  assert.equal((page.match(/useScreenAppearance\(/g) ?? []).length, 0, "um desenho só: a página não lê aparência");
  assert.equal((page.match(/useNotificationQueues\(/g) ?? []).length, 1, "uma leitura dos dados");
});

// Linha de base medida na ref `cdadec538` (antes da 05b): literais hex por arquivo. A 05b não cria hex novo: a contagem
// não sobe e todo literal que sobra já existia no arquivo; arquivo novo nasce sem hex; o app.css não ganha nenhum.
const HEX_BASELINE: Readonly<Record<string, { readonly count: number; readonly set: readonly string[] }>> = {
  "src/modules/patios/notifications/components/NotificacaoProprietarioDocument.tsx": { count: 15, set: ["#000000", "#0F172A", "#334155", "#475569", "#64748B", "#CBD5E1", "#E2E8F0", "#F1F5F9", "#FFFFFF"] },
  "src/modules/patios/notifications/components/NotificacoesView.tsx": { count: 18, set: ["#0F172A", "#15803D", "#1D4ED8", "#2563EB", "#475569", "#B45309", "#DC2626", "#DCFCE7", "#EFF6FF", "#F1F5F9", "#FCA5A5", "#FEF2F2", "#FEF3C7"] },
  "src/modules/patios/notifications/components/ReceivedDocumentsSection.tsx": { count: 6, set: ["#1D4ED8", "#475569", "#B45309", "#EFF6FF", "#F1F5F9", "#FEF3C7"] },
  "src/modules/patios/notifications/notifications.adapter.ts": { count: 8, set: ["#15803D", "#475569", "#B45309", "#DC2626", "#DCFCE7", "#F1F5F9", "#FEF2F2", "#FEF3C7"] },
  "src/modules/patios/processes/pages/ProcessoDossiePage.tsx": { count: 1, set: ["#2563EB"] },
  "src/styles/app.css": { count: 1490, set: [] },
};
const HEX = /#[0-9a-fA-F]{3,8}\b/g;

function filesUnder(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) filesUnder(full, acc);
    else if (/\.(ts|tsx)$/.test(name)) acc.push(full);
  }
  return acc;
}

test("T-F6 · diff da 05b não cria hex nem termo técnico visível", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = [...filesUnder(join(root, "src/modules/patios/notifications")), join(root, "src/modules/patios/processes/pages/ProcessoDossiePage.tsx"), join(root, "src/styles/app.css")];
  assert.ok(files.length >= 12, `arquivos medidos: ${files.length}`);
  const problems: string[] = [];
  for (const file of files) {
    const key = relative(root, file).split(sep).join("/");
    const found = readFileSync(file, "utf8").match(HEX) ?? [];
    const base = HEX_BASELINE[key];
    if (!base) {
      if (found.length > 0) problems.push(`${key}: arquivo novo com hex ${found.join(",")}`);
      continue;
    }
    if (found.length > base.count) problems.push(`${key}: ${found.length} hex > ${base.count} da base`);
    if (key !== "src/styles/app.css") {
      const novos = [...new Set(found.map((hex) => hex.toUpperCase()))].filter((hex) => !base.set.includes(hex));
      if (novos.length > 0) problems.push(`${key}: hex fora da base ${novos.join(",")}`);
    }
  }
  assert.deepEqual(problems, [], "nenhum hex novo");
  const TECH = /tenant|party|parties|dispatch|recipient|OWNER_INITIAL|REPAIR_PRESENTATION|ISSUED|WAIVED|DELIVERED|WRONG_ADDRESS|awaiting_return|returned_undelivered|impound|undefined|null/i;
  for (const appearance of APPEARANCES) {
    for (const extra of [{}, { trail: DELIVERY_TRAIL, target: "registradas" as const }, { target: "cartas-devolvidas" as const, trail: DELIVERY_TRAIL }]) {
      const html = visible(render(model({ ...extra })));
      assert.doesNotMatch(html, TECH, `${appearance}: termo técnico visível`);
    }
  }
});

test("A4 · prazo que vence hoje já vencido fica em Notificar agora", () => {
  const queue = adaptToNotifyResponse({ items: [{ processId: "p-0", plate: "TST0H00", processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", dueAt: "2026-12-11T13:00:00.000Z", overdue: true, daysToDue: 0 }], total: 1, counts: { overdue: 1, all: 1 } });
  const body = render(model({ queue })).replace(/<!-- -->/g, "");
  assert.match(body, /Notificar agora · prazo vencido/);
  assert.doesNotMatch(body, /<\/i>Vencem em 7 dias/);
});
