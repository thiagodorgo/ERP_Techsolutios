import { useCallback, useEffect, useState } from "react";

import { PhotoStrip, type PhotoStripItem } from "../../../../components/photo-strip";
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
      {load.status === "ready" ? load.value.map((event, index) => {
        const date = formatInstantDateTime(event.at);
        return (
          <div key={`${event.kind}:${index}`}>
            <div className="pat-ab-detail-note">
              {EVENT_LABELS[event.kind]} · {date === "—" ? "data não informada" : date}
            </div>
            {event.originLabel ? <div className="pat-ab-detail-note">Origem: {event.originLabel}</div> : null}
            <div className="pat-ab-detail-note">Autor: {event.authorName ?? "não informado"}</div>
            {event.proofId ? <div className="pat-ab-detail-note">Com comprovante anexado</div> : null}
            {event.dueAt || event.reason ? (
              <div className="pat-ab-detail-note">{[event.dueAt ? `Prazo ${formatInstantDate(event.dueAt)}` : null, event.reason].filter(Boolean).join(" · ")}</div>
            ) : null}
          </div>
        );
      }) : null}
    </div>
  );
}

function PhotoSource({ photo, context, onSource }: {
  readonly photo: RepairPhoto;
  readonly context: PresentationsApiContext;
  readonly onSource: (id: string, src: string | null | undefined) => void;
}) {
  const { state } = useInspectionPhoto(photo.fileUrl, context);
  const source = state.status === "ready" ? state.url : state.status === "error" ? null : undefined;
  useEffect(() => { onSource(photo.id, source); }, [onSource, photo.id, source]);
  return null;
}

function RepairPhotoStrip({ photos, context }: {
  readonly photos: readonly RepairPhoto[];
  readonly context: PresentationsApiContext;
}) {
  const [sources, setSources] = useState<Readonly<Record<string, string | null | undefined>>>({});
  const onSource = useCallback((id: string, src: string | null | undefined) => {
    setSources((current) => current[id] === src ? current : { ...current, [id]: src });
  }, []);
  const items: PhotoStripItem[] = photos.map((photo, index) => ({
    id: photo.id,
    caption: `Foto ${index + 1} · ${formatInstantDateTime(photo.createdAt)} · ${photo.uploadedByName ?? "Autor não identificado"}`,
    src: sources[photo.id],
    emptyStatus: "Foto indisponível",
  }));
  return <>
    {photos.map((photo) => <PhotoSource key={photo.id} photo={photo} context={context} onSource={onSource} />)}
    <PhotoStrip items={items} label="Fotos do reparo" />
  </>;
}

function Photos({ item, context, onRefused }: Props) {
  const read = useCallback(
    () => fetchRepairPhotos(context, item.processId, item.id),
    [context, item.processId, item.id, item.version, item.state],
  );
  const { load, retry } = useLoad(read, onRefused);
  const photos = load.status === "ready" ? load.value : [];
  return (
    <div className="pat-ab-detail-col" data-fotos-reparo="">
      <span className="pat-ab-detail-label">Fotos do reparo</span>
      {load.status === "loading" ? <p className="pat-ab-detail-note" role="status">Carregando as fotos…</p> : null}
      {load.status === "error" ? <Failure message="Não foi possível carregar as fotos." onRetry={retry} /> : null}
      {load.status === "ready" && photos.length === 0 ? <p className="pat-ab-detail-note">Nenhuma foto de reparo enviada.</p> : null}
      {photos.length > 0 ? (
        <RepairPhotoStrip key={JSON.stringify(photos.map(({ id, fileUrl }) => [id, fileUrl]))} photos={photos} context={context} />
      ) : null}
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
