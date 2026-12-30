import { matchesFiscalCard, type FiscalCard } from "../nfse-process-rows";
import { Info, Receipt, Send, ShieldAlert } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { DetailProp, KpiStatCard, StaleDataBanner, StatusPill } from "../../../../components/patterns";
import { Modal } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../../providers/PermissionProvider";
import {
  FISCAL_SERVICE_PENDING,
  FISCAL_SITUATION,
  ISSUE_CHECKING,
  ISSUE_NOT_CHECKED,
  ISSUE_PREVIOUS_UNCONFIRMED,
  ISSUE_YARD_CHANGED,
  RECIPIENT_LABEL,
  aboutList,
  canIssueNfse,
  canListFiscalDocuments,
  formatBrl,
  formatDateTime,
  isFiscalServicePending,
  isIssueConflict,
  isLegacyIntentUnknown,
  isUnknownActionOutcome,
  issueRefusalMessage,
  issueUnknownOutcome,
  newClientActionId,
} from "../fiscal-documents.labels";
import { getNfseProcessTotals, issueNfse, previewNfse } from "../fiscal-documents.service";
import { useServerRead } from "../../useServerRead";
import type { FiscalDocumentsPage, FiscalDocumentStatus, FiscalRecipientRole } from "../fiscal-documents.types";
import { buildNfseRows, countRows, type NfseChargeLine, type NfseRow } from "../nfse-process-rows";
import { useFiscalDocuments } from "../useFiscalDocuments";
import { isPrintable } from "../nfse-print";
import { useNfsePreviews, type PendingFiscalService } from "../useNfsePreviews";
import { useNfsePrint } from "../useNfsePrint";
import { FiscalServiceNotice, FiscalServiceShortcut } from "./FiscalServiceNotice";
import { NfseIssueForm, NfseIssueResults, acceptedText, type NfseIssueOutcome } from "./NfseIssueForm";
import { NfsePrintAction } from "./NfsePrintAction";

// B-NFSE-TELA (F3) — o painel "Notas fiscais de serviço" da ficha do processo, logo depois da Liberação (referência
// `screen-refs/nfse-3opcoes.reference.html`; tela-modelo `ProcessoDossiePage`/`LiberacaoPanel`). Uma linha por serviço
// da guia, com a nota que o servidor tem para ele (`GET /fiscal/documents?processId=…`, sob o escopo de pátio do ator);
// clicar na linha abre o detalhe embaixo, um por vez. O painel segue a aparência da FICHA (A, B ou C): A = lista e janela
// de um serviço, como o sistema anterior; B = indicadores do processo, andamento e emissão em passos; C = emissão dentro
// da ficha. Emitir exige as duas chaves da rota (`fiscal_documents:issue` + `screen:patios:processo:nfse`): sem elas o
// botão não aparece e a frase diz quem emite. Estados §7: carregando, erro, acesso não permitido, vazio e desatualizado.

export type NfseAppearance = "A" | "B" | "C";

export const NFSE_PANEL_ANCHOR = "notas-fiscais";

function Pill({ row, pending = null }: { readonly row: NfseRow; readonly pending?: PendingFiscalService | null }) {
  if (pending) return <StatusPill sm label="Falta serviço fiscal" bg="color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" fg="var(--color-status-warning)" />;
  const tone = FISCAL_SITUATION[row.situation];
  return <StatusPill sm label={tone.label} bg={tone.bg} fg={tone.fg} />;
}

/** Troca "conferindo…" pelo que o servidor mostra; os resultados já conhecidos ficam como estão. */
function settleOutcomes(outcomes: readonly NfseIssueOutcome[], page: FiscalDocumentsPage | null): readonly NfseIssueOutcome[] {
  return outcomes.map((outcome) => {
    if (!outcome.followUp) return { ...outcome, text: aboutList(outcome.text, page !== null) };
    const { before } = outcome.followUp;
    const latest = page?.items.find((document) => document.chargeId === outcome.chargeId) ?? null;
    if (outcome.unsent && (latest === null || latest.id === before)) return outcome;
    const { ok, text, followUp } = issueUnknownOutcome(page, outcome.chargeId, before);
    return { ...outcome, ok, text, followUp: followUp ? { ...outcome.followUp, kind: followUp } : undefined };
  });
}

