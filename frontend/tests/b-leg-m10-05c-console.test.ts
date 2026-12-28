import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { propsOf, text } from "./helpers/mini-dom";
import { act, all, assertSemErroNoConsole, calls, dom, event, h, montar, recusa, servidor, settle, type Call, type Reply } from "./helpers/pagina-viva";

// B-LEG-M10-05 (05c) — Processos, Ficha do processo e Notificações no padrão do console, com as páginas REAIS:
//   T-05C-01 aparências registradas, a A de partida, mesmos dados e ações;
//   T-05C-02 indicador filtra no servidor e sai com um clique; resposta atrasada do filtro anterior não entra;
//   T-05C-03 linha de uma altura (44 px) sem botão, um detalhe por vez, por clique, Enter e Espaço;
//   T-05C-04 a ficha traz dados, restrições, documentos, notificações e histórico;
//   T-05C-05 carregando, vazio, erro, acesso não permitido, desatualizado e foco;
//   T-05C-06 o impresso do dossiê e a etiqueta QR conservam os campos e a ordem.

const React = await import("react");
const { useProcessDossie } = await import("../src/modules/patios/processes/useProcessDossie");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { NotificacoesPage } = await import("../src/modules/patios/notifications/pages/NotificacoesPage");
const { DossiePrintDocument } = await import("../src/modules/patios/processes/components/DossiePrintDocument");
const { QrLabelPrintAction } = await import("../src/modules/patios/processes/qr-label/QrLabelPrintAction");
const { APPEARANCE_SCREENS } = await import("../src/modules/appearance/appearance.registry");
const { SCREEN_DEFAULT_APPEARANCE } = await import("../src/modules/appearance/appearance.storage");

after(assertSemErroNoConsole);

const ID = "proc-1";
const processo = (over: object = {}) => ({
  id: ID, vehiclePlate: "ABC1D23", vehicleChassis: "9BWZZZ377VT004251", vehicleRenavam: null, vehicleBrand: "Fiat", vehicleModel: "Strada", vehicleColor: "Branca",
  vehicleTypeId: null, removalDocumentNumber: "RD-0042", sealNumber: "LAC-0042", restrictionAlerts: [], vehicleUnidentified: false, yardId: "yard-1", profileId: "prof-1",
  branchId: null, branchName: null, uopId: null, uopName: null, status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: "2026-10-01T12:00:00.000Z", releasedAt: null,
  entryCount: 1, frozenAt: null, originAuthority: "Departamento de Trânsito", custodySeqHead: 4, custodyHashHead: null, financialInstitutionId: null, financialInstitutionName: null,
  createdAt: "2026-10-01T12:00:00.000Z", updatedAt: "2026-10-01T12:00:00.000Z", ...over,
});
const P2 = processo({ id: "proc-2", vehiclePlate: "XYZ9K87", status: "RECEPTION", statusLabel: "Recepção" });
const P3 = processo({ id: "proc-3", vehiclePlate: "JUD4A11", status: "JUDICIAL_HOLD", statusLabel: "Bloqueio judicial" });
const YARDS = { body: { items: [{ id: "yard-1", name: "Pátio Central", active: true }], pagination: { limit: 100, offset: 0, total: 1 } } };
const lista = (items: readonly unknown[], total = items.length): Reply => ({ body: { items, pagination: { limit: 20, offset: 0, total } } });

type Rede = { readonly processos?: (call: Call) => Reply };
const rede = (over: Rede = {}) => (call: Call): Reply => {
  if (call.path === "/yards") return YARDS;
  if (call.path === "/vehicle-types") return lista([]);
  if (call.path === "/impound-processes/branch-options") return { body: { data: { sectors: [], uops: [], defaultBranchId: null, defaultUopId: null } } };
  if (call.path === "/patios/dashboard/summary") return { body: { data: { occupancy: [], processesByPhase: {}, releaseQueueDepth: 0 } } };
  if (call.path !== "/impound-processes") return null;
  if (over.processos) return over.processos(call);
  if (call.query.get("limit") === "1") return lista([], 42);
  const status = call.query.get("status");
  return lista([processo(), P2, P3].filter((item) => !status || item.status === status));
};
const PROCESSOS = { page: ProcessosPage, route: "/patios/processos", permissions: ["impound:read"] };
const ROTULOS = { A: "A · Lista padrão com indicadores", B: "B · Lista com painel analítico", C: "C · Fila de trabalho por etapa" } as const;
const listas = () => calls.filter((call) => call.path === "/impound-processes" && call.query.get("limit") !== "1");

