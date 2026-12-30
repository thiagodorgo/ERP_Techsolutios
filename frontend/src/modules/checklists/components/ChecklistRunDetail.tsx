import { Link, useNavigate } from "react-router-dom";

import { DetailProp } from "../../../components/patterns";
import { PhotoStrip, type PhotoStripItem } from "../../../components/photo-strip";
import { Button, Skeleton } from "../../../components/ui";
import { downloadChecklistAttachment } from "../checklist-attachments.service";
import { formatCollectionFuel, formatCollectionOdometer } from "../collection-instruments";
import type { OverviewItem, OverviewPhoto, RunOverview } from "../checklist-overview";
import type { ChecklistApiContext } from "../types";
import { useEvidenceSources } from "./ChecklistEvidencePhotos";
import { ChecklistRunPrintAction } from "./ChecklistRunPrintAction";

export const checklistRunViewPath = (runId: string) => `/operations/checklists/vistoria/${encodeURIComponent(runId)}`;

export type RunDetailState = { readonly data?: RunOverview; readonly failed?: boolean };

const SIGNATURE: Record<RunOverview["signature"], string> = { done: "Recebida", missing: "Falta", not_required: "Não exigida" };
const STAGE = { before: "Antes", after: "Depois" } as const;
const stageRank = (photo: OverviewPhoto) => (photo.stage === "before" ? 0 : photo.stage === "after" ? 1 : 2);

/** As fotos na faixa, separadas em Antes e Depois quando houver; a que falta vira um lugar marcado. */
export function toStripItems(photos: readonly OverviewPhoto[], sources: Readonly<Record<string, string | null | undefined>>): PhotoStripItem[] {
  const staged = photos.some((photo) => photo.stage);
  return [...photos]
    .sort((a, b) => stageRank(a) - stageRank(b))
    .map((photo) => ({
      id: photo.id,
      caption: photo.label,
      group: staged ? (photo.stage ? STAGE[photo.stage] : "Outras") : undefined,
      src: photo.status === "missing" ? null : sources[photo.id],
      emptyStatus: photo.status === "available" ? "Foto não disponível" : undefined,
    }));
}

function RunPhotos({ context, runId, photos, label }: { readonly context: ChecklistApiContext; readonly runId: string; readonly photos: readonly OverviewPhoto[]; readonly label: string }) {
  const sources = useEvidenceSources(
    photos.filter((photo) => photo.status === "available"),
    (photo) => downloadChecklistAttachment(context, runId, photo.id),
  );
  return <PhotoStrip title="Fotos" items={toStripItems(photos, sources)} label={label} />;
}

export function ChecklistRunDetail({
  context,
  item,
  state,
  startedLabel,
  canReadRun,
  canSeeWorkOrder,
  canSeeProcess,
  onRetry,
}: {
  readonly context: ChecklistApiContext;
  readonly item: OverviewItem;
  readonly state: RunDetailState | undefined;
  readonly startedLabel?: string;
  readonly canReadRun: boolean;
  readonly canSeeWorkOrder: boolean;
  readonly canSeeProcess: boolean;
  readonly onRetry: () => void;
}) {
  const navigate = useNavigate();
  const data = state?.data;

  if (!data) {
    return state?.failed ? (
      <div className="pat-ab-detail-content" role="alert">
        <p className="ckl-muted">Não foi possível carregar os detalhes desta vistoria.</p>
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
            Tentar de novo
          </Button>
        </div>
      </div>
    ) : (
      <Skeleton lines={3} />
    );
  }

  const workOrderId = data.workOrderId ?? item.workOrderId;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid ckl-run-detail">
        <div className="pat-ab-detail-col">
          <h3 className="ckl-run-detail__title">Veículo</h3>
          {data.vehicle?.plate ? <DetailProp label="Placa">{data.vehicle.plate}</DetailProp> : null}
          <DetailProp label="Modelo">{data.vehicle?.model ?? "—"}</DetailProp>
          <DetailProp label="Cor">{data.vehicle?.color ?? "—"}</DetailProp>
          {data.collectionInstruments ? <>
            <DetailProp label="Hodômetro">{formatCollectionOdometer(data.collectionInstruments.odometerKm)}</DetailProp>
            <DetailProp label="Combustível">{formatCollectionFuel(data.collectionInstruments.fuelLevel)}</DetailProp>
          </> : null}
          <div className="ckl-run-detail__narrow">
            <DetailProp label="Técnico">{item.technicianName ?? "—"}</DetailProp>
            <DetailProp label="Pátio">{item.yardName ?? "—"}</DetailProp>
            {startedLabel ? <DetailProp label="Início">{startedLabel}</DetailProp> : null}
          </div>
        </div>
        <div className="pat-ab-detail-col">
          <h3 className="ckl-run-detail__title">Respostas</h3>
          <DetailProp label="Respondidas">{`${data.answered} de ${data.total}`}</DetailProp>
          <DetailProp label="Avarias">{data.damages ? `${data.damages} ${data.damages === 1 ? "marcada" : "marcadas"}` : "Nenhuma"}</DetailProp>
          <DetailProp label="Assinatura">{data.signatureRefused ? "Recusada" : SIGNATURE[data.signature] ?? "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col ckl-run-detail__photos">
          {data.photos.length > 0 ? (
            <RunPhotos context={context} runId={data.runId} photos={data.photos} label={`Fotos da vistoria ${item.workOrderCode ?? item.checklistName}`} />
          ) : (
            <>
              <h3 className="ckl-run-detail__title">Fotos</h3>
              <p className="ckl-muted">Nenhuma foto nesta vistoria.</p>
            </>
          )}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {data.canOpen && canReadRun ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={() => navigate(checklistRunViewPath(data.runId))}>
            Abrir
          </button>
        ) : null}
        {workOrderId && canSeeWorkOrder ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => navigate(`/work-orders/${encodeURIComponent(workOrderId)}`)}>
            Ver OS
          </Button>
        ) : null}
        {data.processId && canSeeProcess ? (
          <Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(data.processId)}`}>
            Ver processo
          </Link>
        ) : null}
        {data.canPrint && canReadRun ? <ChecklistRunPrintAction context={context} runId={data.runId} size="sm" /> : null}
      </div>
    </div>
  );
}
