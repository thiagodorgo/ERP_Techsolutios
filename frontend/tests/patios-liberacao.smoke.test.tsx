import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { GateLiberacaoChecklist } from "../src/modules/patios/release/components/GateLiberacaoChecklist";
import { ResumoLiberacao } from "../src/modules/patios/release/components/ResumoLiberacao";
import { QuitacaoPanel } from "../src/modules/patios/release/components/QuitacaoPanel";
import { ComprovanteLiberacao } from "../src/modules/patios/release/components/ComprovanteLiberacao";
import { AprovacaoAutoridade } from "../src/modules/patios/release/components/AprovacaoAutoridade";
import { DossieLiberacao } from "../src/modules/patios/release/components/DossieLiberacao";
import {
  deriveReleaseGate,
  transportModePending,
  filterReleasableProcesses,
  isAutomaticallyManagedReleaseCheck,
  isConsumeEnabled,
  pendingGateCount,
  releaseActionErrorMessage,
  resolveReleaseStage,
} from "../src/modules/patios/release/release.adapter";
import { ReleaseActionError, getReleaseTerm } from "../src/modules/patios/release/release.service";
import { saveRequirementAndReload } from "../src/modules/patios/release/components/LiberacaoPanel";
import type { ReleaseCheckDto, ReleaseDto } from "../src/modules/patios/release/release.types";
import type { ChargeStatementView } from "../src/modules/patios/charges/charges.types";
import type { ProcessDetail, ProcessListItem } from "../src/modules/patios/processes/processes.types";

// UUID interno (tenant_id/anexo) — §2.8/allowlist: NUNCA deve vazar no DOM (o documento/CPF de quem retira NÃO é
// UUID — é dado de domínio que SÓ o comprovante art. 24 exibe).
const INTERNAL_UUID = "550e8400-e29b-41d4-a716-446655440000";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function buildRelease(overrides: Partial<ReleaseDto> = {}): ReleaseDto {
  return {
    id: "rel-1",
    processId: "proc-1",
    kind: "STANDARD",
    kindLabel: "Restituição definitiva",
    status: "IN_PROGRESS",
    statusLabel: "Em andamento",
    authorityApprovedBy: null,
    authorityApprovedAt: null,
    authorityReference: null,
    authorityNote: null,
    recipientName: null,
    recipientDocument: null,
    recipientRelationship: null,
    recipientRelationshipLabel: null,
    releasedAt: null,
    repairDeadline: null,
    repairOverdue: false,
    settledTotal: null,
    createdBy: null,
    updatedBy: null,
    createdAt: "2026-07-27T10:00:00.000Z",
    updatedAt: "2026-07-27T10:00:00.000Z",
    version: "rel-1:1",
    ...overrides,
  };
}

function buildCheck(overrides: Partial<ReleaseCheckDto> = {}): ReleaseCheckDto {
  return {
    id: "chk-1",
    releaseId: "rel-1",
    code: "DOC_OWNER",
    label: "Documento do proprietário",
    required: true,
    satisfied: true,
    note: null,
    attachmentId: null,
    checkedBy: null,
    checkedAt: null,
    createdAt: "2026-07-27T10:00:00.000Z",
    updatedAt: "2026-07-27T10:00:00.000Z",
    ...overrides,
  };
}

function buildStatement(overrides: Partial<ChargeStatementView> = {}): ChargeStatementView {
  return {
    processId: "proc-1",
    currency: "BRL",
    lines: [
      { id: "l-removal", kind: "REMOVAL", kindLabel: "Remoção", periodSeq: null, refDate: null, description: "Remoção", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: null, settledAt: null },
    ],
    subtotals: [{ kind: "REMOVAL", kindLabel: "Remoção", total: "150.00" }],
    total: "150.00",
    paidTotal: "0.00",
    balance: "150.00",
    cap: null,
    asOf: "2026-07-27T12:00:00.000Z",
    reconciliationPending: false,
    overAccruedDailies: 0,
    ...overrides,
  };
}

// Liberação "pronta": quem retira + autoridade + settled + reconciliada + checklist obrigatório atendido.
function readyRelease(): ReleaseDto {
  return buildRelease({
    recipientName: "João da Silva",
    recipientDocument: "123.456.789-00",
    recipientRelationship: "OWNER",
    recipientRelationshipLabel: "Proprietário",
    // B-LEG-M01-06b — o servidor passou a exigir telefone e rua de quem retira na restituição definitiva.
    recipientPhone: "(81) 90000-0000",
    recipientStreet: "Rua Exemplo",
    authorityApprovedAt: "2026-07-27T11:00:00.000Z",
    authorityReference: "Ofício 4521/2026",
  });
}