test("T-05C-01 as três telas estão registradas, a A é a de partida, e as aparências mostram as mesmas linhas e o mesmo detalhe", async () => {
  for (const key of ["processos", "processo-dossie", "notificacoes-ar"]) {
    assert.deepEqual(APPEARANCE_SCREENS.find((screen) => screen.key === key)?.options.map((option) => option.value), ["A", "B", "C"], key);
    assert.equal((SCREEN_DEFAULT_APPEARANCE as Record<string, string>)[key] ?? "A", "A", key);
  }
  servidor(rede());
  const tela = await montar(PROCESSOS);
  const raiz = () => all(tela.main(), (el) => el.hasAttribute("data-aparencia"))[0]?.getAttribute("data-aparencia");
  assert.equal(raiz(), "A");
  for (const letra of ["B", "C", "A"] as const) {
    await tela.appearance(ROTULOS[letra]);
    assert.equal(raiz(), letra);
    assert.deepEqual([...tela.rowKeys()].sort(), ["proc-1", "proc-2", "proc-3"], letra);
    await tela.press(tela.row(ID), "linha");
    assert.ok(all(tela.main(), (el) => el.localName === "a" && el.getAttribute("href") === `/patios/processos/${ID}`)[0], `${letra}: o detalhe leva à ficha`);
    await tela.press(tela.row(ID), "linha");
  }
  await tela.unmount();
});

test("T-05C-02 o indicador filtra no servidor e sai com um clique", async () => {
  servidor(rede());
  const tela = await montar(PROCESSOS);
  assert.equal(tela.kpiValue("Bloqueio judicial"), "42", "o número é o total do servidor, não as linhas da página");
  await tela.press(tela.kpi("Bloqueio judicial"), "Bloqueio judicial");
  assert.equal(listas().at(-1)!.query.get("status"), "JUDICIAL_HOLD");
  assert.deepEqual(tela.rowKeys(), ["proc-3"]);
  assert.equal(tela.kpi("Bloqueio judicial")!.getAttribute("aria-pressed"), "true");
  await tela.press(tela.byLabel(/^Limpar (o )?filtro/), "chip");
  assert.equal(tela.rowKeys().length, 3);
  assert.equal(listas().at(-1)!.query.get("status"), null);
  await tela.unmount();
});

test("T-05C-02 Processos: a resposta atrasada do filtro anterior não troca as linhas do filtro atual", async () => {
  let soltar!: () => void;
  const segura = new Promise<void>((resolve) => { soltar = resolve; });
  servidor(rede({ processos: (call) => {
    if (call.query.get("limit") === "1") return lista([], 42);
    if (call.query.get("status") === "JUDICIAL_HOLD") return segura.then(() => ({ body: { items: [P3], pagination: { limit: 20, offset: 0, total: 1 } } }));
    return lista([processo(), P2]);
  } }));
  const tela = await montar(PROCESSOS);
  await tela.press(tela.kpi("Bloqueio judicial"), "liga o filtro");
  await tela.press(tela.kpi("Bloqueio judicial"), "desliga o filtro");
  assert.deepEqual(tela.rowKeys(), ["proc-1", "proc-2"]);
  soltar();
  await settle();
  assert.deepEqual(tela.rowKeys(), ["proc-1", "proc-2"]);
  await tela.unmount();
});

const devida = (over: object = {}) => ({
  processId: "p-due", plate: "TST0D00", processStatus: "ACTIVE_CUSTODY", kind: "OWNER_INITIAL", kindLabel: "Notificação inicial ao proprietário", dueAt: "2026-11-28T13:00:00.000Z",
  overdue: true, daysToDue: -2, notificationId: "n-due", notificationStatus: "DUE", notificationStatusLabel: "Devida", ...over,
});
const fila = (items: readonly unknown[]) => ({ body: { items, total: items.length, page: 1, pageSize: 25, counts: { overdue: 5, dueSoon: 4, due8To14: 3, due15To21: 2, dueAfter21: 1, all: 15 } } });
const trilha = { body: { items: [], total: 0, page: 1, pageSize: 25, counts: { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 } } };
const NOTIFICACOES = { page: NotificacoesPage, route: "/patios/notificacoes", permissions: ["impound:read", "impound:notify"] };
const cartoes = (tela: Awaited<ReturnType<typeof montar>>) => all(tela.main(), (el) => el.localName === "button" && (el.getAttribute("class") ?? "").includes("pat-kpi"));

