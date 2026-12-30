import type { CSSProperties, ReactNode } from "react";
import { useRef, useState } from "react";

import type { DenseColumn } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { DetailProp, StatusPill } from "../../../components/patterns";
import { Alert, Button, Checkbox, Modal } from "../../../components/ui";
import { legacyBillingErrorMessage, LegacyBillingError, registerLegacyBatch } from "./legacy-billing.service";
import type { LegacyBatchCandidate, LegacyBatchResult, LegacyBatchVerdict, LegacyBillingApiContext } from "./legacy-billing.types";
import { formatDay } from "./ConferenciaPeriodoModal";

// B-LEG-M03-CONFERENCIA-PERIODO (F5) — "Conferência em lote". Janela centralizada em paisagem (Modal lg), UMA
// aparência, cor só por token, sem componente nem cor novos: a lista é a DenseTable do sistema (linha abre detalhe) e o
// indicador de situação é clicável. Quem abre a janela monta a lista dos processos que "batem exatamente"; a janela
// deixa desmarcar, exige o "Conferi a lista" e grava pelo botão que diz a quantidade. O servidor reconfere cada hash: o
// que mudou volta recusado, com o motivo, e é mostrado.

const OK = { fg: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" } as const;
const INFO = { fg: "var(--color-status-info)", bg: "var(--surface-panel-muted)" } as const;

const headerFacts: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "var(--space-6) var(--space-20)", padding: "var(--space-8) 0 var(--space-12)" };
const footer: CSSProperties = { position: "sticky", bottom: 0, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-10)", paddingTop: "var(--space-12)", borderTop: "1px solid var(--border-subtle)", background: "var(--surface-panel)" };
const muted: CSSProperties = { margin: 0, color: "var(--text-secondary)", fontSize: "var(--text-sm)", lineHeight: 1.45 };
const factBox: CSSProperties = { margin: "0 0 var(--space-12)", padding: "var(--space-8) var(--space-12)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-md)", background: "var(--surface-panel-muted)", fontSize: "var(--text-sm)", color: "var(--text-primary)", lineHeight: 1.45 };

function vehicleLine(item: LegacyBatchCandidate): string {
  return [item.plate ?? "Sem placa", item.vehicle].filter(Boolean).join(" · ");
}

function entryDay(iso: string | null): string {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("pt-BR") : "Sem data";
}

function verdictLabel(item: LegacyBatchCandidate): string {
  if (item.verdict === "billed_and_received") return item.billedThrough ? `Até ${formatDay(item.billedThrough)}` : "Cobrado e recebido";
  return "Nada cobrado";
}

function verdictTone(verdict: LegacyBatchVerdict) {
  return verdict === "billed_and_received" ? OK : INFO;
}

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash;
}

export type ConferenciaLoteProps = {
  readonly items: readonly LegacyBatchCandidate[];
  readonly context: LegacyBillingApiContext;
  /** A janela gravou (pelo menos um item): quem abriu relê a fila. */
  readonly onSaved: (result: LegacyBatchResult) => void;
  readonly onClose: () => void;
};

type Phase = "editing" | "sending" | "done";
type Notice = { readonly tone: "warning" | "danger"; readonly title: string; readonly text: string | null };

