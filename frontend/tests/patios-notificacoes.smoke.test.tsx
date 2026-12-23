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
  // B-LEG-M08-05b (aparência A): "Dispensadas" e "Falharam" viram filtro da aba "Notificações registradas" e os dois
  // blocos novos de entrega entram no topo (referência aprovada, opção A).
  for (const label of ["Prazo vencido", "Vencem em 7 dias", "A notificar", "Emitidas", "Aguardando retorno", "Cartas devolvidas"]) {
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
const APPEARANCES = ["A", "B", "C"] as const;
const visible = (html: string) => html.replace(/data-[a-z-]+="[^"]*"/g, "").replace(/class="[^"]*"/g, "");

test("T-F9 · A, B e C recebem o mesmo dado e cobrem carregando, vazio, erro, acesso e desatualizado", () => {
  for (const appearance of APPEARANCES) {
    const ready = render(model({ appearance }));
    assert.match(ready, new RegExp(`data-aparencia="${appearance}"`), `${appearance}: raiz da aparência`);
    assert.match(ready, /TST1A23/, `${appearance}: a mesma fila`);
    const trail = render(model({ appearance, trail: DELIVERY_TRAIL, target: "registradas" }));
    assert.match(trail, /EXM2B45/, `${appearance}: a mesma trilha`);
    assert.match(trail, /Endereço errado/, `${appearance}: o último retorno registrado`);
    // os números dos blocos novos vêm do servidor, iguais nas três
    assert.match(visible(trail), /Aguardando retorno: 4|Registrar retorno: 4/, `${appearance}: aguardando retorno = 4`);
    assert.match(visible(trail), /Cartas devolvidas: 5|Reenviar ou publicar edital: 5/, `${appearance}: cartas devolvidas = 5`);
    assert.match(render(model({ appearance, status: "loading" })), /aria-busy="true"/, `${appearance}: carregando`);
    assert.match(render(model({ appearance, queue: { ...QUEUE, items: [], total: 0 } })), /Nenhum prazo de notificação em aberto/, `${appearance}: vazio`);
    const error = render(model({ appearance, status: "error" }));
    assert.match(error, /Não foi possível carregar as notificações/, `${appearance}: erro`);
    assert.match(error, /role="alert"/, `${appearance}: erro anunciado`);
    const forbidden = render(model({ appearance, status: "forbidden" }));
    assert.match(forbidden, /Acesso não permitido/, `${appearance}: acesso não permitido`);
    assert.doesNotMatch(forbidden, /TST1A23|Aguardando retorno:/, `${appearance}: sem dado para quem não tem acesso`);
    assert.match(render(model({ appearance, stale: true, lastUpdatedAt: new Date("2026-12-11T13:42:00.000Z") })), /Dados desatualizados/, `${appearance}: desatualizado`);
  }
  // trocar a aparência não refaz leitura: a página lê a aparência UMA vez e passa o mesmo modelo
  const page = readFileSync(new URL("../src/modules/patios/notifications/pages/NotificacoesPage.tsx", import.meta.url), "utf8");
  assert.equal((page.match(/useScreenAppearance\(/g) ?? []).length, 1, "uma leitura da aparência no contêiner");
  assert.equal((page.match(/useNotificationQueues\(/g) ?? []).length, 1, "uma leitura dos dados para as três");
});

test("T-F10 · B não inventa resultado, faixas, taxa nem série sem o agregado do servidor", () => {
  const b = render(model({ appearance: "B", trail: DELIVERY_TRAIL, analytics: null }));
  assert.equal((b.match(/Dados analíticos ainda não disponíveis/g) ?? []).length, 2, "B: resultado das cartas e faixas de espera dizem que falta");
  assert.match(b, /Prazos nas próximas semanas/, "B: o painel que tem dado aparece");
  assert.match(b, /15 a 21 dias: 1 prazos/, "B: as barras dos prazos usam as contagens do servidor");
  const cards = b.match(/<section class="nt-an-card"[\s\S]*?<\/section>/g) ?? [];
  assert.equal(cards.length, 3);
  for (const card of cards.slice(1)) {
    assert.doesNotMatch(card, /<svg(?![^>]*lucide)/, "nenhum gráfico desenhado sem o agregado");
    assert.doesNotMatch(card, /\d+\s*%/, "nenhuma taxa");
    assert.doesNotMatch(card, /<button/, "nenhuma barra clicável inventada");
  }
  assert.doesNotMatch(visible(b), /\d+% das cartas|na semana|há \+?20 dias/, "nenhuma tendência fabricada nos blocos");
  const c = render(model({ appearance: "C", trail: DELIVERY_TRAIL, analytics: null }));
  assert.equal((c.match(/Dados analíticos ainda não disponíveis/g) ?? []).length, 2, "C: resultado e série semanal dizem que falta");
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
      const html = visible(render(model({ appearance, ...extra })));
      assert.doesNotMatch(html, TECH, `${appearance}: termo técnico visível`);
    }
  }
});