test("T-05C-02 Notificações: o cartão filtra no servidor, e a resposta atrasada do cartão anterior não entra", async () => {
  let soltar: (() => void) | null = null;
  let segurar = false;
  servidor((call) => {
    if (call.path === "/impound-notifications/to-notify") {
      if (segurar) {
        segurar = false;
        return new Promise<void>((resolve) => { soltar = resolve; }).then(() => fila([devida({ processId: "p-velha", plate: "VEL0H00" })]));
      }
      return fila([devida()]);
    }
    return call.path === "/impound-notifications" ? trilha : null;
  });
  const tela = await montar(NOTIFICACOES);
  assert.equal(tela.rows().length, 1);
  const antes = calls.length;
  segurar = true;
  await tela.press(cartoes(tela)[1], "segundo cartão");
  assert.ok(calls.length > antes, "o cartão pede de novo ao servidor");
  assert.ok(soltar, "a primeira resposta está presa");
  await tela.press(cartoes(tela)[2], "terceiro cartão");
  assert.match(tela.text(), /TST0D00/);
  (soltar as () => void)();
  await settle();
  assert.doesNotMatch(tela.text(), /VEL0H00/, "a resposta velha é descartada");
  assert.match(tela.text(), /TST0D00/);
  await tela.unmount();
});

const CSS = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

for (const [nome, tela0, chaves, resposta] of [
  ["Processos", PROCESSOS, ["proc-1", "proc-2"], rede()],
  ["Notificações", NOTIFICACOES, ["p-due:OWNER_INITIAL", "p-2:OWNER_INITIAL"], (call: Call): Reply => call.path === "/impound-notifications/to-notify" ? fila([devida(), devida({ processId: "p-2", plate: "TST0D02", notificationId: "n-2" })]) : call.path === "/impound-notifications" ? trilha : lista([])],
] as const) {
  test(`T-05C-03 ${nome}: linha sem botão, um detalhe por vez, por clique, Enter e Espaço`, async () => {
    servidor(resposta);
    const tela = await montar(tela0);
    const abertas = () => tela.rows().filter((el) => el.getAttribute("aria-expanded") === "true").map((el) => el.getAttribute("data-row-key"));
    assert.ok(tela.rows().every((el) => all(el, (child) => ["button", "a"].includes(child.localName)).length === 0), "linha sem botão nem link");
    assert.deepEqual(abertas(), []);
    await tela.press(tela.row(chaves[0]), "clique");
    assert.deepEqual(abertas(), [chaves[0]]);
    await tela.press(tela.row(chaves[1]), "clique na outra");
    assert.deepEqual(abertas(), [chaves[1]], "um detalhe por vez");
    await tela.press(tela.row(chaves[1]), "fecha");
    for (const tecla of ["Enter", " "]) {
      assert.equal(propsOf(tela.row(chaves[0])!).tabIndex, 0, "a linha recebe foco");
      await tela.key(tela.row(chaves[0]), tecla);
      assert.deepEqual(abertas(), [chaves[0]], `tecla ${JSON.stringify(tecla)}`);
      await tela.key(tela.row(chaves[0]), tecla);
      assert.deepEqual(abertas(), []);
    }
    await tela.unmount();
  });
}