export function ConferenciaLoteModal(props: ConferenciaLoteProps) {
  const { items, context } = props;
  const [included, setIncluded] = useState<ReadonlySet<string>>(() => new Set(items.map((item) => item.processId)));
  const [confirmedList, setConfirmedList] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("editing");
  const [result, setResult] = useState<LegacyBatchResult | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const busy = useRef(false);

  const selected = items.filter((item) => included.has(item.processId));
  const selectedCount = selected.length;
  const confirmDisabled = phase !== "editing" || !confirmedList || selectedCount === 0;

  function toggleInclude(processId: string) {
    if (phase !== "editing") return;
    setIncluded((current) => {
      const next = new Set(current);
      if (next.has(processId)) next.delete(processId);
      else next.add(processId);
      return next;
    });
  }

  function toggleDetail(processId: string) {
    setOpenId((current) => (current === processId ? null : processId));
  }

  async function submit() {
    if (confirmDisabled || busy.current) return;
    busy.current = true;
    setNotice(null);
    setPhase("sending");
    try {
      const outcome = await registerLegacyBatch(context, selected.map((item) => ({ processId: item.processId, evidenceHash: item.evidenceHash })));
      setResult(outcome);
      setPhase("done");
      props.onSaved(outcome);
    } catch (error) {
      const known = error instanceof LegacyBillingError;
      setNotice({ tone: "danger", title: "O lote não foi gravado", text: known ? error.message : legacyBillingErrorMessage(null, 0) });
      setPhase("editing");
    } finally {
      busy.current = false;
    }
  }

  const columns: readonly DenseColumn<LegacyBatchCandidate>[] = [
    {
      key: "pick",
      header: "Incluir",
      width: 56,
      render: (item) => (
        <input
          type="checkbox"
          checked={included.has(item.processId)}
          disabled={phase !== "editing"}
          aria-label={`Incluir ${vehicleLine(item)} no lote`}
          onClick={(event) => event.stopPropagation()}
          onChange={() => toggleInclude(item.processId)}
        />
      ),
    },
    { key: "vehicle", header: "Veículo", width: "26%", render: (item) => <strong>{vehicleLine(item)}</strong> },
    { key: "yard", header: "Pátio", width: "18%", render: (item) => item.yardName ?? "Sem pátio" },
    { key: "enteredAt", header: "Entrada", tabular: true, width: "18%", render: (item) => entryDay(item.enteredAt) },
    {
      key: "verdict",
      header: "Situação",
      width: "22%",
      render: (item) => {
        const tone = verdictTone(item.verdict);
        return (
          <button type="button" style={{ border: 0, background: "none", padding: 0, cursor: "pointer", textAlign: "left" }} aria-label={`Ver detalhe de ${vehicleLine(item)}`} onClick={(event) => { event.stopPropagation(); toggleDetail(item.processId); }}>
            <StatusPill label={verdictLabel(item)} bg={tone.bg} fg={tone.fg} sm />
          </button>
        );
      },
    },
  ];

  function renderDetail(item: LegacyBatchCandidate): ReactNode {
    return (
      <div style={{ display: "grid", gap: "var(--space-8)", padding: "var(--space-8) var(--space-12)" }}>
        <DetailProp label="Por que bate">{item.verdict === "nothing_billed" ? "Nada cobrado no sistema antigo." : "Cobrado e recebido por inteiro."}</DetailProp>
        <DetailProp label="Evidência">{shortHash(item.evidenceHash)}</DetailProp>
        {item.verdict === "billed_and_received" && item.billedThrough ? <DetailProp label="Último dia cobrado e recebido">{formatDay(item.billedThrough)}</DetailProp> : null}
      </div>
    );
  }

  if (phase === "done" && result) {
    return (
      <Modal title="Conferência em lote" open onClose={props.onClose} size="lg">
        <div style={{ display: "grid", gap: "var(--space-12)" }}>
          <p style={{ ...factBox, margin: 0 }} role="status" data-lote-resultado="">
            <strong>{result.acceptedCount}</strong> {result.acceptedCount === 1 ? "veículo conferido" : "veículos conferidos"} ·{" "}
            <strong>{result.refusedCount}</strong> {result.refusedCount === 1 ? "recusado" : "recusados"}.
          </p>
          {result.results.some((entry) => !entry.accepted) ? (
            <div role="list" data-recusados="" style={{ display: "grid", gap: "var(--space-8)" }}>
              {result.results.filter((entry): entry is Extract<typeof entry, { accepted: false }> => !entry.accepted).map((entry) => {
                const candidate = items.find((item) => item.processId === entry.processId);
                return (
                  <div key={entry.processId} role="listitem" style={{ ...factBox, margin: 0, borderColor: "var(--ps-perigo)" }}>
                    <strong>{candidate ? vehicleLine(candidate) : entry.processId}</strong>: <span data-motivo={entry.reason ?? ""}>{entry.message}</span>
                  </div>
                );
              })}
            </div>
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button type="button" onClick={props.onClose}>Concluir</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Conferência em lote · ${items.length}`} open onClose={phase === "editing" ? props.onClose : undefined} size="lg">
      <div style={headerFacts}>
        <strong style={{ color: "var(--text-strong)" }}>{items.length} {items.length === 1 ? "veículo bate exatamente" : "veículos batem exatamente"}</strong>
        <DetailProp label="Selecionados">{selectedCount} de {items.length}</DetailProp>
      </div>

      <form aria-label="Conferência em lote" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {notice ? (
          <div role="alert" style={{ marginBottom: "var(--space-12)" }}>
            <Alert title={notice.title} tone={notice.tone}>{notice.text}</Alert>
          </div>
        ) : null}

        <p style={muted}>Desmarque o que preferir conferir um a um. Clique numa linha para ver por que ela entra no lote.</p>

        <DenseTable
          columns={columns}
          rows={items}
          keyForRow={(item) => item.processId}
          sort={null}
          onSort={() => {}}
          onRowClick={(item) => toggleDetail(item.processId)}
          expandedKey={openId}
          renderDetail={renderDetail}
        />

        <div style={footer}>
          <Checkbox
            label="Conferi a lista"
            name="conferi-a-lista"
            checked={confirmedList}
            disabled={phase !== "editing"}
            onChange={(event) => setConfirmedList(event.target.checked)}
          />
          <div style={{ display: "flex", gap: "var(--space-8)", marginLeft: "auto" }}>
            {phase === "editing" ? <Button type="button" variant="secondary" onClick={props.onClose}>Cancelar</Button> : null}
            <Button type="submit" disabled={confirmDisabled}>
              {phase === "sending" ? "Gravando…" : `Confirmar ${selectedCount} ${selectedCount === 1 ? "veículo" : "veículos"}`}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

export default ConferenciaLoteModal;