import assert from "node:assert/strict";
import test from "node:test";

import { toAuthorityCallsPageDto, toAuthorityRemovalTrackingDto, toAuthorityRemovalUnderReviewDto } from "../src/modules/authority/authority-portal.dto.js";
import type { AuthorityCallRow, AuthorityCallSituation } from "../src/modules/authority/authority-removal-calls.types.js";
import { estimateTowTravel, type RemovalTrackingView } from "../src/modules/authority/authority-removal-tracking.service.js";
import { abrir, type Reply, type Server } from "./helpers/authority-portal-dom.js";

// B-J5 F3 — "Acompanhar o guincho" no detalhe do próprio chamado, no portal REAL (main.ts + api.ts). As respostas saem
// dos DTOs do servidor.

const NOW = new Date("2027-01-10T12:00:00.000Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const ref = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

function row(n: number, situation: AuthorityCallSituation): AuthorityCallRow {
  const status = ({ waiting: null, on_the_way: "on_route", arrived: "arrived", closed: "completed" } as const)[situation];
  return {
    callRef: ref(n),
    plate: `TST${n}A00`,
    requestedAt: at(-90),
    callStatus: status ? "DISPATCHED" : "OPEN",
    situation,
    dispatch: status && { status, estimatedMinutes: 40, acceptedAt: at(-15), updatedAt: at(-5), arrivedAt: null, completedAt: null },
    timeline: [],
    authorityArrivalConfirmedAt: null,
  };
}

const view = (extra: Partial<RemovalTrackingView> = {}): RemovalTrackingView => ({
  status: "on_route",
  terminal: false,
  driverLabel: "Motorista Teste",
  towVehicleLabel: "ABC1D23 · Plataforma",
  position: { latitude: -23.512345, longitude: -46.612345 },
  capturedAt: at(-2).toISOString(),
  isStale: false,
  yardLabel: "Pátio Teste",
  travel: estimateTowTravel(5),
  ...extra,
});

async function portal(tracking: Reply | (() => Reply | Promise<Reply>), rows: AuthorityCallRow[] = [row(1, "on_the_way"), row(2, "on_the_way")]) {
  const state = { tracking };
  const server: Server = (path) => {
    const id = path.split("/").at(-1)!;
    if (id === "challenge") return { data: { challengeId: "c", salt: "s", difficulty: 1, expiresAt: "2099-01-01T00:00:00.000Z" } };
    if (id === "login") return { data: { session: "sessao-de-teste", authorityName: "Órgão", locationNoticeRequired: false } };
    if (id === "location-notice") return { data: { version: "1", notice: "Aviso.", accepted: true, locationNoticeRequired: false } };
    if (id === "queues") return { data: { queues: [] } };
    if (id === "tracking") return typeof state.tracking === "function" ? state.tracking() : state.tracking;
    const summary = { waiting: 0, on_the_way: rows.length, arrived: 0, closed: 0 };
    return { data: toAuthorityCallsPageDto({ items: rows, total: rows.length, summary }, { limit: 20, offset: 0 }, NOW) };
  };
  const tela = await abrir(server);
  await tela.press("Meus chamados");
  const open = async (plate: string) => {
    tela.rows().find((item) => item.textContent.includes(plate))!.click();
    await tela.tick(-1);
  };
  return {
    ...tela,
    state,
    open,
    consultas: () => tela.calls.filter((call) => call.path.endsWith("/tracking")),
    detalhe: () => tela.details()[0]!.textContent,
  };
}

const full = (extra: Partial<RemovalTrackingView> = {}): Reply => ({ data: toAuthorityRemovalTrackingDto(view(extra)) });

test("T-J5-F3-01 só o chamado aberto consulta, com a sessão, e mostra motorista, guincho, distância, tempo e horário sem coordenada", async () => {
  const tela = await portal(full());
  assert.equal(tela.consultas().length, 0, "lista fechada não consulta");
  await tela.open("TST1A00");
  assert.deepEqual(tela.consultas().map((call) => [call.path, call.auth]), [[`/portal/v1/authority/removals/${ref(1)}/tracking`, "Bearer sessao-de-teste"]]);
  assert.match(tela.detalhe(), /Guincho a caminho/);
  assert.match(tela.detalhe(), /Motorista Teste.*ABC1D23.*Pátio Teste/);
  assert.match(tela.detalhe(), /~5\.0 km \(linha reta\).*sem trânsito/);
  assert.match(tela.detalhe(), /Posição enviada em/);
  assert.doesNotMatch(tela.root.textContent, /23\.512345|46\.612345/);
});

test("T-J5-F3-02 sem contrato aparece só a situação", async () => {
  const tela = await portal({ data: { status: "on_route", terminal: false } });
  await tela.open("TST1A00");
  assert.match(tela.detalhe(), /Acompanhamento.*Guincho a caminho/);
  assert.doesNotMatch(tela.detalhe(), /Motorista|Distância|Posição|Pátio/);
});

test("T-J5-F3-03 consulta a cada 30 s e para quando o servidor diz que acabou", async () => {
  const tela = await portal(full());
  await tela.open("TST1A00");
  await tela.tick(30_000);
  assert.equal(tela.consultas().length, 2);
  tela.state.tracking = full({ status: "arrived", terminal: true, position: null, capturedAt: null, travel: null });
  await tela.tick(30_000);
  assert.match(tela.detalhe(), /Guincho no local.*O acompanhamento terminou/);
  assert.doesNotMatch(tela.detalhe(), /Distância|Posição enviada/);
  await tela.tick(30_000);
  await tela.tick(30_000);
  assert.equal(tela.consultas().length, 3);
});

test("T-J5-F3-04 fechar a linha, abrir outra ou trocar de aba encerra a consulta", async () => {
  const tela = await portal(full());
  await tela.open("TST1A00");
  await tela.open("TST1A00"); // fecha
  await tela.tick(30_000);
  assert.equal(tela.consultas().length, 1);
  await tela.open("TST1A00");
  await tela.open("TST2A00");
  const antes = tela.consultas().length;
  await tela.tick(30_000);
  assert.deepEqual(tela.consultas().slice(antes).map((call) => call.path), [`/portal/v1/authority/removals/${ref(2)}/tracking`]);
  await tela.press("Solicitar remoção");
  const depois = tela.consultas().length;
  await tela.tick(30_000);
  assert.equal(tela.consultas().length, depois);
});

test("T-J5-F3-05 resposta atrasada de uma linha fechada não aparece na outra", async () => {
  let release!: (reply: Reply) => void;
  const tela = await portal(() => new Promise<Reply>((resolve) => { release = resolve; }));
  await tela.open("TST1A00");
  const atrasada = release;
  await tela.open("TST2A00");
  atrasada(full({ driverLabel: "Motorista Antigo" }));
  await tela.tick(-1);
  assert.doesNotMatch(tela.root.textContent, /Motorista Antigo/);
});

test("T-J5-F3-06 pedido de outra credencial (404) não insiste; falha avisa e mantém o último dado", async () => {
  const outro = await portal({ status: 404, error: {} });
  await outro.open("TST1A00");
  await outro.tick(30_000);
  assert.match(outro.detalhe(), /Acompanhamento não disponível para a sua credencial/);
  assert.equal(outro.consultas().length, 1);

  const tela = await portal(full());
  await tela.open("TST1A00");
  tela.state.tracking = { status: 503, error: {} };
  await tela.tick(30_000);
  assert.match(tela.detalhe(), /Não foi possível consultar o guincho\. Estes dados são das \d{2}:\d{2}/);
  assert.match(tela.detalhe(), /Motorista Teste/);
  tela.navigator.onLine = false;
  const antes = tela.consultas().length;
  await tela.tick(30_000);
  assert.equal(tela.consultas().length, antes, "sem rede não consulta");
  assert.match(tela.detalhe(), /Você está offline/);
});

test("T-J5-F3-07 sessão vencida volta ao acesso; posição velha, sem posição e em análise são ditos", async () => {
  const vencida = await portal({ status: 401, error: {} });
  await vencida.open("TST1A00");
  assert.match(vencida.root.visible, /Sua sessão expirou/);

  const velha = await portal(full({ isStale: true }));
  await velha.open("TST1A00");
  assert.match(velha.detalhe(), /Posição sem atualização há mais de 15 minutos/);

  const sem = await portal(full({ position: null, capturedAt: null, travel: null }));
  await sem.open("TST1A00");
  assert.match(sem.detalhe(), /Posição indisponível/);
  assert.doesNotMatch(sem.detalhe(), /Distância/);

  // mesmo que venha posição fora do "a caminho", a tela não a mostra
  const emCaminho = toAuthorityRemovalTrackingDto(view()) as object;
  const chegou = await portal({ data: { ...emCaminho, status: "arrived" } });
  await chegou.open("TST1A00");
  assert.match(chegou.detalhe(), /Guincho no local/);
  assert.doesNotMatch(chegou.detalhe(), /Distância|Posição enviada/);

  const analise = await portal({ data: toAuthorityRemovalUnderReviewDto() }, [row(1, "waiting")]);
  await analise.open("TST1A00");
  assert.match(analise.detalhe(), /Pedido recebido, em análise/);
});

test("T-J5-F3-08 chamado no local ou encerrado nem consulta", async () => {
  const tela = await portal(full(), [row(1, "arrived"), row(2, "closed")]);
  await tela.open("TST1A00");
  await tela.open("TST2A00");
  assert.equal(tela.consultas().length, 0);
  assert.doesNotMatch(tela.root.textContent, /Acompanhar o guincho/);
});