const restricao = { id: "lr-1", processId: ID, type: "RENAJUD", typeLabel: "Renajud", reason: "Restrição judicial de transferência", origin: "MANUAL", originLabel: "Registro manual", validFrom: "2026-10-02T12:00:00.000Z", validTo: null, caseNumber: null, legacyBlockCode: null, closureReason: null, createdBy: null, updatedBy: null, createdAt: "2026-10-02T12:00:00.000Z", updatedAt: "2026-10-02T12:00:00.000Z" };
const detalhe = (over: object = {}) => processo({ yardId: null, vehicleYear: 2022, unidentifiedReason: null, originAgentName: null, authorityCaseNumber: null, incidentReportNumber: null, legalBasis: null, serviceOrderId: null, legalRestrictions: [restricao], operationalProfile: null, ...over });
const ficha = (base: () => Reply) => (call: Call): Reply => {
  const raiz = `/impound-processes/${ID}`;
  if (call.path === raiz) return base();
  if (call.path === `${raiz}/verify`) return { body: { data: { processId: ID, valid: true, eventCount: 4, headHash: "a".repeat(64), brokenAt: null, checkedAt: "2026-10-01T12:00:00.000Z" } } };
  if (call.path === `${raiz}/inspection`) return { body: { data: null } };
  if (call.path === `${raiz}/received-documents`) return { body: { items: [{ id: "doc-1", processId: ID, description: "Ofício do cartório", receivedOn: "2026-10-05", responseState: "NONE", createdAt: "2026-10-05T12:00:00.000Z", voided: false }] } };
  if (call.path === `${raiz}/custody-history`) return { body: { items: [{ id: ID, vehiclePlate: "ABC1D23", vehicleUnidentified: false, status: "ACTIVE_CUSTODY", enteredAt: "2026-10-01T12:00:00.000Z", yardName: "Pátio Central", isCurrent: true }] } };
  if (call.path === `${raiz}/release`) return { status: 404, body: { error: { code: "NOT_FOUND", reason: "release_not_found", message: "x" } } };
  if (call.path.startsWith(raiz)) return { body: { items: [] } };
  if (call.path === "/vehicle-types" || call.path === "/yards") return lista([]);
  return null;
};
const FICHA = { page: ProcessoDossiePage, route: "/patios/processos/:processId", url: `/patios/processos/${ID}`, permissions: ["impound:read", "impound:notify"] };

test("T-05C-04 a ficha traz dados, restrições, documentos, notificações e histórico, na aparência de partida", async () => {
  servidor(ficha(() => ({ body: { data: detalhe() } })));
  const tela = await montar(FICHA);
  const conteudo = tela.text();
  let posicao = -1;
  for (const secao of [/ABC1D23/, /Restrições legais/, /Restrição judicial de transferência/]) {
    const achou = conteudo.search(secao);
    assert.ok(achou >= 0, String(secao));
    assert.ok(achou >= posicao || secao.source === "ABC1D23");
    posicao = achou;
  }
  for (const secao of [/9BWZZZ377VT004251/, /RD-0042/, /Ofícios recebidos/, /Ofício do cartório/, /Notificações e AR/, /Histórico de [Cc]ustódias/, /Linha do tempo da custódia/, /Integridade do registro/]) assert.match(conteudo, secao);
  await tela.unmount();
});

test("T-05C-04 trocar de veículo com a leitura anterior em curso não mostra o processo errado", async () => {
  let soltar!: () => void;
  const segura = new Promise<void>((resolve) => { soltar = resolve; });
  const outro = ficha(() => segura.then(() => ({ body: { data: detalhe() } })));
  servidor((call) => {
    if (call.path === "/impound-processes/proc-2") return { body: { data: detalhe({ id: "proc-2", vehiclePlate: "XYZ9K87" }) } };
    return call.path.startsWith("/impound-processes/proc-2") ? { body: { items: [] } } : outro(call);
  });
  const Janela = () => {
    const [id, setId] = React.useState(ID);
    const { process } = useProcessDossie(id);
    return h("button", { onClick: () => setId("proc-2") }, process?.vehiclePlate ?? "lendo");
  };
  const tela = await montar({ page: Janela, route: "/", permissions: ["impound:read"] });
  await tela.press(tela.button("lendo"), "outro veículo");
  assert.match(tela.text(), /XYZ9K87/);
  soltar();
  await settle();
  assert.match(tela.text(), /XYZ9K87/, "a placa do primeiro não volta");
  await tela.unmount();
});