function settledStatement(): ChargeStatementView {
  return buildStatement({
    lines: [
      { id: "l-removal", kind: "REMOVAL", kindLabel: "Remoção", periodSeq: null, refDate: null, description: "Remoção", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: null, settledAt: "2026-07-27T11:30:00.000Z" },
    ],
  });
}

// ── (1) Predicado PURO do gate: o botão só habilita com as 5 pré-condições satisfeitas ───────────────────────
test("gate I5: isConsumeEnabled só é true com todas as pré-condições satisfeitas (espelho de guardReleaseGate)", () => {
  const ready = deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement());
  assert.equal(ready.length, 7); // inclui a cobrança lançada, também exigida pelo servidor.
  assert.equal(isConsumeEnabled(ready), true);

  // Cada pré-condição, quebrada isoladamente, DESABILITA a consumação.
  assert.equal(isConsumeEnabled(deriveReleaseGate(readyRelease(), [buildCheck({ satisfied: false })], settledStatement())), false, "checklist obrigatório pendente");
  assert.equal(isConsumeEnabled(deriveReleaseGate(buildRelease({ ...readyRelease(), authorityApprovedAt: null }), [buildCheck()], settledStatement())), false, "autoridade ausente");
  assert.equal(isConsumeEnabled(deriveReleaseGate(buildRelease({ ...readyRelease(), recipientName: null }), [buildCheck()], settledStatement())), false, "quem retira ausente");
  assert.equal(isConsumeEnabled(deriveReleaseGate(buildRelease({ ...readyRelease(), recipientStreet: null }), [buildCheck()], settledStatement())), false, "rua ausente");
  assert.equal(isConsumeEnabled(deriveReleaseGate(readyRelease(), [buildCheck()], buildStatement())), false, "débitos em aberto");
  assert.equal(isConsumeEnabled(deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement().reconciliationPending ? settledStatement() : { ...settledStatement(), reconciliationPending: true })), false, "reconciliação pendente");
  // Sem a guia de débitos (statement null) a UI NÃO afirma que os débitos estão quitados → mantém desabilitado.
  assert.equal(isConsumeEnabled(deriveReleaseGate(readyRelease(), [buildCheck()], null)), false, "guia indisponível");
});

test("gate: a ordem das pré-condições espelha guardReleaseGate (reconciliação→cobrança→débitos→checklist→autoridade→quem retira→contato)", () => {
  const gate = deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement());
  assert.deepEqual(
    gate.map((precondition) => precondition.key),
    ["reconciliation_pending", "no_charges_posted", "debts_unsettled", "requirement_unmet", "authority_missing", "recipient_missing", "recipient_contact_missing"],
  );
});

test("GateLiberacaoChecklist: botão 'Concluir liberação' nasce DESABILITADO com pendência; checklist visual mostra o que falta", () => {
  const pending = deriveReleaseGate(buildRelease({ ...readyRelease(), recipientName: null }), [buildCheck()], settledStatement());
  const html = renderToString(<GateLiberacaoChecklist preconditions={pending} canConsume busy={false} error={null} onConsume={() => {}} />);
  assert.match(html, /Concluir liberação/);
  assert.match(html, /disabled/);
  assert.match(html, /Pendente/); // pelo menos uma pré-condição pendente (quem retira)
  assert.match(html, /Quem retira identificado/);
  assert.match(html, /pré-condição pendente|pré-condições pendentes/);

  const ready = renderToString(<GateLiberacaoChecklist preconditions={deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement())} canConsume busy={false} error={null} onConsume={() => {}} />);
  assert.match(ready, /Todas as pré-condições estão satisfeitas/);
  assert.doesNotMatch(ready, /disabled/);
});

test("gate: só o ato dado pela autoridade no portal é chamado de autorização da autoridade", () => {
  const label = (release: Parameters<typeof deriveReleaseGate>[0]) =>
    deriveReleaseGate(release, [buildCheck()], settledStatement()).find((precondition) => precondition.key === "authority_missing")!;
  const undone = label(buildRelease({ ...readyRelease(), authorityApprovedAt: null, approvalUndo: null }));
  assert.equal(undone.label, "Autorização da saída");
  assert.equal(undone.detail, "Registre a autorização da saída.");
  const internal = label(buildRelease({ ...readyRelease(), approvalUndo: { allowed: false } }));
  assert.equal(internal.label, "Autorização da saída");
  assert.equal(internal.detail, "Autorização registrada.");
  const portal = label(buildRelease({ ...readyRelease(), approvalUndo: null }));
  assert.equal(portal.label, "Autorização da autoridade");
  assert.match(releaseActionErrorMessage("release_authority_missing", 409), /autorização da saída/);
});

