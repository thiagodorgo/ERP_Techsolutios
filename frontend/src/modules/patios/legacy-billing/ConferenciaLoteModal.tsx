import { useRef, useState } from "react";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { StatePanel, StatusPill } from "../../../components/patterns";
import { Alert, Button, Checkbox, Modal, Skeleton } from "../../../components/ui";
import { formatMoney } from "../../../lib/format-money";
import { ContagemFilaInteira } from "./ContagemFilaInteira";
import { formatDay } from "./ConferenciaPeriodoModal";
import { confirmLegacyBatch, LegacyBillingError } from "./legacy-billing.service";
import type { LegacyBatchCandidate, LegacyBatchResult, LegacyQueueRow } from "./legacy-billing.types";
import type { useLegacyQueue } from "./useLegacyBilling";

type Candidate = LegacyBatchCandidate & Pick<LegacyQueueRow, "vehiclePlate" | "vehicleModel" | "yardName" | "enteredAt">;
type Props = {
  preview: ReturnType<typeof useLegacyQueue>;
  onEvidenceChanged: () => void;
  onClose: () => void;
};

export function ConferenciaLoteModal({ preview, onEvidenceChanged, onClose }: Props) {
  const { context, data, rows, stale, forbidden, refresh } = preview;
  const candidates = (data.batchCandidates ?? []).flatMap((candidate): Candidate[] => {
    const vehicle = data.items.find((row) => row.processId === candidate.processId);
    return vehicle ? [{ ...vehicle, ...candidate }] : [];
  });
  const [selectedOut, setSelectedOut] = useState<ReadonlySet<string>>(new Set());
  const [acknowledgedData, setAcknowledgedData] = useState<typeof data | null>(null);
  const acknowledged = acknowledgedData === data;
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<LegacyBatchResult>();
  const [evidenceChanged, setEvidenceChanged] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [denied, setDenied] = useState(false);
  const inFlight = useRef(false);
  const selected = candidates.filter((candidate) => !selectedOut.has(candidate.processId));
  const count = selected.length;
  const confirmLabel = `Confirmar ${count} ${count === 1 ? "veículo" : "veículos"}`;
  const accessible = !forbidden && !denied && (rows !== "ready" || data.canReviewBatch);
  const allSelected = count === candidates.length;
  const columns: readonly DenseColumn<Candidate>[] = [
    {
      key: "select", header: "Selecionar veículos",
      headerContent: (
        <label className="ui-checkbox">
          <input
            type="checkbox" name="batch_all" checked={allSelected} disabled={submitting}
            ref={(input) => { if (input) input.indeterminate = count > 0 && !allSelected; }}
            onChange={(event) => {
              setSelectedOut(event.target.checked ? new Set() : new Set(candidates.map(({ processId }) => processId)));
              setAcknowledgedData(null);
            }}
          />
          <span>Marcar todos</span>
        </label>
      ),
      render: (candidate) => (
        <input
          type="checkbox" name="batch_vehicle" aria-label={`Selecionar ${candidate.vehiclePlate ?? candidate.vehicleModel ?? "veículo"}`}
          checked={!selectedOut.has(candidate.processId)} disabled={submitting}
          onChange={(event) => toggle(candidate, event.target.checked)}
        />
      ),
    },
    { key: "plate", header: "Placa", render: (candidate) => candidate.vehiclePlate ?? "Sem placa" },
    { key: "vehicle", header: "Veículo", render: (candidate) => candidate.vehicleModel ?? "—" },
    { key: "yard", header: "Pátio", render: (candidate) => candidate.yardName ?? "—" },
    { key: "entry", header: "Entrada", tabular: true, render: (candidate) => candidate.enteredAt ? new Date(candidate.enteredAt).toLocaleDateString("pt-BR") : "—" },
    { key: "paid", header: "Pago até", tabular: true, render: (candidate) => formatDay(candidate.paidThrough) },
    { key: "settled", header: "Valor cobrado e recebido", align: "right", tabular: true, render: (candidate) => formatMoney(candidate.settledAmount) },
    { key: "status", header: "Situação", render: (candidate) => candidate.verdict === "billed_and_received"
      ? <StatusPill label="Cobrado e recebido" fg="var(--ps-ok)" bg="var(--ps-ok-fundo)" sm />
      : <StatusPill label="Nada cobrado" fg="var(--text-secondary)" bg="var(--surface-panel-muted)" sm /> },
  ];

  function toggle(candidate: Candidate, checked: boolean) {
    setSelectedOut((current) => {
      const next = new Set(current);
      if (checked) next.delete(candidate.processId);
      else next.add(candidate.processId);
      return next;
    });
    setAcknowledgedData(null);
  }

  async function confirm() {
    if (inFlight.current || result || uncertain || !accessible || stale || !acknowledged || count === 0) return;
    inFlight.current = true;
    setSubmitting(true);
    setEvidenceChanged(false);
    try {
      setResult(await confirmLegacyBatch(context, selected));
    } catch (error) {
      if (error instanceof LegacyBillingError && error.status === 403) setDenied(true);
      else if (error instanceof LegacyBillingError && error.reason === "legacy_billed_period_evidence_changed") {
        setEvidenceChanged(true);
        setAcknowledgedData(null);
        void refresh();
        onEvidenceChanged();
      } else setUncertain(true);
    } finally {
      setSubmitting(false);
      inFlight.current = false;
    }
  }

  function retry() {
    setAcknowledgedData(null);
    setSelectedOut(new Set());
    void refresh();
  }

  return (
    <Modal title="Conferência em lote" open onClose={submitting ? undefined : onClose} size="lg">
      {!accessible ? (
        <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="Peça a conferência em lote a quem tem acesso à organização inteira e aos dados financeiros do sistema antigo." />
      ) : null}
      {accessible && rows === "loading" ? <Skeleton /> : null}
      {accessible && (rows === "error" || stale) ? (
        <Alert tone="danger" title="Não foi possível atualizar a lista">
          <Button type="button" variant="secondary" onClick={retry}>Tentar de novo</Button>
        </Alert>
      ) : null}
      {uncertain ? (
        <Alert tone="warning" title="Não foi possível confirmar o resultado">
          Feche a janela e atualize a lista antes de conferir novamente.
        </Alert>
      ) : null}
      {evidenceChanged ? (
        <div style={{ marginBottom: "var(--space-12)" }}>
          <Alert tone="warning" title="Os valores do sistema antigo mudaram">
            Confira a lista atualizada e marque o aceite novamente.
          </Alert>
        </div>
      ) : null}
      {result ? (
        <div className="page-stack">
          <p role="status">{result.acceptedCount} {result.acceptedCount === 1 ? "veículo conferido" : "veículos conferidos"}.</p>
          {result.results.filter((item) => !item.accepted).map((item) => (
            <Alert key={item.processId} tone="warning" title={candidates.find((vehicle) => vehicle.processId === item.processId)?.vehiclePlate ?? "Veículo"}>
              {item.message}
              {item.currentSettledAmount === undefined ? null : ` Valor atualizado: ${formatMoney(item.currentSettledAmount)}.`}
            </Alert>
          ))}
          <Button type="button" onClick={onClose}>Fechar</Button>
        </div>
      ) : null}
      {accessible && rows === "ready" && !result && !uncertain ? (
        <div className="conferencia-lote__contagem" role="status">
          <ContagemFilaInteira context={context} disabled={submitting} onDenied={() => setDenied(true)} />
        </div>
      ) : null}
      {accessible && rows === "ready" && !stale && !result && !uncertain ? candidates.length === 0 ? (
        <p>Nenhum veículo desta página bate com os dados do sistema antigo.</p>
      ) : (
        <div className="conferencia-lote">
          <p>Confira os valores do sistema antigo. Desmarque os veículos que quiser conferir individualmente.</p>
          <DenseTable columns={columns} rows={candidates} keyForRow={(candidate) => candidate.processId} sort={null} onSort={() => undefined} />
          <footer className="conferencia-lote__rodape">
            <Checkbox label="Conferi a lista" name="batch_acknowledged" checked={acknowledged}
              disabled={submitting || count === 0} onChange={(event) => setAcknowledgedData(event.target.checked ? data : null)} />
            <div className="conferencia-lote__acoes">
              <Button variant="secondary" type="button" onClick={onClose} disabled={submitting}>Cancelar</Button>
              <Button type="button" onClick={() => void confirm()} disabled={submitting || !acknowledged || count === 0}>
                {submitting ? "Confirmando…" : confirmLabel}
              </Button>
            </div>
          </footer>
        </div>
      ) : null}
    </Modal>
  );
}