test("T-05C-05 Processos: carregando, vazio, erro com nova tentativa, acesso não permitido e desatualizado", async () => {
  servidor(rede({ processos: () => new Promise(() => undefined) }));
  const carregando = await montar(PROCESSOS);
  assert.ok(all(carregando.main(), (el) => (el.getAttribute("class") ?? "").includes("ui-skeleton")).length > 0);
  assert.doesNotMatch(carregando.text(), /Nenhum processo/);
  await carregando.unmount();

  servidor(rede({ processos: () => lista([], 0) }));
  const vazio = await montar(PROCESSOS);
  assert.match(vazio.text(), /Nenhum processo de custódia/);
  await vazio.unmount();

  let quebrado = true;
  servidor(rede({ processos: () => (quebrado ? recusa(500) : lista([processo()])) }));
  const erro = await montar(PROCESSOS);
  assert.match(erro.text(), /Não foi possível carregar os processos/);
  assert.doesNotMatch(erro.text(), /Nenhum processo de custódia/, "erro não vira vazio");
  quebrado = false;
  await erro.press(erro.button(/Tentar novamente/), "tentar");
  assert.deepEqual(erro.rowKeys(), [ID]);
  quebrado = true;
  await erro.background();
  assert.deepEqual(erro.rowKeys(), [ID], "a queda em segundo plano não apaga a lista");
  assert.ok(erro.state("stale") >= 1, "a tela avisa que o dado é antigo");
  await erro.unmount();

  servidor(rede({ processos: () => recusa(403) }));
  const negado = await montar(PROCESSOS);
  assert.ok(negado.state("forbidden") >= 1);
  assert.equal(negado.rows().length, 0);
  await negado.unmount();
});

test("T-05C-05 Ficha: acesso não permitido não deixa dado; a linha em foco tem contorno visível", async () => {
  servidor(ficha(() => recusa(403)));
  const negada = await montar(FICHA);
  assert.ok(negada.state("forbidden") >= 1);
  assert.doesNotMatch(negada.text(), /ABC1D23|Renajud/);
  await negada.unmount();
  servidor(ficha(() => recusa(500)));
  const erro = await montar(FICHA);
  assert.match(erro.text(), /Não foi possível carregar/);
  await erro.unmount();
  assert.match(CSS, /tr[^{}]*:focus-visible[^{}]*\{[^}]*outline/, "contorno do foco na linha");
});

// Falha parcial: o detalhe chega e o histórico (ou a vaga) não. Falha nunca vira ausência nem apaga o que foi digitado.
const bloqueio = { id: "ev-1", processId: ID, seq: 1, type: "STATUS_CHANGED", typeLabel: "Bloqueio registrado", occurredAt: "2026-10-03T12:00:00.000Z", recordedAt: "2026-10-03T12:00:00.000Z", payload: { action: "HOLD", from: "ACTIVE_CUSTODY", to: "JUDICIAL_HOLD" }, hash: "b".repeat(64), prevHash: "a".repeat(64) };
const vagas = (code: string) => ({ body: { items: [{ id: "vaga-1", areaId: "area-1", yardId: "yard-1", code, status: "OCCUPIED", currentProcessId: ID }], pagination: { limit: 200, offset: 0, total: 1 } } });
const porId = (tela: Awaited<ReturnType<typeof montar>>, id: string) => all(tela.main(), (el) => el.getAttribute("id") === id)[0];
const OPERADOR = { ...FICHA, permissions: ["impound:read", "impound:hold", "impound:allocate", "yard:read"] };

test("T-05C-05 Ficha: o histórico que falha na atualização automática não apaga o formulário nem os eventos lidos", async () => {
  let quebrado = false;
  const base = ficha(() => ({ body: { data: detalhe({ status: "JUDICIAL_HOLD", statusLabel: "Bloqueio judicial" }) } }));
  servidor((call) => call.path !== `/impound-processes/${ID}/events` ? base(call) : quebrado ? recusa(500) : { body: { items: [bloqueio] } });
  const tela = await montar(OPERADOR);
  assert.match(tela.text(), /Bloqueio registrado/);
  await tela.change(porId(tela, "ato-levantar-motivo"), { value: "Ordem revogada pelo juízo" });
  await tela.change(porId(tela, "ato-levantar-documento"), { value: "Ofício 12/2026" });
  quebrado = true;
  await tela.background();
  assert.equal(propsOf(porId(tela, "ato-levantar-motivo")!).value, "Ordem revogada pelo juízo");
  assert.equal(propsOf(porId(tela, "ato-levantar-documento")!).value, "Ofício 12/2026");
  assert.match(tela.text(), /Bloqueio registrado/, "o histórico já lido fica");
  assert.match(tela.text(), /Não foi possível atualizar o histórico/);
  assert.doesNotMatch(tela.text(), /Nenhum evento de custódia/);
  quebrado = false;
  await tela.press(tela.button("Ler o histórico de novo"), "Ler o histórico de novo");
  assert.doesNotMatch(tela.text(), /Não foi possível atualizar o histórico/, "o aviso sai quando a leitura volta");
  assert.equal(propsOf(porId(tela, "ato-levantar-motivo")!).value, "Ordem revogada pelo juízo");
  await tela.unmount();
});