export function NfseProcessPanel({
  processId,
  yardId = null,
  released,
  lines,
  appearance,
}: {
  readonly processId: string;
  /** O pátio do processo: trocou, a prévia anterior não vale mais. */
  readonly yardId?: string | null;
  readonly released: boolean;
  /** As linhas da guia de débitos (`null` = o perfil não lê a guia, ou ela ainda não chegou). */
  readonly lines: readonly NfseChargeLine[] | null;
  readonly appearance: NfseAppearance;
}) {
  const { can } = usePermissions();
  const perms = useMemo(() => ({ has: can }), [can]);
  const canRead = canListFiscalDocuments(perms);
  const canIssue = canIssueNfse(perms);
  const query = useMemo(() => ({ page: 1, pageSize: 100, processId }), [processId]);
  const list = useFiscalDocuments(query, { enabled: canRead });
  useAutoRefresh(async (background) => {
    await list.refresh(background);
  }, { enabled: canRead });

  const documents = list.data?.items ?? [];
  // Antes da liberação, sem nenhuma nota, o painel mostra o vazio honesto ("Nenhuma nota ainda"), não uma lista de espera.
  const rows = useMemo(() => (released || documents.length > 0 ? buildNfseRows(lines, documents, released) : []), [lines, documents, released]);
  const [card, setCard] = useState<FiscalCard | null>(null);
  const activeCard = list.data && canRead && !list.forbidden ? card : null;
  const visibleRows = rows.filter((row) => matchesFiscalCard(row.situation, activeCard));
  const counts = countRows(rows);
  const issuable = rows.filter((row) => row.issuable);
  // B-LEG-M07-02 (02c) — "N serviços com nota · R$ X de R$ Y quitados": somado no SERVIDOR; relê quando as notas mudam.
  const totals = useServerRead(
    JSON.stringify([list.context.tenantId ?? null, processId, documents.map((document) => `${document.id}:${document.status}`)]),
    () => getNfseProcessTotals(list.context, processId),
    canRead && released && list.data !== null,
  ).data;

  const [openKey, setOpenKey] = useState<string | null>(null);

  function selectCard(next: FiscalCard | null) {
    setOpenKey(null);
    setCard(activeCard === next ? null : next);
  }

  // `reissue`: a janela de "Emitir de novo" de UMA nota cancelada (EM-NFSE-F5-REEMISSAO). Nota cancelada nunca entra no
  // lote: ela só é emitida de novo por este gesto, na própria linha, uma por vez.
  const [dialog, setDialog] = useState<{ readonly chargeIds: readonly string[]; readonly reissue?: boolean } | null>(null);
  // O estado do LOTE (janela A/B e formulário "Próximo passo" da C) e o da REEMISSÃO são separados: abrir ou enviar um
  // não apaga as chaves, o "enviando" nem o resultado do outro.
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<readonly NfseIssueOutcome[] | null>(null);
  const [reissueBusy, setReissueBusy] = useState(false);
  const [reissueOutcomes, setReissueOutcomes] = useState<readonly NfseIssueOutcome[] | null>(null);
  // Uma chave por serviço, papel e nota que o serviço tinha quando o pedido saiu: repetir depois de uma queda de rede, até
  // fechando e abrindo a janela, reusa a chave e o servidor não duplica. Quando a nota do serviço muda, a chave também muda.
  const keys = useRef(new Map<string, string>());
  const reissueKeys = useRef(new Map<string, string>());
  const inflight = useRef({ batch: false, reissue: false });
  const rowsNow = useRef<readonly NfseRow[]>([]);
  rowsNow.current = rows;

  const context = list.context;
  const scopeKey = JSON.stringify([context.tenantId ?? null, processId, yardId]);
  const scopeNow = useRef(scopeKey);
  scopeNow.current = scopeKey;
  // F19 — o aviso antes de emitir. O gesto "Emitir de novo" tem prévia própria: o servidor o avalia como reemissão.
  const previews = useNfsePreviews({ context, processId, yardId, chargeIds: issuable.map((row) => row.chargeId), lines, enabled: canRead && canIssue && list.data !== null });
  const reissueId = dialog?.reissue ? dialog.chargeIds[0]! : (rows.find((row) => row.chargeId === openKey && row.reissuable)?.chargeId ?? null);
  const reissuePreview = useNfsePreviews({ context, processId, yardId, chargeIds: reissueId ? [reissueId] : [], lines, reissue: true, enabled: canRead && canIssue && list.data !== null });
  const previewOf = (row: NfseRow) => (row.reissuable ? reissuePreview : previews);
  const pendingOf = (row: NfseRow) => (row.issuable || row.reissuable ? previewOf(row).pendingOf(row.chargeId) : null);
  const refresh = list.refresh;
  const reread = useCallback(() => refresh(true), [refresh]);
  const print = useNfsePrint(context, reread);
  // Quem decide se a nota sai é o SERVIDOR: a lista desta tela pode estar atrasada. A intenção de reemitir (`reissue`) só
  // sai do gesto na própria linha; o lote nunca a manda, e o servidor recusa o serviço cuja última nota foi cancelada.
  const submit = useCallback(
    async (requests: readonly { readonly chargeId: string; readonly role: FiscalRecipientRole; readonly before?: string | null }[], reissue: boolean, previous: readonly NfseIssueOutcome[]) => {
      const scope = reissue ? "reissue" : "batch";
      if (inflight.current[scope] || requests.length === 0) return;
      inflight.current[scope] = true;
      const sendKeys = reissue ? reissueKeys : keys;
      const setSending = reissue ? setReissueBusy : setBusy;
      const setResults = reissue ? setReissueOutcomes : setOutcomes;
      setSending(true);
      let results = previous;
      const put = (outcome: NfseIssueOutcome) => {
        results = results.some((item) => item.chargeId === outcome.chargeId) ? results.map((item) => (item.chargeId === outcome.chargeId ? outcome : item)) : [...results, outcome];
        setResults(results);
      };
      try {
        for (const { chargeId, role, ...request } of requests) {
          const row = rowsNow.current.find((item) => item.chargeId === chargeId);
          // A nova tentativa é do MESMO pedido: compara com a nota que o serviço tinha quando ele saiu, e a chave não muda.
          const before = request.before !== undefined ? request.before : (row?.document?.id ?? null);
          const service = row?.service;
          const keyId = `${chargeId}:${role}:${before ?? "sem-nota"}`;
          const clientActionId = sendKeys.current.get(keyId) ?? newClientActionId();
          sendKeys.current.set(keyId, clientActionId);
          const target = { processId, chargeId };
          const attempt = { recipientRole: role, clientActionId };
          const pending = (eligibility: PendingFiscalService | null) =>
            put({ chargeId, service, ok: false, text: FISCAL_SERVICE_PENDING, pendingService: { canManageSelectedYard: eligibility?.canManageSelectedYard === true } });
          const notSent = (text: string) => put({ chargeId, service, ok: false, text, unsent: true, followUp: { kind: "retry", before, role } });
          const accepted = (status: FiscalDocumentStatus) => put({ chargeId, service, ok: status !== "CANCELLED" && status !== "REJECTED", text: acceptedText(status) });
          // Primeiro a consulta, com a chave desta tentativa: ação já reservada volta como está, sem pedido novo.
          try {
            const eligibility = await previewNfse(context, target, { attempt, reissue });
            if (eligibility.status === "reserved") {
              accepted(eligibility.document.status);
              continue;
            }
            if (scopeNow.current !== scopeKey) {
              put({ chargeId, service, ok: false, text: ISSUE_YARD_CHANGED });
              continue;
            }
            if (eligibility.status !== "ready") {
              pending(eligibility);
              continue;
            }
          } catch (error) {
            if (isLegacyIntentUnknown(error)) notSent(ISSUE_PREVIOUS_UNCONFIRMED);
            else if (isUnknownActionOutcome(error)) notSent(ISSUE_NOT_CHECKED);
            else {
              put({ chargeId, service, ok: false, text: issueRefusalMessage(error) });
              if (isIssueConflict(error)) sendKeys.current.delete(keyId);
            }
            continue;
          }
          try {
            const issued = await issueNfse(context, { processId, chargeId }, { recipientRole: role, clientActionId, reissue });
            accepted(issued.status);
          } catch (error) {
            if (isFiscalServicePending(error)) {
              // A configuração mudou depois da prévia: o mesmo aviso, com o atalho que o servidor disser agora.
              const again = await previewNfse(context, target, { attempt, reissue }).catch(() => null);
              if (again?.status === "reserved") accepted(again.document.status);
              else pending(again);
            } else if (isLegacyIntentUnknown(error)) {
              // Pedido antigo com esta chave: a nota dele se recupera pela consulta, com a MESMA chave e sem pedido novo.
              const recovered = await previewNfse(context, target, { attempt, reissue }).catch(() => null);
              if (recovered?.status === "reserved") accepted(recovered.document.status);
              else notSent(ISSUE_PREVIOUS_UNCONFIRMED);
            } else if (isUnknownActionOutcome(error)) {
              // Queda de rede ou 5xx: a nota pode ter sido gravada. Nada se afirma antes de reler o servidor.
              put({ chargeId, service, ok: false, text: ISSUE_CHECKING, followUp: { kind: "confirm", before, role } });
            } else {
              put({ chargeId, service, ok: false, text: issueRefusalMessage(error) });
              if (isIssueConflict(error)) sendKeys.current.delete(keyId);
            }
          }
        }
        // A lista se relê do servidor: a situação mostrada é a dele, nunca uma suposição desta tela (CA-06).
        setResults(settleOutcomes(results, await refresh(true)));
      } finally {
        inflight.current[scope] = false;
        setSending(false);
      }
    },
    [context, processId, refresh, scopeKey],
  );

  /** "Conferir de novo": só relê o servidor; nenhum pedido de emissão sai daqui. */
  const recheck = async (reissue: boolean) => {
    const scope = reissue ? "reissue" : "batch";
    const current = reissue ? reissueOutcomes : outcomes;
    if (inflight.current[scope] || !current) return;
    inflight.current[scope] = true;
    const setSending = reissue ? setReissueBusy : setBusy;
    setSending(true);
    try {
      (reissue ? setReissueOutcomes : setOutcomes)(settleOutcomes(current, await refresh(true)));
    } finally {
      inflight.current[scope] = false;
      setSending(false);
    }
  };

  /** "Tentar de novo": repete só os pedidos que o servidor não mostra, com a mesma chave; os outros resultados ficam. */
  const retry = (reissue: boolean) => {
    const current = (reissue ? reissueOutcomes : outcomes) ?? [];
    const requests = current.flatMap((outcome) => (outcome.followUp?.kind === "retry" ? [{ chargeId: outcome.chargeId, role: outcome.followUp.role, before: outcome.followUp.before }] : []));
    void submit(requests, reissue, current);
  };

  const openIssue = (chargeIds: readonly string[]) => {
    if (!busy) setOutcomes(null);
    setDialog({ chargeIds });
  };

  // Só o resultado do serviço reemitido: o lote (e o formulário inline da C) ficam como estão.
  const openReissue = (chargeId: string) => {
    if (!reissueBusy) setReissueOutcomes(null);
    setDialog({ chargeIds: [chargeId], reissue: true });
  };

  // Fechar a janela com o pedido no ar, ou com um resultado ainda por conferir, não some com ele: ele passa para o painel.
  const closeDialog = () => {
    const unresolved = (list: readonly NfseIssueOutcome[] | null) => list?.some((outcome) => outcome.followUp) === true;
    if (dialog?.reissue) {
      if (!reissueBusy && !unresolved(reissueOutcomes)) setReissueOutcomes(null);
    } else if (!busy && !unresolved(outcomes)) {
      setOutcomes(null);
    }
    setDialog(null);
  };

  const resultsBox = (reissue: boolean) => {
    const current = reissue ? reissueOutcomes : outcomes;
    const inDialog = dialog !== null && (dialog.reissue === true) === reissue;
    if (!current || inDialog) return null;
    const sending = reissue ? reissueBusy : busy;
    return (
      <div role="group" aria-label={reissue ? "Resultado da nova nota" : "Resultado da emissão"} style={{ marginBottom: 12 }}>
        <NfseIssueResults rows={rows} outcomes={current} busy={sending} yardId={yardId} onRecheck={() => void recheck(reissue)} onRetry={() => retry(reissue)} />
        {sending ? null : (
          <button type="button" className="pat-link" onClick={() => (reissue ? setReissueOutcomes : setOutcomes)(null)}>
            Dispensar
          </button>
        )}
      </div>
    );
  };

  const header = (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <h2 style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 15, margin: 0 }}>
        <Receipt size={16} aria-hidden="true" />
        Notas fiscais de serviço
      </h2>
      <span className="pat-cell-muted" style={{ fontSize: 12 }}>
        {totals && totals.withNote > 0
          ? `${totals.withNote} ${totals.withNote === 1 ? "serviço" : "serviços"} com nota · ${formatBrl(totals.withNoteTotal)}${totals.settledTotal ? ` de ${formatBrl(totals.settledTotal)} quitados` : ""}`
          : "uma nota por serviço da guia quitada"}
      </span>
      {canIssue && issuable.length > 0 && appearance === "B" ? (
        <button type="button" className="pat-btn pat-btn--primary" style={{ marginLeft: "auto" }} onClick={() => openIssue(issuable.map((row) => row.chargeId))}>
          <Send size={14} aria-hidden="true" />
          {issuable.length > 1 ? "Emitir notas" : "Emitir nota"}
        </button>
      ) : null}
    </div>
  );

  let body: ReactNode;
  if (!canRead) {
    body = (
      <div className="pat-banner pat-banner--warning" role="note">
        <ShieldAlert size={15} aria-hidden="true" />
        <span>
          <b>Sem acesso às notas fiscais.</b> O seu perfil não consulta as notas deste processo. Fale com o administrador da organização.
        </span>
      </div>
    );
  } else if (list.forbidden) {
    body = (
      <div className="pat-banner pat-banner--warning" role="note">
        <ShieldAlert size={15} aria-hidden="true" />
        <span>
          <b>Sem acesso às notas fiscais.</b> O seu perfil não atende o pátio deste processo.
        </span>
      </div>
    );
  } else if (list.loading && !list.data) {
    body = (
      <div aria-busy="true">
        {[0, 1, 2].map((index) => (
          <span key={index} className="pat-skel" aria-hidden="true" data-state="loading" style={{ display: "block", height: 14, margin: "10px 0" }} />
        ))}
        <span className="sr-only" role="status">
          Carregando as notas fiscais do processo…
        </span>
      </div>
    );
  } else if (list.failed && !list.data) {
    body = (
      <div className="pat-banner pat-banner--error" role="alert">
        <span>
          <b>Não foi possível carregar as notas deste processo.</b> Nenhuma nota foi enviada ou alterada.{" "}
          <button type="button" className="pat-link" onClick={() => void refresh(false)}>
            Tentar novamente
          </button>
        </span>
      </div>
    );
  } else if (activeCard && visibleRows.length === 0) {
    body = (
      <div className="pat-banner pat-banner--info" role="status">
        <Info size={15} aria-hidden="true" />
        Nenhum serviço nesta situação.
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div className="pat-banner pat-banner--info" data-state="empty">
        <Info size={15} aria-hidden="true" />
        <span>
          <b>Nenhuma nota ainda.</b> As notas de serviço ficam prontas para emitir quando a liberação for concluída, uma por serviço cobrado na guia quitada.
        </span>
      </div>
    );
  } else {
    const columns: DenseColumn<NfseRow>[] = [
      { key: "service", header: "Serviço", render: (row) => row.service },
      { key: "amount", header: "Valor", width: "15%", align: "right", tabular: true, render: (row) => formatBrl(row.amount) },
      {
        key: "recipient",
        header: "Emitida para",
        width: "18%",
        render: (row) =>
          row.document?.recipientRole ? RECIPIENT_LABEL[row.document.recipientRole] : <span className="pat-cell-muted">{row.situation === "TO_ISSUE" ? "Ao emitir" : "—"}</span>,
      },
      { key: "status", header: "Situação", width: "19%", render: (row) => <Pill row={row} pending={pendingOf(row)} /> },
      {
        key: "number",
        header: appearance === "B" ? "Andamento" : "Número",
        width: "17%",
        render: (row) =>
          appearance === "B" ? (
            <span className="pat-cell-muted">{row.document?.issuedAt ? `enviada ${formatDateTime(row.document.issuedAt)}` : "—"}</span>
          ) : row.document?.number ? (
            `nº ${row.document.number}`
          ) : (
            <span className="pat-cell-muted">—</span>
          ),
      },
    ];
    body = (
      <DenseTable
        columns={columns}
        rows={visibleRows}
        keyForRow={(row) => row.chargeId}
        sort={null}
        onSort={() => undefined}
        onRowClick={(row) => setOpenKey((current) => (current === row.chargeId ? null : row.chargeId))}
        expandedKey={openKey}
        cellTitle={(row, key) => (key === "service" ? row.service : key === "status" ? (pendingOf(row) ? FISCAL_SERVICE_PENDING : FISCAL_SITUATION[row.situation].label) : undefined)}
        renderDetail={(row) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
              <div className="pat-ab-detail-col">
                <DetailProp label="Valor">{formatBrl(row.amount)}</DetailProp>
                <DetailProp label="Número">{row.document?.number ? `nº ${row.document.number}` : "—"}</DetailProp>
              </div>
              <div className="pat-ab-detail-col">
                <DetailProp label="Situação">
                  <Pill row={row} pending={pendingOf(row)} />
                </DetailProp>
                <DetailProp label="Enviada à prefeitura">{formatDateTime(row.document?.issuedAt)}</DetailProp>
                {row.note ? <DetailProp label="Por quê">{row.note}</DetailProp> : null}
              </div>
            </div>
            {pendingOf(row) ? <FiscalServiceNotice pending={pendingOf(row)!} yardId={yardId} checking={previewOf(row).checking} onRecheck={() => void previewOf(row).refresh()} /> : null}
            {row.situation === "STUCK" ? (
              <p role="note" style={{ fontSize: 12, color: "var(--color-status-service)", margin: "8px 0 0" }}>
                Em processamento há 2 dias ou mais: o cálculo de débitos do pátio fica travado até a prefeitura responder.
              </p>
            ) : null}
            {row.situation === "UNKNOWN" ? (
              <p role="note" style={{ fontSize: 12, color: "var(--color-neutral-700)", margin: "8px 0 0" }}>
                O envio saiu, mas a prefeitura não confirmou. O sistema consulta a prefeitura antes de qualquer novo envio; a nota não é duplicada.
              </p>
            ) : null}
            {/* B-LEG-M07-06 — serviço com nota: Imprimir; sem nota (ou rejeitada): Emitir. Nunca os dois. A cancelada abre
                como cancelada, e "Emitir de novo" segue sendo outro gesto. */}
            {row.document && (isPrintable(row.document) || print.notice?.chargeId === row.chargeId) ? (
              <div className="pat-ab-detail-actions">
                <NfsePrintAction document={row.document} print={print} />
              </div>
            ) : null}
            {row.reissuable ? (
              <div className="pat-ab-detail-actions">
                {canIssue ? (
                  <button type="button" className="pat-btn pat-btn--primary" onClick={() => openReissue(row.chargeId)}>
                    <Send size={14} aria-hidden="true" />
                    Emitir de novo
                  </button>
                ) : (
                  <span className="pat-cell-muted" style={{ fontSize: 12 }}>
                    Seu perfil consulta as notas; emitir é com a gestão ou o financeiro.
                  </span>
                )}
              </div>
            ) : null}
            {row.issuable ? (
              <div className="pat-ab-detail-actions">
                {canIssue ? (
                  appearance === "C" ? (
                    <span className="pat-cell-muted" style={{ fontSize: 12 }}>
                      Marque este serviço em "Próximo passo", acima da lista, e emita.
                    </span>
                  ) : (
                    <button type="button" className="pat-btn pat-btn--primary" onClick={() => openIssue(appearance === "A" ? [row.chargeId] : issuable.map((item) => item.chargeId))}>
                      <Send size={14} aria-hidden="true" />
                      {row.situation === "REJECTED" ? "Emitir de novo" : "Emitir esta nota"}
                    </button>
                  )
                ) : (
                  <span className="pat-cell-muted" style={{ fontSize: 12 }}>
                    Seu perfil consulta as notas; emitir é com a gestão ou o financeiro.
                  </span>
                )}
              </div>
            ) : null}
          </div>
        )}
      />
    );
  }

  const ready = canRead && !list.forbidden && list.data !== null && rows.length > 0;
  const confirmed = counts.CONFIRMED ?? 0;
  const inProgress = (counts.PROCESSING ?? 0) + (counts.STUCK ?? 0) + (counts.DRAFT ?? 0) + (counts.UNKNOWN ?? 0);
  const toIssue = counts.TO_ISSUE ?? 0;

  return (
    <section id={NFSE_PANEL_ANCHOR} className="ui-card" data-nfse-aparencia={appearance} aria-label="Notas fiscais de serviço">
      <header className="ui-card__header" style={{ display: "block" }}>
        {header}
      </header>
      {list.stale ? <StaleDataBanner lastUpdatedAt={list.lastUpdatedAt} onRetry={() => void refresh(false)} /> : null}
      {ready ? (
        <div className="pat-kpi-row pat-kpi-row--4" style={{ marginBottom: 12 }}>
          <KpiStatCard icon={Receipt} iconColor="var(--color-status-success)" iconBg="color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))" value={confirmed} label="Emitidas" pressed={activeCard === "CONFIRMED"} onClick={() => selectCard("CONFIRMED")} hint="confirmadas pela prefeitura" />
          <KpiStatCard icon={Receipt} iconColor="var(--color-status-info)" iconBg="color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" value={inProgress} label="Em andamento" pressed={activeCard === "PROCESSING"} onClick={() => selectCard("PROCESSING")} hint={(counts.STUCK ?? 0) > 0 ? `${counts.STUCK} parada(s) na prefeitura` : "na prefeitura ou na fila de envio"} />
          <KpiStatCard icon={Send} iconColor="var(--color-status-warning)" iconBg="color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" value={toIssue} label="A emitir" pressed={activeCard === "TO_ISSUE"} onClick={() => selectCard("TO_ISSUE")} hint="serviços quitados sem nota" />
          <KpiStatCard icon={Receipt} iconColor="var(--color-status-danger)" iconBg="color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))" value={counts.REJECTED ?? 0} label="Rejeitadas" pressed={activeCard === "REJECTED"} onClick={() => selectCard("REJECTED")} hint="a prefeitura recusou" />
        </div>
      ) : null}
      {ready && activeCard ? <button type="button" className="pat-link" onClick={() => selectCard(null)}>Mostrar todos os serviços</button> : null}
      {ready && appearance === "C" && canIssue && issuable.length > 0 ? (
        <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 12, padding: 14, marginBottom: 12 }}>
          <b style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13.5 }}>
            <Send size={15} aria-hidden="true" />
            Próximo passo: emitir {issuable.length > 1 ? `${issuable.length} notas` : "1 nota"}
          </b>
          <NfseIssueForm key={issuable.map((row) => row.chargeId).join(",")} rows={issuable} initialSelected={issuable.map((row) => row.chargeId)} mode="inline" busy={busy} outcomes={null} suggestedRecipient={totals?.suggestedRecipient} yardId={yardId} pendingOf={previews.pendingOf} checking={previews.checking} onVerify={() => void previews.refresh()} onSubmit={(role, ids) => void submit(ids.map((chargeId) => ({ chargeId, role })), false, [])} />
        </div>
      ) : null}
      {resultsBox(false)}
      {resultsBox(true)}
      {body}
      {dialog ? (
        <Modal title={dialog.reissue ? "Emitir nota de novo" : appearance === "B" ? "Emitir notas de serviço" : "Emitir nota fiscal de serviço"} open onClose={closeDialog} size="lg">
          {dialog.reissue ? (
            <p role="note" data-reemissao="" className="pat-banner pat-banner--warning" style={{ margin: "0 0 10px" }}>
              A nota anterior deste serviço foi cancelada. Emitir de novo cria outra nota, com novo imposto.
            </p>
          ) : null}
          <NfseIssueForm
            suggestedRecipient={totals?.suggestedRecipient}
            key={`${dialog.reissue ? "reemissao" : "emissao"}:${dialog.chargeIds.join(",")}`}
            rows={dialog.reissue ? rows.filter((row) => row.chargeId === dialog.chargeIds[0]) : rows.filter((row) => (!row.reissuable || outcomes?.some((outcome) => outcome.chargeId === row.chargeId)) && (dialog.chargeIds.includes(row.chargeId) || (appearance === "B" && row.issuable)))}
            initialSelected={dialog.chargeIds}
            mode={appearance === "B" && !dialog.reissue ? "steps" : "single"}
            busy={dialog.reissue ? reissueBusy : busy}
            outcomes={dialog.reissue ? reissueOutcomes : outcomes}
            yardId={yardId}
            pendingOf={dialog.reissue ? reissuePreview.pendingOf : previews.pendingOf}
            checking={dialog.reissue ? reissuePreview.checking : previews.checking}
            onVerify={() => void (dialog.reissue ? reissuePreview : previews).refresh()}
            onSubmit={(role, ids) => void submit(ids.map((chargeId) => ({ chargeId, role })), dialog.reissue === true, [])}
            onClose={closeDialog}
            onRecheck={() => void recheck(dialog.reissue === true)}
            onRetry={() => retry(dialog.reissue === true)}
          />
        </Modal>
      ) : null}
    </section>
  );
}

