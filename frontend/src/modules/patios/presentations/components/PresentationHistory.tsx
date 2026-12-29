import { useCallback, useEffect, useState } from "react";

import { PhotoGallery, type GalleryPhoto } from "../../processes/components/InspectionPhotosPanel";
import { useInspectionPhoto } from "../../processes/useInspectionPhoto";
import { EVENT_LABELS, formatInstantDate, formatInstantDateTime, isAccessRefusal } from "../presentations.adapter";
import { fetchPresentationHistory, fetchRepairPhotos } from "../presentations.service";
import type { PresentationItem, PresentationsApiContext, RepairPhoto } from "../presentations.types";

// Histórico e fotos de reparo do detalhe: só o que o servidor devolve. Relê quando a obrigação muda (versão ou
// situação). Recusa de acesso avisa a página, que relê a lista e apaga tudo.
type Load<T> = { readonly status: "loading" } | { readonly status: "error" } | { readonly status: "ready"; readonly value: T };

function useLoad<T>(read: () => Promise<T>, onRefused: () => void) {
  const [load, setLoad] = useState<Load<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    read()
      .then((value) => { if (active) setLoad({ status: "ready", value }); })
      .catch((error: unknown) => {
        if (!active) return;
        setLoad({ status: "error" });
        if (isAccessRefusal(error)) onRefused();
      });
    return () => { active = false; };
    // `onRefused` só avisa; a identidade da leitura é a função `read`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, attempt]);
  return { load, retry: () => { setLoad({ status: "loading" }); setAttempt((value) => value + 1); } };
}

function Failure({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <p className="pat-ab-detail-note">
      {message} <button type="button" className="pat-btn" onClick={onRetry}>Tentar de novo</button>
    </p>
  );
}

function Events({ item, context, onRefused }: Props) {
  const read = useCallback(
    () => fetchPresentationHistory(context, item.processId, item.id),
    [context, item.processId, item.id, item.version, item.state],
  );
  const { load, retry } = useLoad(read, onRefused);
  return (
    <div className="pat-ab-detail-col" data-historico="">
      <span className="pat-ab-detail-label">Histórico</span>
      {load.status === "loading" ? <p className="pat-ab-detail-note" role="status">Carregando o histórico…</p> : null}
      {load.status === "error" ? <Failure message="Não foi possível carregar o histórico." onRetry={retry} /> : null}
      {load.status === "ready" && load.value.length === 0 ? <p className="pat-ab-detail-note">Nenhum registro no histórico.</p> : null}
      {load.status === "ready" ? load.value.map((event, index) => (
        <div key={`${event.kind}:${index}`}>
          <div className="pat-ab-detail-val">{`${EVENT_LABELS[event.kind]} · ${formatInstantDateTime(event.at)}`}</div>
          {event.originLabel ? <div className="pat-ab-detail-note">{`Origem: ${event.originLabel}`}</div> : null}
          {event.proofId ? <div className="pat-ab-detail-note">Com comprovante anexado</div> : null}
          {event.dueAt || event.reason ? (
            <div className="pat-ab-detail-note">{[event.dueAt ? `Prazo ${formatInstantDate(event.dueAt)}` : null, event.reason].filter(Boolean).join(" · ")}</div>
          ) : null}
        </div>
      )) : null}
    </div>
  );
}

const repairLabel = (index: number) => `Foto ${index + 1}`;
const asGalleryPhoto = (photo: RepairPhoto, index: number): GalleryPhoto => ({
  id: photo.id, fileUrl: photo.fileUrl, label: repairLabel(index), stageLabel: "Reparo", side: null,
  note: `${formatInstantDateTime(photo.createdAt)} · ${photo.uploadedByName ?? "Autor não identificado"}`,
});

function Thumb({ photo, context }: { readonly photo: RepairPhoto; readonly context: PresentationsApiContext }) {
  const { state } = useInspectionPhoto(photo.fileUrl, context);
  if (state.status === "ready") return <img src={state.url} alt="" loading="lazy" />;
  return <span>{state.status === "loading" ? "Carregando…" : "Prévia indisponível"}</span>;
}

function Photos({ item, context, onRefused }: Props) {
  const read = useCallback(
    () => fetchRepairPhotos(context, item.processId, item.id),
    [context, item.processId, item.id, item.version, item.state],
  );
  const { load, retry } = useLoad(read, onRefused);
  const [openId, setOpenId] = useState<string | null>(null);
  const photos = load.status === "ready" ? load.value : [];
  const openIndex = photos.findIndex((photo) => photo.id === openId);
  return (
    <div className="pat-ab-detail-col" data-fotos-reparo="">
      <span className="pat-ab-detail-label">Fotos do reparo</span>
      {load.status === "loading" ? <p className="pat-ab-detail-note" role="status">Carregando as fotos…</p> : null}
      {load.status === "error" ? <Failure message="Não foi possível carregar as fotos." onRetry={retry} /> : null}
      {load.status === "ready" && photos.length === 0 ? <p className="pat-ab-detail-note">Nenhuma foto de reparo enviada.</p> : null}
      {photos.length > 0 ? (
        <div className="inspection-photos__thumbs">
          {photos.map((photo, index) => (
            <button key={photo.id} type="button" aria-label={`Abrir foto do reparo ${index + 1}`} onClick={() => setOpenId(photo.id)}>
              <Thumb photo={photo} context={context} />
              <span className="inspection-photos__caption">{repairLabel(index)}</span>
            </button>
          ))}
        </div>
      ) : null}
      {openIndex >= 0 ? <PhotoGallery photos={photos.map(asGalleryPhoto)} index={openIndex} context={context} onIndex={(index) => setOpenId(photos[index]?.id ?? null)} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}

// Colunas que descem em tela estreita (924 px) em vez de espremer o texto.
export const DETAIL_COLUMNS = { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))" } as const;

type Props = { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onRefused: () => void };

export function PresentationHistory(props: Props) {
  return (
    <div className="pat-ab-detail-grid" style={DETAIL_COLUMNS}>
      <Events {...props} />
      {props.context.permissions?.includes("impound:read") ? <Photos {...props} /> : null}
    </div>
  );
}