test("T-05C-05 Ficha: histórico que nunca foi lido aparece como falha, não como vazio", async () => {
  const base = ficha(() => ({ body: { data: detalhe() } }));
  servidor((call) => (call.path === `/impound-processes/${ID}/events` ? recusa(500) : base(call)));
  const tela = await montar(OPERADOR);
  assert.match(tela.text(), /Não foi possível carregar o histórico/);
  assert.doesNotMatch(tela.text(), /Nenhum evento de custódia/);
  await tela.unmount();
});

test("T-05C-05 Ficha: a leitura da vaga que falha não vira \"sem vaga\" nem oferece alocar outra", async () => {
  let ocupacao: Reply = recusa(500);
  let patio = "yard-1";
  const base = ficha(() => ({ body: { data: detalhe({ yardId: patio }) } }));
  servidor((call) => (/^\/yards\/[^/]+\/occupancy$/.test(call.path) ? ocupacao : call.path === "/yards" ? YARDS : base(call)));
  const tela = await montar(OPERADOR);
  assert.ok(calls.some((call) => call.path === "/yards/yard-1/occupancy"));
  assert.doesNotMatch(tela.text(), /Sem vaga alocada/);
  assert.match(tela.text(), /Não foi possível ler a vaga/);
  assert.equal(tela.button("Alocar vaga"), undefined);
  ocupacao = vagas("A-01");
  await tela.background();
  assert.match(tela.text(), /Vaga A-01/);
  ocupacao = recusa(500);
  await tela.background();
  assert.match(tela.text(), /Vaga A-01/, "a vaga já lida fica");
  ocupacao = { body: { items: [], pagination: { limit: 200, offset: 0, total: 0 } } };
  await tela.background();
  assert.match(tela.text(), /Sem vaga alocada/, "vazio confirmado pelo servidor");
  assert.ok(tela.button("Alocar vaga"));
  ocupacao = vagas("A-01");
  await tela.background();
  patio = "yard-2";
  ocupacao = recusa(500);
  await tela.background();
  assert.doesNotMatch(tela.text(), /Vaga A-01/, "a vaga do pátio anterior não vale no novo");
  await tela.unmount();
});

test("T-05C-06 impresso do dossiê: as seções saem na ordem do documento, com os campos do processo", () => {
  const html = renderToStaticMarkup(h(DossiePrintDocument, {
    process: detalhe() as never, issuedAt: "2026-12-28T14:30:00.000Z", orgName: "Organização de Teste", yardName: "Pátio Central", currentSpot: { code: "A-01" } as never, inspection: null, verify: null,
    events: [], statement: null, canReadChecklist: false, checklistRuns: [], historyItems: [],
  } as never));
  let anterior = -1;
  for (const rotulo of ["Organização de Teste", "Dossiê do veículo · ABC1D23", "Identificação e origem", "Vistoria de recepção", "Integridade do registro", "Linha do tempo da custódia", "Histórico de custódias", "Guia de débitos"]) {
    const posicao = html.indexOf(rotulo);
    assert.ok(posicao > anterior, `${rotulo} na ordem`);
    anterior = posicao;
  }
  for (const campo of ["Fiat", "Strada", "Departamento de Trânsito", "Pátio Central", "Vaga A-01"]) assert.ok(html.includes(campo), campo);
});

test("T-05C-06 etiqueta QR: a folha tem o QR e, abaixo, a placa; nada mais", async () => {
  (dom.win as unknown as { print: () => void }).print = () => undefined;
  servidor((call) => (call.path === `/impound-processes/${ID}/qr-label` ? { body: { data: { code: "v1.codigo.assinatura" } } } : null));
  const tela = await montar({ page: () => h(QrLabelPrintAction, { processId: ID, plate: "ABC1D23" }), route: "/", permissions: ["impound:read"] });
  await tela.press(all(tela.main(), (el) => el.getAttribute("data-acao") === "imprimir-qr")[0], "Imprimir etiqueta");
  const folha = all(dom.doc.body, (el) => el.getAttribute("class") === "etiqueta-print")[0]!;
  assert.ok(folha, "a folha existe");
  assert.match(text(folha), /^ABC-?1D23$/);
  const ordem = all(folha, () => true);
  assert.ok(ordem.findIndex((el) => el.localName === "svg" || el.localName === "img" || el.localName === "canvas") < ordem.findIndex((el) => /ABC/.test(text(el)) && el.childNodes.length === 1 && el !== folha), "QR antes da placa");
  await tela.unmount();
});