/** O gatilho na Liberação concluída: as notas ficam prontas; ninguém emite sem querer (referência, `gatilho`). */
export function NfseReleaseTrigger({ processId, yardId = null, lines }: { readonly processId: string; readonly yardId?: string | null; readonly lines: readonly NfseChargeLine[] | null }) {
  const { can } = usePermissions();
  const perms = useMemo(() => ({ has: can }), [can]);
  const canRead = canListFiscalDocuments(perms);
  const canIssue = canIssueNfse(perms);
  const query = useMemo(() => ({ page: 1, pageSize: 100, processId }), [processId]);
  const list = useFiscalDocuments(query, { enabled: canRead });
  const documents = list.data?.items;
  const release = useServerRead(
    JSON.stringify([list.context.tenantId ?? null, processId, documents?.map(({ id, status }) => [id, status])]),
    () => getNfseProcessTotals(list.context, processId),
    canRead && documents !== undefined,
  ).data;
  const rows = useMemo(() => {
    if (!documents) return [];
    const pending = new Set(release?.releasePendingChargeIds);
    return buildNfseRows(lines, documents, true).filter((row) => row.document || pending.has(row.chargeId));
  }, [documents, lines, release]);
  const issuable = rows.filter((row) => row.issuable);
  const previews = useNfsePreviews({ context: list.context, processId, yardId, chargeIds: issuable.map((row) => row.chargeId), lines, enabled: canRead && canIssue });
  if (!canRead || !list.data) return null;
  const counts = countRows(rows);
  const toIssue = counts.TO_ISSUE ?? 0;
  const rejected = counts.REJECTED ?? 0;
  const needsAttention = toIssue > 0 || rejected > 0;
  if (rows.length === 0) return null;
  // F19 — o que falta configurar aparece já na liberação; o atalho segue a mesma regra do aviso da linha.
  const waiting = issuable.map((row) => previews.pendingOf(row.chargeId)).filter((item) => item !== null);
  const detail = [
    counts.CONFIRMED ? `${counts.CONFIRMED} ${counts.CONFIRMED > 1 ? "emitidas" : "emitida"}` : null,
    (counts.PROCESSING ?? 0) + (counts.STUCK ?? 0) + (counts.DRAFT ?? 0) ? `${(counts.PROCESSING ?? 0) + (counts.STUCK ?? 0) + (counts.DRAFT ?? 0)} em processamento na prefeitura` : null,
    rejected ? (rejected === 1 ? "1 rejeitada" : rejected + " rejeitadas") : null,
    counts.UNKNOWN ? `${counts.UNKNOWN} sem confirmação` : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div className={needsAttention ? "pat-banner pat-banner--warning" : "pat-banner pat-banner--info"} data-gatilho-nfse="" style={{ marginTop: 8 }}>
      <Receipt size={15} aria-hidden="true" />
      <span style={{ flex: 1 }}>
        <b>{toIssue ? (toIssue === 1 ? "1 nota de serviço a emitir" : `${toIssue} notas de serviço a emitir`) : rejected ? "Notas desta liberação" : "Notas desta liberação sem pendência"}</b>
        {detail ? ` · ${detail}` : ""}
        {waiting.length > 0 ? ` · ${waiting.length === 1 ? "1 sem serviço fiscal definido" : `${waiting.length} sem serviço fiscal definido`}` : ""}
      </span>
      {waiting.length > 0 ? <FiscalServiceShortcut pending={{ canManageSelectedYard: waiting.every((item) => item.canManageSelectedYard) }} yardId={yardId} /> : null}
      {needsAttention ? (
        canIssue ? (
          <a className="pat-btn pat-btn--primary" href={`#${NFSE_PANEL_ANCHOR}`}>
            <Send size={13} aria-hidden="true" />
            {toIssue > 1 ? "Emitir notas" : toIssue === 1 ? "Emitir nota" : "Conferir notas"}
          </a>
        ) : (
          <span className="pat-cell-muted" style={{ fontSize: 12 }}>
            Seu perfil consulta; quem emite é a gestão ou o financeiro.
          </span>
        )
      ) : null}
    </div>
  );
}