// ── (2) Mapa reason→PT-BR: cobre os 5 do consume + repair_deadline_invalid + release_already_in_progress ──────
test("reason→PT-BR: os 5 reasons do gate + repair_deadline_invalid + release_already_in_progress são DISTINTOS e não caem no genérico", () => {
  const generic = releaseActionErrorMessage("qualquer_reason_desconhecido", 409);
  const reasons = [
    "release_reconciliation_pending",
    "release_debts_unsettled",
    "release_requirement_unmet",
    "release_authority_missing",
    "release_recipient_missing",
    "repair_deadline_invalid",
    "release_already_in_progress",
  ];
  const messages = reasons.map((reason) => releaseActionErrorMessage(reason, 409));
  for (const message of messages) {
    assert.notEqual(message, generic, "cada reason específico tem mensagem própria (não genérica)");
    assert.doesNotMatch(message, /\btenant\b/i);
    assert.doesNotMatch(message, /pol[íi]cia/i);
  }
  // Todas distintas entre si (nenhuma colisão de tradução).
  assert.equal(new Set(messages).size, reasons.length);
  // Conteúdo-âncora de alguns (fidelidade dos 5 reasons).
  assert.match(releaseActionErrorMessage("release_debts_unsettled"), /quita[çc][ãa]o/i);
  assert.match(releaseActionErrorMessage("release_recipient_missing"), /quem retira/i);
  assert.match(releaseActionErrorMessage("repair_deadline_invalid"), /60 dias/);
  // Fallback por status (sessão/permissão) quando o reason é ausente.
  assert.match(releaseActionErrorMessage(null, 403), /sem permiss[ãa]o/i);
});

test("PEND-725-1: requisitos derivados de documentos são somente leitura; requisito manual mantém checkbox", () => {
  const checks = [
    buildCheck({ id: "auto-ok", code: "OWNERSHIP_PROOF", label: "Prova de propriedade", satisfied: true, note: "CRLV válido anexado." }),
    buildCheck({ id: "auto-pending", code: "JUDICIAL_RELEASE", label: "Autorização judicial", satisfied: false, note: "Mandado judicial ainda não anexado." }),
    // Procuração é só evidência de OWNER_ID: ter attachmentId NÃO transforma o requisito manual em automático.
    buildCheck({ id: "manual", code: "OWNER_ID", label: "Identificação de quem retira", satisfied: false, attachmentId: INTERNAL_UUID }),
  ];

  assert.equal(isAutomaticallyManagedReleaseCheck(checks[0]), true);
  assert.equal(isAutomaticallyManagedReleaseCheck(checks[1]), true);
  assert.equal(isAutomaticallyManagedReleaseCheck(checks[2]), false);

  const html = renderToString(
    <DossieLiberacao release={buildRelease()} checks={checks} canProcess busy={false} error={null} onRecipient={async () => ({ saved: true })} onCheck={() => undefined} />,
  );
  const rows = html.split('role="listitem"').slice(1);
  assert.equal(rows.length, 3);
  assert.doesNotMatch(rows[0], /type="checkbox"/);
  assert.match(rows[0], /Atualizado automaticamente/);
  assert.match(rows[0], /CRLV válido anexado/);
  assert.doesNotMatch(rows[1], /type="checkbox"/);
  assert.match(rows[1], /Mandado judicial ainda não anexado/);
  assert.match(rows[2], /type="checkbox"/);
  assert.doesNotMatch(html, new RegExp(INTERNAL_UUID));
});

test("PEND-725-1: 422 requirement_automatic vira PT-BR, marca somente leitura e relê o servidor", async () => {
  const events: string[] = [];
  const result = await saveRequirementAndReload({
    code: "AUTOMATIC_FUTURE_CODE",
    satisfied: true,
    save: async () => {
      events.push("save");
      throw new ReleaseActionError(422, "requirement_automatic");
    },
    applyCheck: () => events.push("apply"),
    reload: async () => {
      events.push("reload");
    },
  });

  assert.deepEqual(events, ["save", "reload"]);
  assert.equal(result.automatic, true);
  assert.match(result.error ?? "", /documentos da custódia/i);
  assert.doesNotMatch(result.error ?? "", /requirement_automatic|cannot be changed/i);
});