// Termo técnico na linha do tempo: o bloqueio saía como "Action: HOLD". Campo e código que ninguém traduziu ficam de fora.
test("T-05C-07 Linha do tempo: bloqueio, levantamento, troca de pátio e código novo saem em português ou não saem", async () => {
  const evento = (seq: number, typeLabel: string, payload: Record<string, unknown>) => ({ ...bloqueio, id: `ev-${seq}`, seq, typeLabel, payload });
  const base = ficha(() => ({ body: { data: detalhe() } }));
  servidor((call) => call.path !== `/impound-processes/${ID}/events` ? base(call) : { body: { items: [
    evento(1, "Mudança de estado", { action: "HOLD", holdId: "h-1", from: "ACTIVE_CUSTODY", to: "JUDICIAL_HOLD" }),
    evento(2, "Mudança de estado", { action: "HOLD_RELEASE", holdId: "h-1", from: "JUDICIAL_HOLD", to: "ACTIVE_CUSTODY", documentReference: "Ofício 12/2026" }),
    evento(3, "Transferência de pátio", { phase: "received", fromYardId: "yard-1" }),
    evento(4, "Acúmulo de diária", { chargeId: "c-1", kind: "DAILY", periodSeq: 3, refDate: "2026-10-05", totalAmount: "1234.50", currency: "BRL" }),
    evento(5, "Ajuste", { reason: "motivo_que_ninguem_traduziu", campoNovo: "VALOR_NOVO", source_system: "origem-x" }),
    evento(6, "Notificação", { event: "issued", kind: "OWNER_INITIAL", channel: "IN_PERSON", status: "ISSUED" }),
  ] } });
  const tela = await montar(OPERADOR);
  const texto = tela.text();
  for (const esperado of [/Ato: Bloqueio registrado/, /De: Custódia ativa/, /Para: Bloqueio judicial/, /Ato: Bloqueio levantado/, /Documento: Ofício 12\/2026/, /Etapa: Chegada confirmada/, /Registro: Diária/, /Referência: 05\/10\/2026/, /Valor total: R\$\s1\.234,50/, /Ocorrência: Notificação emitida/, /Canal: Pessoalmente/]) assert.match(texto, esperado);
  assert.doesNotMatch(texto, /\bAction\b|\bHOLD|holdId|Hold Id|Phase|received|Yard Id|chargeId|Charge Id|\bBRL\b|Total Amount|ninguem|Campo Novo|VALOR_NOVO|origem-x|Source|issued|IN_PERSON|\bhash\b/);
  await tela.unmount();
});

test("T-05C-08 Ficha: vaga que não se leu agora aparece como a última conhecida, com mover e liberar travados até ler de novo", async () => {
  let ocupacao: Reply = vagas("A-01");
  const base = ficha(() => ({ body: { data: detalhe({ yardId: "yard-1" }) } }));
  servidor((call) => (/^\/yards\/[^/]+\/occupancy$/.test(call.path) ? ocupacao : call.path === "/yards" ? YARDS : base(call)));
  const tela = await montar(OPERADOR);
  const travado = (label: string) => propsOf(tela.button(label)!).disabled === true;
  assert.deepEqual([travado("Mover vaga"), travado("Liberar vaga")], [false, false]);
  await tela.press(tela.button("Liberar vaga"), "Liberar vaga");
  assert.equal(tela.dialogs().length, 1);
  ocupacao = recusa(500);
  await tela.background();
  assert.match(tela.text(), /Vaga A-01 na última leitura; não foi possível conferir agora/);
  assert.deepEqual([travado("Mover vaga"), travado("Liberar vaga")], [true, true]);
  assert.equal(tela.dialogs().length, 0, "a janela aberta também não grava sobre uma vaga não conferida");
  ocupacao = vagas("A-02");
  await tela.background();
  assert.deepEqual([travado("Mover vaga"), travado("Liberar vaga")], [false, false]);
  assert.match(tela.text(), /Vaga A-02/);
  assert.doesNotMatch(tela.text(), /na última leitura/);
  await tela.unmount();
});

