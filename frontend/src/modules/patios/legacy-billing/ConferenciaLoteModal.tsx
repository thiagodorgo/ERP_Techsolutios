import { useMemo, useRef, useState } from "react";
import { Alert, Button, Checkbox, Modal, Skeleton } from "../../../components/ui";
import { confirmLegacyBatch, LegacyBillingError } from "./legacy-billing.service";
import type { LegacyBatchCandidate, LegacyBatchResult, LegacyQueueQuery, LegacyQueueRow } from "./legacy-billing.types";
import { useLegacyQueue } from "./useLegacyBilling";

type Candidate = LegacyBatchCandidate & Pick<LegacyQueueRow, "vehiclePlate" | "vehicleModel" | "yardName">;
type Props = {
  query: LegacyQueueQuery;
  onClose: () => void;
};

export function ConferenciaLoteModal({ query, onClose }: Props) {
  const preview = useMemo(() => ({ ...query, batchCandidates: true }), [query]);
  const { context, data, rows, stale, forbidden, refresh } = useLegacyQueue(preview, true);
  const candidates = (data.batchCandidates ?? []).flatMap((candidate): Candidate[] => {
    const vehicle = data.items.find((row) => row.processId === candidate.processId);
    return vehicle ? [{ ...vehicle, ...candidate }] : [];
  });
  const [selectedOut, setSelectedOut] = useState<ReadonlySet<string>>(new Set());
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<LegacyBatchResult>();
  const [uncertain, setUncertain] = useState(false);
  const [denied, setDenied] = useState(false);
  const inFlight = useRef(false);
  const selected = candidates.filter((candidate) => !selectedOut.has(candidate.processId));
  const count = selected.length;
  const confirmLabel = `Confirmar ${count} ${count === 1 ? "veículo" : "veículos"}`;
  const accessible = !forbidden && !denied && (rows !== "ready" || data.canReviewBatch);

  function toggle(candidate: Candidate, checked: boolean) {
    setSelectedOut((current) => {
      const next = new Set(current);
      if (checked) next.delete(candidate.processId);
      else next.add(candidate.processId);
      return next;
    });
    setAcknowledged(false);
  }

  async function confirm() {
    if (inFlight.current || result || uncertain || !accessible || stale || !acknowledged || count === 0) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      setResult(await confirmLegacyBatch(context, selected));
    } catch (error) {
      if (error instanceof LegacyBillingError && error.status === 403) setDenied(true);
      else setUncertain(true);
    } finally {
      setSubmitting(false);
      inFlight.current = false;
    }
  }

  function retry() {
    setAcknowledged(false);
    setSelectedOut(new Set());
    void refresh();
  }

  return (
    <Modal title="Conferência em lote" open onClose={submitting ? undefined : onClose} size="lg">
      {!accessible ? (
        <Alert tone="danger" title="Acesso não permitido">
          Peça a conferência em lote a quem tem acesso à organização inteira e aos dados financeiros do sistema antigo.
        </Alert>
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
      {result ? (
        <div className="page-stack">
          <p role="status">{result.acceptedCount} {result.acceptedCount === 1 ? "veículo conferido" : "veículos conferidos"}.</p>
          {result.results.filter((item) => !item.accepted).map((item) => (
            <Alert key={item.processId} tone="warning" title={candidates.find((vehicle) => vehicle.processId === item.processId)?.vehiclePlate ?? "Veículo"}>
              {item.message}
            </Alert>
          ))}
          <Button type="button" onClick={onClose}>Fechar</Button>
        </div>
      ) : null}
      {accessible && rows === "ready" && !stale && !result && !uncertain ? candidates.length === 0 ? (
        <p>Nenhum veículo desta página bate com os dados do sistema antigo.</p>
      ) : (
        <div className="page-stack">
          <p>Confira os veículos desta página e desmarque os que quiser conferir individualmente.</p>
          <ul>
            {candidates.map((candidate) => (
              <li key={candidate.processId}>
                <Checkbox
                  name="batch_vehicle"
                  label={[candidate.vehiclePlate, candidate.vehicleModel, candidate.yardName].filter(Boolean).join(" · ") || "Veículo"}
                  checked={!selectedOut.has(candidate.processId)}
                  onChange={(event) => toggle(candidate, event.target.checked)}
                  disabled={submitting}
                />
                <span>{candidate.verdict === "billed_and_received" ? "Cobrado e recebido" : "Nada cobrado"}</span>
              </li>
            ))}
          </ul>
          <Checkbox label="Conferi a lista" name="batch_acknowledged" checked={acknowledged}
            disabled={submitting || count === 0} onChange={(event) => setAcknowledged(event.target.checked)} />
          <Button type="button" onClick={() => void confirm()} disabled={submitting || !acknowledged || count === 0}>
            {submitting ? "Confirmando…" : confirmLabel}
          </Button>
        </div>
      ) : null}
    </Modal>
  );
}