// ── (3) Honestidade de dinheiro: exibe settledTotal/total sem afirmar "quitado" com débito em aberto ─────────
test("QuitacaoPanel: com débito em aberto exibe o Total apurado, mas NÃO afirma que foi quitado", () => {
  const html = renderToString(<QuitacaoPanel statement={buildStatement()} settleResult={null} canSettle busy={false} onSettle={() => {}} />);
  assert.match(html, /Total devido/); // sem reconciliação pendente → "Total devido"
  assert.match(html, /R\$/);
  assert.match(html, /150,00/);
  assert.match(html, /Registrar quitação/);
  // Honestidade: nada de "quitação registrada"/"total quitado" antes de existir um resultado de settle.
  assert.doesNotMatch(html, /Quitação registrada/);
  assert.doesNotMatch(html, /Recebido nesta quitação/);
});

test("QuitacaoPanel: sob reconciliação pendente o total é 'apurado' (memória de cálculo), não 'devido'", () => {
  const html = renderToString(<QuitacaoPanel statement={buildStatement({ reconciliationPending: true, overAccruedDailies: 2 })} settleResult={null} canSettle busy={false} onSettle={() => {}} />);
  assert.match(html, /Total apurado \(memória de cálculo\)/);
  assert.doesNotMatch(html, /Total devido/);
});

test("QuitacaoPanel: após o settle exibe o valor DESTE ato, o total do veículo à parte e o estornoCount do backend (BRL, sem float cru)", () => {
  const html = renderToString(
    <QuitacaoPanel
      statement={settledStatement()}
      settleResult={{ settledTotal: "150.00", settledCount: 3, estornoCount: 2, chargeIds: ["c1"], titleId: null, settlementId: null, accountId: null, paidOn: null, amount: "40.00", chargeCount: 1, replayed: false }}
      canSettle
      busy={false}
      onSettle={() => {}}
    />,
  );
  assert.match(html, /Quitação registrada/);
  assert.match(html, /Recebido nesta quitação<\/span><span>R\$\u00a040,00/);
  assert.match(html, /1 encargo</);
  assert.match(html, /Total pago neste veículo, com esta quitação: R\$\u00a0150,00/);
  assert.match(html, /2 estornos de reconciliação lançados/);
});

// ── (4) Estados: empty / denied / error ──────────────────────────────────────────────────────────────────────
test("estados: acesso-negado (sem permissão) esconde os botões de escrita; error → Alert", () => {
  // Gate sem impound:transition → somente leitura (sem botão de consumir).
  const gateDenied = renderToString(<GateLiberacaoChecklist preconditions={deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement())} canConsume={false} busy={false} error={null} onConsume={() => {}} />);
  assert.match(gateDenied, /Somente leitura/);
  assert.doesNotMatch(gateDenied, /Concluir liberação/);

  // Quitação sem charging:settle → sem botão de quitar.
  const settleDenied = renderToString(<QuitacaoPanel statement={buildStatement()} settleResult={null} canSettle={false} busy={false} onSettle={() => {}} />);
  assert.match(settleDenied, /não tem permissão para registrar a quitação/);
  assert.doesNotMatch(settleDenied, /Registrar quitação/);

  // Quitação sem guia (empty honesto).
  const noStatement = renderToString(<QuitacaoPanel statement={null} settleResult={null} canSettle busy={false} onSettle={() => {}} />);
  assert.match(noStatement, /Guia de débitos indisponível/);

  // Error → Alert de falha.
  const gateError = renderToString(<GateLiberacaoChecklist preconditions={deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement())} canConsume busy={false} error="Falhou" onConsume={() => {}} />);
  assert.match(gateError, /Não foi possível concluir a liberação/);
});

test("Quem retira e como sai: sem a forma de saída o cartão não diz Completo", () => {
  const card = (transportInformed: boolean) =>
    renderToString(<ResumoLiberacao preconditions={[...deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement()), ...(transportInformed ? [] : transportModePending(readyRelease()))]} onlyPending={false} onTogglePending={() => {}} onGoTo={() => {}} />);
  assert.match(card(true), /Quem retira e como sai: completo/);
  assert.match(card(false), /Quem retira e como sai: incompleto/);
  assert.match(card(false), /falta: forma de saída/);
  assert.doesNotMatch(card(false), /nada faltando/);
});

test("valor que o perfil não vê: nem pendente, nem habilita a conclusão", () => {
  const gate = deriveReleaseGate(readyRelease(), [buildCheck()], null, "none", true);
  assert.equal(isConsumeEnabled(gate), false);
  const html = renderToString(<GateLiberacaoChecklist preconditions={gate} canConsume busy error={null} onConsume={() => {}} />);
  assert.match(html, /Valor não disponível para o seu perfil/);
  assert.doesNotMatch(html, /Pendente|pendentes|Concluindo|Todas as pré-condições/);
  const consuming = renderToString(<GateLiberacaoChecklist preconditions={gate} canConsume busy consuming error={null} onConsume={() => {}} />);
  assert.match(consuming, /Concluindo…/);
});