test("T-05C-08 Ficha: sem o histórico, transição, bloqueio e saída ficam travados, e o digitado não se perde", async () => {
  let quebrado = false;
  const base = ficha(() => ({ body: { data: detalhe({ status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa" }) } }));
  servidor((call) => call.path !== `/impound-processes/${ID}/events` ? base(call) : quebrado ? recusa(500) : { body: { items: [] } });
  const tela = await montar({ ...OPERADOR, permissions: [...OPERADOR.permissions, "impound:transition", "impound:void"] });
  const painel = () => all(tela.main(), (el) => el.getAttribute("data-painel") === "atos-do-processo")[0]!;
  await tela.change(porId(tela, "ato-bloqueio-fundamento"), { value: "Ordem da 1ª Vara" });
  await tela.change(porId(tela, "ato-anular-motivo"), { value: "Aberto por engano" });
  await tela.change(porId(tela, "fsm-reason-JUDICIAL_HOLD"), { value: "Ofício 12" });
  const travados = () => ["Bloquear processo", "Anular processo"].map((label) => propsOf(all(painel(), (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0]!).disabled);
  const fsm = () => all(all(tela.main(), (el) => el.getAttribute("id") === "receber-veiculo")[0]!, (el) => el.localName === "button" && el.getAttribute("aria-label") !== null).map((el) => propsOf(el).disabled);
  assert.deepEqual(travados(), [false, false]);
  const antes = fsm();
  assert.ok(antes.length > 0 && antes.includes(false), "há transição habilitada antes da falha");
  quebrado = true;
  await tela.background();
  assert.deepEqual(travados(), [true, true]);
  assert.ok(fsm().length === antes.length && fsm().every((value) => value === true), "nenhuma transição passa sem o histórico");
  assert.match(tela.text(), /Ações travadas/);
  assert.equal(propsOf(porId(tela, "ato-bloqueio-fundamento")!).value, "Ordem da 1ª Vara");
  quebrado = false;
  await tela.press(tela.button("Ler de novo para liberar as ações"), "Ler de novo");
  assert.deepEqual(travados(), [false, false]);
  assert.deepEqual(fsm(), antes);
  assert.doesNotMatch(tela.text(), /Ações travadas/);
  await tela.unmount();
});

test("T-05C-08 Ficha: a janela de saída já aberta trava o envio quando o histórico não se lê, sem perder o digitado", async () => {
  let quebrado = false;
  const base = ficha(() => ({ body: { data: detalhe({ status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa" }) } }));
  servidor((call) => call.path !== `/impound-processes/${ID}/events` ? base(call) : quebrado ? recusa(500) : { body: { items: [] } });
  const tela = await montar({ ...OPERADOR, permissions: [...OPERADOR.permissions, "impound:transition", "release:process", "release:approve"] });
  await tela.press(tela.button("Registrar saída"), "Registrar saída");
  const janela = () => tela.dialogs()[0]!;
  const enviar = () => all(janela(), (el) => el.getAttribute("data-acao") === "registrar-saida")[0]!;
  const motivo = () => all(janela(), (el) => el.localName === "textarea")[0]!;
  await tela.change(motivo(), { value: "Leva para a oficina" });
  assert.equal(propsOf(enviar()).disabled, false);
  quebrado = true;
  await tela.background();
  assert.equal(propsOf(enviar()).disabled, true);
  assert.match(text(janela()), /Ações travadas/);
  assert.equal(propsOf(motivo()).value, "Leva para a oficina");
  const antes = text(janela());
  const form = all(janela(), (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (ev: unknown) => void)(event(form)));
  await settle();
  assert.equal(text(janela()), antes, "Enter no formulário também não envia nem confere");
  assert.equal(calls.filter((call) => call.method === "POST").length, 0);
  quebrado = false;
  await tela.press(tela.button("Ler de novo para liberar as ações", janela()), "Ler de novo");
  assert.equal(propsOf(enviar()).disabled, false);
  assert.equal(propsOf(motivo()).value, "Leva para a oficina");
  await tela.unmount();
});
