import { Info, Receipt, Send, ShieldAlert } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { KpiStatCard, StaleDataBanner, StatusPill } from "../../../../components/patterns";
import { Modal } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../../providers/PermissionProvider";
import {
  FISCAL_SITUATION,
  ISSUE_CHECKING,
  RECIPIENT_LABEL,
  aboutList,
  canIssueNfse,
  canReadFiscalDocuments,
  formatBrl,
  formatDateTime,
  isIssueConflict,
  isUnknownActionOutcome,
  issueRefusalMessage,
  issueUnknownOutcome,
  newClientActionId,
} from "../fiscal-documents.labels";
import { issueNfse } from "../fiscal-documents.service";
import type { FiscalDocumentsPage, FiscalRecipientRole } from "../fiscal-documents.types";
import { buildNfseRows, countRows, type NfseChargeLine, type NfseRow } from "../nfse-process-rows";
import { useFiscalDocuments } from "../useFiscalDocuments";
import { isPrintable } from "../nfse-print";
import { useNfsePrint } from "../useNfsePrint";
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

function Prop({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

function Pill({ row }: { readonly row: NfseRow }) {
  const tone = FISCAL_SITUATION[row.situation];
  return <StatusPill sm label={tone.label} bg={tone.bg} fg={tone.fg} />;
}

/** Troca "conferindo…" pelo que o servidor mostra; os resultados já conhecidos ficam como estão. */
function settleOutcomes(outcomes: readonly NfseIssueOutcome[], page: FiscalDocumentsPage | null): readonly NfseIssueOutcome[] {
  return outcomes.map((outcome) => {
    if (!outcome.followUp) return { ...outcome, text: aboutList(outcome.text, page !== null) };
    const { ok, text, followUp } = issueUnknownOutcome(page, outcome.chargeId, outcome.followUp.before);
    return { ...outcome, ok, text, followUp: followUp ? { ...outcome.followUp, kind: followUp } : undefined };
  });
}

export function NfseProcessPanel({
  processId,
  released,
  lines,
  appearance,
}: {
  readonly processId: string;
  readonly released: boolean;
  /** As linhas da guia de débitos (`null` = o perfil não lê a guia, ou ela ainda não chegou). */
  readonly lines: readonly NfseChargeLine[] | null;
  readonly appearance: NfseAppearance;
}) {
  const { can } = usePermissions();
  const perms = useMemo(() => ({ has: can }), [can]);
  const canRead = canReadFiscalDocuments(perms);
  const canIssue = canIssueNfse(perms);
  const query = useMemo(() => ({ page: 1, pageSize: 100, processId }), [processId]);
  const list = useFiscalDocuments(query, { enabled: canRead });
  useAutoRefresh((background) => void list.refresh(background), { enabled: canRead });

  const documents = list.data?.items ?? [];
  // Antes da liberação, sem nenhuma nota, o painel mostra o vazio honesto ("Nenhuma nota ainda"), não uma lista de espera.
  const rows = useMemo(() => (released || documents.length > 0 ? buildNfseRows(lines, documents, released) : []), [lines, documents, released]);
  const counts = countRows(rows);
  const issuable = rows.filter((row) => row.issuable);

  const [openKey, setOpenKey] = useState<string | null>(null);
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
  const refresh = list.refresh;
  const reread = useCallback(() => refresh(true), [refresh]);
  const print = useNfsePrint(context, reread);
  // Quem decide se a nota sai é o SERVIDOR: a lista desta tela pode estar atrasada. A intenção de reemitir (`reissue`) só
  // sai do gesto na própria linha; o lote nunca a manda, e o servidor recusa o serviço cuja última nota foi cancelada.
  const submit = useCallback(
    async (requests: readonly { readonly chargeId: string; readonly role: FiscalRecipientRole }[], reissue: boolean, previous: readonly NfseIssueOutcome[]) => {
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
        for (const { chargeId, role } of requests) {
          const row = rowsNow.current.find((item) => item.chargeId === chargeId);
          const before = row?.document?.id ?? null;
          const service = row?.service;
          const keyId = `${chargeId}:${role}:${before ?? "sem-nota"}`;
          const clientActionId = sendKeys.current.get(keyId) ?? newClientActionId();
          sendKeys.current.set(keyId, clientActionId);
          try {
            const issued = await issueNfse(context, { processId, chargeId }, { recipientRole: role, clientActionId, reissue });
            put({ chargeId, service, ok: issued.status !== "CANCELLED" && issued.status !== "REJECTED", text: acceptedText(issued.status) });
          } catch (error) {
            if (isUnknownActionOutcome(error)) {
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
    [context, processId, refresh],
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
    const requests = current.flatMap((outcome) => (outcome.followUp?.kind === "retry" ? [{ chargeId: outcome.chargeId, role: outcome.followUp.role }] : []));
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
        <NfseIssueResults rows={rows} outcomes={current} busy={sending} onRecheck={() => void recheck(reissue)} onRetry={() => retry(reissue)} />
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
        uma nota por serviço da guia quitada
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
      { key: "service", header: "SERVIÇO", render: (row) => row.service },
      { key: "amount", header: "VALOR", width: 112, align: "right", tabular: true, render: (row) => <b>{formatBrl(row.amount)}</b> },
      {
        key: "recipient",
        header: "EMITIDA PARA",
        width: 140,
        render: (row) =>
          row.document?.recipientRole ? RECIPIENT_LABEL[row.document.recipientRole] : <span className="pat-cell-muted">{row.situation === "TO_ISSUE" ? "escolhido ao emitir" : "—"}</span>,
      },
      { key: "status", header: "SITUAÇÃO", width: 190, render: (row) => <Pill row={row} /> },
      {
        key: "number",
        header: appearance === "B" ? "ANDAMENTO" : "NÚMERO",
        width: 170,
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
        rows={rows}
        keyForRow={(row) => row.chargeId}
        sort={null}
        onSort={() => undefined}
        onRowClick={(row) => setOpenKey((current) => (current === row.chargeId ? null : row.chargeId))}
        expandedKey={openKey}
        cellTitle={(row, key) => (key === "service" ? row.service : key === "status" ? FISCAL_SITUATION[row.situation].label : undefined)}
        renderDetail={(row) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
              <div className="pat-ab-detail-col">
                <Prop label="Valor">{formatBrl(row.amount)}</Prop>
                <Prop label="Número">{row.document?.number ? `nº ${row.document.number}` : "—"}</Prop>
              </div>
              <div className="pat-ab-detail-col">
                <Prop label="Situação">
                  <Pill row={row} />
                </Prop>
                <Prop label="Enviada à prefeitura">{formatDateTime(row.document?.issuedAt)}</Prop>
                {row.note ? <Prop label="Por quê">{row.note}</Prop> : null}
              </div>
            </div>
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
      {ready && appearance === "B" ? (
        <div className="pat-kpi-row pat-kpi-row--4" style={{ marginBottom: 12 }}>
          <KpiStatCard icon={Receipt} iconColor="var(--color-status-success)" iconBg="color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))" value={confirmed} label="Emitidas" hint="confirmadas pela prefeitura" />
          <KpiStatCard icon={Receipt} iconColor="var(--color-status-info)" iconBg="color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" value={inProgress} label="Em andamento" hint={(counts.STUCK ?? 0) > 0 ? `${counts.STUCK} parada(s) na prefeitura` : "na prefeitura ou na fila de envio"} />
          <KpiStatCard icon={Send} iconColor="var(--color-status-warning)" iconBg="color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" value={toIssue} label="A emitir" hint="serviços quitados sem nota" />
          <KpiStatCard icon={Receipt} iconColor="var(--color-status-danger)" iconBg="color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))" value={counts.REJECTED ?? 0} label="Rejeitadas" hint="a prefeitura recusou" />
        </div>
      ) : null}
      {ready && appearance === "C" && canIssue && issuable.length > 0 ? (
        <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 12, padding: 14, marginBottom: 12 }}>
          <b style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13.5 }}>
            <Send size={15} aria-hidden="true" />
            Próximo passo: emitir {issuable.length > 1 ? `${issuable.length} notas` : "1 nota"}
          </b>
          <NfseIssueForm key={issuable.map((row) => row.chargeId).join(",")} rows={issuable} initialSelected={issuable.map((row) => row.chargeId)} mode="inline" busy={busy} outcomes={null} onSubmit={(role, ids) => void submit(ids.map((chargeId) => ({ chargeId, role })), false, [])} />
        </div>
      ) : null}
      {resultsBox(false)}
      {resultsBox(true)}
      {body}
      {dialog ? (
        <Modal title={dialog.reissue ? "Emitir nota de novo" : appearance === "B" ? "Emitir notas de serviço" : "Emitir nota fiscal de serviço"} open onClose={closeDialog}>
          {dialog.reissue ? (
            <p role="note" data-reemissao="" className="pat-banner pat-banner--warning" style={{ margin: "0 0 10px" }}>
              A nota anterior deste serviço foi cancelada. Emitir de novo cria outra nota, com novo imposto.
            </p>
          ) : null}
          <NfseIssueForm
            rows={dialog.reissue ? rows.filter((row) => row.chargeId === dialog.chargeIds[0]) : rows.filter((row) => (!row.reissuable || outcomes?.some((outcome) => outcome.chargeId === row.chargeId)) && (dialog.chargeIds.includes(row.chargeId) || (appearance === "B" && row.issuable)))}
            initialSelected={dialog.chargeIds}
            mode={appearance === "B" && !dialog.reissue ? "steps" : "single"}
            busy={dialog.reissue ? reissueBusy : busy}
            outcomes={dialog.reissue ? reissueOutcomes : outcomes}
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
export function NfseReleaseTrigger({ processId, lines }: { readonly processId: string; readonly lines: readonly NfseChargeLine[] | null }) {
  const { can } = usePermissions();
  const perms = useMemo(() => ({ has: can }), [can]);
  const canRead = canReadFiscalDocuments(perms);
  const canIssue = canIssueNfse(perms);
  const query = useMemo(() => ({ page: 1, pageSize: 100, processId }), [processId]);
  const list = useFiscalDocuments(query, { enabled: canRead });
  if (!canRead || !list.data) return null;
  const rows = buildNfseRows(lines, list.data.items, true);
  const counts = countRows(rows);
  const toIssue = (counts.TO_ISSUE ?? 0) + (counts.REJECTED ?? 0);
  if (rows.length === 0) return null;
  const detail = [
    counts.CONFIRMED ? `${counts.CONFIRMED} ${counts.CONFIRMED > 1 ? "emitidas" : "emitida"}` : null,
    (counts.PROCESSING ?? 0) + (counts.STUCK ?? 0) + (counts.DRAFT ?? 0) ? `${(counts.PROCESSING ?? 0) + (counts.STUCK ?? 0) + (counts.DRAFT ?? 0)} em processamento na prefeitura` : null,
    counts.UNKNOWN ? `${counts.UNKNOWN} sem confirmação` : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div className={toIssue ? "pat-banner pat-banner--warning" : "pat-banner pat-banner--info"} data-gatilho-nfse="" style={{ marginTop: 8 }}>
      <Receipt size={15} aria-hidden="true" />
      <span style={{ flex: 1 }}>
        <b>{toIssue ? (toIssue === 1 ? "1 nota de serviço a emitir" : `${toIssue} notas de serviço a emitir`) : "Notas desta liberação sem pendência"}</b>
        {detail ? ` · ${detail}` : ""}
      </span>
      {toIssue ? (
        canIssue ? (
          <a className="pat-btn pat-btn--primary" href={`#${NFSE_PANEL_ANCHOR}`}>
            <Send size={13} aria-hidden="true" />
            {toIssue > 1 ? "Emitir notas" : "Emitir nota"}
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