// ── §2.8 + white-label ───────────────────────────────────────────────────────────────────────────────────────
test("§2.8: documento/referência do ato renderizam SÓ no comprovante — no dossiê o resumo mostra só nome + relação", () => {
  const html = renderToString(
    <DossieLiberacao release={readyRelease()} checks={[buildCheck()]} canProcess busy={false} error={null} onRecipient={async () => ({ saved: true })} onCheck={() => {}} />,
  );
  assert.match(html, /João da Silva/);
  assert.match(html, /Proprietário/);
  // O documento (CPF) e a referência do ato NÃO aparecem fora do comprovante.
  assert.doesNotMatch(html, /123\.456\.789-00/);
  assert.doesNotMatch(html, /Ofício 4521\/2026/);
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
});

test("selo da autoridade mostra SÓ o instante do ato (nunca o id interno do aprovador nem a referência)", () => {
  const html = renderToString(<AprovacaoAutoridade release={readyRelease()} processId="proc-1" context={{}} canApprove canAttach busy={false} error={null} onAttached={async () => undefined} onApprove={() => {}} />);
  assert.match(html, /Autorização registrada/);
  assert.match(html, /Autorizada pela autoridade solicitante em/);
  assert.doesNotMatch(html, /Ofício 4521\/2026/); // referência do ato só no comprovante
  assert.doesNotMatch(html, /\btenant\b/i);
});

test("Comprovante art. 24: exibe entrada/saída/quem retira/kindLabel/settledTotal e documento+referência (única superfície §2.8); sem tenant_id cru", async () => {
  const process: ProcessDetail = {
    id: "proc-1",
    vehiclePlate: "ABC1D23",
    vehicleUnidentified: false,
    yardId: "yard-1",
    profileId: "prof-1",
    status: "RELEASED",
    statusLabel: "Liberado",
    enteredAt: "2026-07-20T08:00:00.000Z",
    frozenAt: "2026-07-27T10:00:00.000Z",
    originAuthority: "Autoridade solicitante municipal",
    custodySeqHead: 9,
    createdAt: "2026-07-20T08:00:00.000Z",
    vehicleChassis: null,
    vehicleRenavam: null,
    vehicleBrand: "Fiat",
    vehicleModel: "Uno",
    vehicleColor: null,
    vehicleYear: null,
    unidentifiedReason: null,
    originAgentName: null,
    authorityCaseNumber: null,
    incidentReportNumber: null,
    legalBasis: null,
    serviceOrderId: null,
    custodyHashHead: null,
    updatedAt: "2026-07-27T12:00:00.000Z",
  };
  const release = buildRelease({ ...readyRelease(), status: "COMPLETED", statusLabel: "Concluída", releasedAt: "2026-07-27T12:00:00.000Z", settledTotal: "150.00" });
  // B-LEG-IMPRESSOS-F2b — o comprovante imprime a folha do termo (rota do termo, F2a). O dublê de fetch responde a
  // rota do termo; o termo lido pelo serviço REAL entra por propriedade no documento renderizado no servidor.
  const termDto = {
    kind: "STANDARD",
    titleVariant: "DEFAULT",
    issuer: { legalName: "Remoção Exemplo Ltda", document: "99888777000199", configured: true },
    letterhead: { source: "YARD", branchId: null, hasLogo: false, address: "Rua Exemplo, 100 - Centro - Cidade Exemplo - SP", phone: "", email: "" },
    vehicle: { enteredDate: "20/07/2026", enteredTime: "05:00", origin: "Autoridade solicitante municipal", removalDocumentNumber: "", typeName: "", plate: "ABC1D23", brand: "Fiat", model: "Uno", color: "", chassis: "", renavam: "", ownerName: "", ownerDocument: "" },
    recipient: { name: "João da Silva", document: "123.456.789-00", documentKind: "CPF_CNPJ", phone: "" },
    yard: { addressLine: "Rua Exemplo, 100", neighborhood: "Centro", cityState: "Cidade Exemplo - SP", city: "Cidade Exemplo" },
    amount: { receivedTotal: "150.00", paidAt: "2026-07-27T11:30:00.000Z", releasedAt: "2026-07-27T12:00:00.000Z" },
    personalDataMasked: false,
  };
  const termCalls: string[] = [];
  const previousFetch = globalThis.fetch;
  // O cliente da API lê a sessão do armazenamento do navegador: um window mínimo só durante a leitura do termo.
  const g = globalThis as unknown as { window?: unknown };
  const previousWindow = g.window;
  g.window = { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, dispatchEvent: () => true };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    termCalls.push(String(input).replace(/^.*\/api\/v1/, ""));
    return new Response(JSON.stringify({ data: termDto }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const term = await getReleaseTerm({}, "proc-1").finally(() => {
    globalThis.fetch = previousFetch;
    if (previousWindow === undefined) delete g.window;
    else g.window = previousWindow;
  });
  assert.deepEqual(termCalls, ["/impound-processes/proc-1/release/term"]);
  assert.ok(term);
  const html = renderToString(<ComprovanteLiberacao release={release} process={process} onClose={() => {}} term={term} />);

  assert.match(html, /Comprovante de liberação/);
  assert.match(html, /Restituição definitiva/); // kindLabel
  assert.match(html, /ABC1D23/);
  assert.match(html, /Entrada:/); // rótulo do molde (#10)
  assert.match(html, /João da Silva/);
  // §2.8 — documento e referência do ato SÓ AQUI.
  assert.match(html, /123\.456\.789-00/);
  assert.match(html, /Ofício 4521\/2026/);
  assert.match(html, /150,00/); // settledTotal em BRL
  assert.match(html, /Valor Recebido: R\$ (?:<!-- -->)?150,00/); // #37 do molde
  // Nunca vaza tenant_id/UUID interno; nunca "tenant"/"polícia".
  assert.doesNotMatch(html, new RegExp(INTERNAL_UUID));
  assert.doesNotMatch(html, UUID_RE);
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
});

// ── (5) Fila filtra SÓ os liberáveis ─────────────────────────────────────────────────────────────────────────
test("fila: filterReleasableProcesses inclui só as liberações em andamento (e elegíveis quando pedido)", () => {
  const item = (id: string, status: ProcessListItem["status"]): ProcessListItem => ({
    id,
    vehiclePlate: id.toUpperCase(),
    vehicleUnidentified: false,
    yardId: null,
    profileId: "prof-1",
    status,
    statusLabel: status,
    enteredAt: "2026-07-20T08:00:00.000Z",
    frozenAt: null,
    originAuthority: "Autoridade",
    custodySeqHead: 1,
    createdAt: "2026-07-20T08:00:00.000Z",
  });
  const items = [
    item("a", "RELEASE_IN_PROGRESS"),
    item("b", "RELEASED_FOR_REPAIR"),
    item("c", "ACTIVE_CUSTODY"),
    item("d", "RELEASED"),
    item("e", "AUCTION_ELIGIBLE"),
    item("f", "CLOSED"),
    item("g", "RECEPTION"),
  ];

  // Padrão (em andamento): só RELEASE_IN_PROGRESS + RELEASED_FOR_REPAIR.
  assert.deepEqual(filterReleasableProcesses(items).map((process) => process.id), ["a", "b"]);
  // Com elegíveis: soma ACTIVE_CUSTODY (nunca RELEASED/leilão/encerrado/recepção).
  assert.deepEqual(filterReleasableProcesses(items, true).map((process) => process.id), ["a", "b", "c"]);
});

test("resolveReleaseStage (PURO): mapeia estado × liberação em curso para o estágio do painel", () => {
  assert.equal(resolveReleaseStage("ACTIVE_CUSTODY", null), "start");
  assert.equal(resolveReleaseStage("ACTIVE_CUSTODY", buildRelease({ kind: "FOR_REPAIR" })), "for_repair_prep");
  assert.equal(resolveReleaseStage("RELEASE_IN_PROGRESS", buildRelease()), "standard");
  assert.equal(resolveReleaseStage("RELEASED_FOR_REPAIR", buildRelease({ kind: "FOR_REPAIR" })), "for_repair_out");
  assert.equal(resolveReleaseStage("RELEASED", buildRelease()), "completed");
  assert.equal(resolveReleaseStage("RECEPTION", null), "unavailable");
});

// ── Demo ao investidor, 02/11 (reensaio-fluxo2) ────────────────────────────────────────────────────────────────
// Defeito 1: clicar um requisito não mostrava que gravou; o 2º clique DESFAZIA (servidor [não, não, não, sim] com a
// tela mostrando os 4 marcados). Defeito 2: depois de "Registrar encargo" a Guia de débitos seguia "Nenhum encargo
// registrado" (risco de lançar em dobro). Importes dinâmicos/namespace: sem o conserto, o caso fica VERMELHO por
// asserção, não por erro de módulo que derruba o arquivo inteiro.

test("demo 02/11 — defeito 1: requisito em gravação fica indisponível com 'Salvando…'; os outros seguem livres", () => {
  const checks = [
    buildCheck({ id: "chk-a", code: "DOC_OWNER", label: "Documento do proprietário", satisfied: false }),
    buildCheck({ id: "chk-b", code: "CRLV", label: "CRLV em dia", satisfied: false }),
  ];
  const props = {
    release: buildRelease(),
    checks,
    canProcess: true,
    busy: false,
    savingCodes: new Set(["DOC_OWNER"]),
    error: null,
    onRecipient: async () => ({ saved: true }),
    onCheck: () => undefined,
  };
  const html = renderToString(<DossieLiberacao {...props} />);
  const rows = html.split('role="listitem"').slice(1);
  assert.equal(rows.length, 2);
  // O que está gravando: indicador e checkbox desabilitado (o 2º clique não chega ao servidor).
  assert.match(rows[0], /Salvando…/);
  assert.match(rows[0], /<input[^>]*type="checkbox"[^>]*disabled=""/);
  // O vizinho continua clicável e sem indicador.
  assert.doesNotMatch(rows[1], /Salvando…/);
  assert.doesNotMatch(rows[1], /<input[^>]*type="checkbox"[^>]*disabled=""/);
});

test("demo 02/11 — defeito 1: a tela aplica o requisito como o SERVIDOR gravou e as pré-condições refletem na hora", async () => {
  const adapter: Record<string, unknown> = await import("../src/modules/patios/release/release.adapter");
  assert.equal(typeof adapter.adaptReleaseCheckResponse, "function", "falta ler a resposta do POST /release/checks");
  assert.equal(typeof adapter.mergeReleaseCheck, "function", "falta aplicar o estado gravado na lista");
  const adaptResponse = adapter.adaptReleaseCheckResponse as (response: unknown) => ReleaseCheckDto | null;
  const merge = adapter.mergeReleaseCheck as (checks: readonly ReleaseCheckDto[], saved: ReleaseCheckDto) => ReleaseCheckDto[];

  const release = buildRelease({ recipientName: "Carlos", authorityApprovedAt: "2026-11-02T21:00:00.000Z", authorityApprovedBy: "u-1" });
  const statement = buildStatement();
  let checks: ReleaseCheckDto[] = [
    buildCheck({ id: "chk-a", code: "DOC_OWNER", satisfied: false }),
    buildCheck({ id: "chk-b", code: "CRLV", label: "CRLV em dia", satisfied: true }),
  ];
  const requirements = (list: readonly ReleaseCheckDto[]) => deriveReleaseGate(release, list, statement).find((item) => /requisit/i.test(item.label));
  assert.equal(requirements(checks)?.satisfied, false);

  // O servidor respondeu ao 1º clique (contrato do backend: { data: check }) — a lista passa a mostrar "atendido".
  const saved = adaptResponse({ data: { id: "chk-a", releaseId: "rel-1", code: "DOC_OWNER", label: "DOC_OWNER", required: true, satisfied: true, note: null, attachmentId: null, checkedBy: "u-1", checkedAt: "2026-11-02T21:01:00.000Z", createdAt: "2026-11-02T21:00:00.000Z", updatedAt: "2026-11-02T21:01:00.000Z" } });
  assert.ok(saved);
  checks = merge(checks, saved);
  assert.equal(checks[0].satisfied, true);
  assert.equal(checks[0].label, "Documento do proprietário", "o rótulo da lista não é trocado pelo código");
  assert.equal(requirements(checks)?.satisfied, true, "as pré-condições refletem o estado gravado logo depois");

  // O próximo clique pede o OPOSTO do que o servidor gravou (marcado → desmarcar), nunca o do navegador.
  const html = renderToString(<DossieLiberacao release={release} checks={checks} canProcess busy={false} error={null} onRecipient={async () => ({ saved: true })} onCheck={() => undefined} />);
  assert.match(html.split('role="listitem"')[1], /<input[^>]*type="checkbox"[^>]*checked=""/);
});

test("demo 02/11 — defeitos 1 e 2: resposta de leitura antiga que chega depois não sobrescreve a mais nova", async () => {
  const mod: Record<string, unknown> = await import("../src/hooks/latestRequestGate").catch(() => ({}));
  assert.equal(typeof mod.createLatestRequestGate, "function", "falta a guarda de 'só a leitura mais nova vale'");
  const gate = (mod.createLatestRequestGate as () => { begin: () => number; isLatest: (t: number) => boolean; invalidate: () => void })();

  // Auto-refresh sai ANTES de gravar (t1) e volta DEPOIS da releitura pós-gravação (t2): só t2 pinta a tela.
  let shown = "antes";
  const t1 = gate.begin();
  const t2 = gate.begin();
  if (gate.isLatest(t2)) shown = "depois";
  if (gate.isLatest(t1)) shown = "antes";
  assert.equal(shown, "depois");

  // A resposta da gravação aplicada invalida toda leitura que já estava em voo.
  const t3 = gate.begin();
  gate.invalidate();
  assert.equal(gate.isLatest(t3), false);
});

test("demo 02/11 — defeito 2: depois de 'Registrar encargo' a Guia recarrega ANTES de o modal fechar (sem lançamento em dobro)", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  // O modal espera o onDone (a recarga da Guia) ainda em "Registrando…", com o botão desabilitado.
  const modal = read("../src/modules/patios/charges/components/LancamentoChargeModal.tsx");
  assert.match(modal, /await createCharge\(context, processId, \{ \.\.\.input, clientActionId \}\);[\s\S]*?await onDone\(\);/);
  assert.match(modal, /onDone: \(\) => void \| Promise<void>/);

  // As duas portas do dossiê (página e modal do pátio) recarregam a Guia e SÓ ENTÃO fecham o modal.
  for (const path of ["../src/modules/patios/processes/pages/ProcessoDossiePage.tsx", "../src/modules/patios/processes/components/VehicleDossieModal.tsx"]) {
    const source = read(path);
    const block = source.slice(source.indexOf("<LancamentoChargeModal"), source.indexOf("/>", source.indexOf("<LancamentoChargeModal")));
    assert.match(block, /onDone=\{async \(\) => \{[\s\S]*?await reloadStatement\(\);[\s\S]*?setChargeModalOpen\(false\);/, path);
  }

  // A Guia ignora leitura antiga que volta depois da recarga pós-lançamento.
  const hook = read("../src/modules/patios/charges/useStatement.ts");
  assert.match(hook, /if \(!gate\.isLatest\(ticket\)\) return;\s*setStatement\(next\);/);
});

test("B05-D02: guia vazia ou só com ajuste fica pendente e orienta lançar remoção pela ficha", () => {
  for (const lines of [[], [{ ...settledStatement().lines[0]!, kind: "ADJUSTMENT" as const }]]) {
    const gate = deriveReleaseGate(readyRelease(), [buildCheck()], buildStatement({ lines }));
    const charge = gate.find((item) => item.key === "no_charges_posted");
    assert.ok(charge, "A conferência deve incluir a cobrança lançada");
    assert.equal(charge.satisfied, false);
    assert.equal(isConsumeEnabled(gate), false);
    assert.equal(pendingGateCount(gate), 1);
    assert.equal(charge.detail, releaseActionErrorMessage("release_no_charges_posted"));
    assert.match(charge.detail, /Lance a remoção no quadro Remoção do veículo, nesta ficha/);
    assert.doesNotMatch(charge.detail, /isenção/);
    const html = renderToString(<GateLiberacaoChecklist preconditions={gate} canConsume busy={false} onConsume={() => {}} error={null} />);
    assert.match(html, /Cobrança lançada/);
    assert.match(html, /Pendente/);
    assert.match(html, /disabled/);
  }
});

test("B05-D02: cobrança quitada ou pagamento integral confirmado pelo servidor atende à linha", () => {
  assert.equal(isConsumeEnabled(deriveReleaseGate(readyRelease(), [buildCheck()], settledStatement())), true);
  const paid = { ...readyRelease(), legacyPaidInFull: true };
  const empty = buildStatement({ lines: [] });
  assert.equal(isConsumeEnabled(deriveReleaseGate(paid, [buildCheck()], empty)), true);
  assert.equal(isConsumeEnabled(deriveReleaseGate(paid, [buildCheck()], null)), false, "sem guia não afirma quitação");
  assert.equal(deriveReleaseGate({ ...readyRelease(), kind: "FOR_REPAIR" }, [], empty).some((item) => item.key === "no_charges_posted"), false, "reparo não cobra esta condição");
  const hidden = deriveReleaseGate(readyRelease(), [buildCheck()], null, "none", true).find((item) => item.key === "no_charges_posted");
  assert.equal(hidden?.hidden, true);
  assert.equal(hidden?.satisfied, false);
  assert.doesNotMatch(hidden?.detail ?? "", /Não há nenhuma cobrança/);
});
