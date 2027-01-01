import { useCallback, useEffect, useState } from "react";
import { Printer } from "lucide-react";

import { PhotoStrip, type PhotoStripItem } from "../../../../components/photo-strip";
import { DetailProp } from "../../../../components/patterns";
import { useInspectionPhoto } from "../../processes/useInspectionPhoto";
import { EVENT_LABELS, PRESENTATION_HISTORY_FIELDS, formatInstantDate, formatInstantDateTime, isAccessRefusal } from "../presentations.adapter";
import { fetchPresentationHistory, fetchRepairPhotos } from "../presentations.service";
import type { PresentationEvent, PresentationItem, PresentationsApiContext, RepairPhoto } from "../presentations.types";

// Histórico e fotos de reparo do detalhe: só o que o servidor devolve. Relê quando a obrigação muda (versão ou
// situação). Recusa de acesso avisa a página, que relê a lista e apaga tudo.
type Load<T> = { readonly status: "loading" } | { readonly status: "error" } | { readonly status: "ready"; readonly value: T };

function useLoad<T>(read: () => Promise<T>, onRefused: () => void) {
  const [load, setLoad] = useState<Load<T> & { readonly read: () => Promise<T> }>({ status: "loading", read });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoad({ status: "loading", read });
    read()
      .then((value) => { if (active) setLoad({ status: "ready", value, read }); })
      .catch((error: unknown) => {
        if (!active) return;
        setLoad({ status: "error", read });
        if (isAccessRefusal(error)) onRefused();
      });
    return () => { active = false; };
    // `onRefused` só avisa; a identidade da leitura é a função `read`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, attempt]);
  return {
    load: load.read === read ? load : { status: "loading" as const },
    retry: () => { setLoad({ status: "loading", read }); setAttempt((value) => value + 1); },
  };
}

function Failure({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <p className="pat-ab-detail-note">
      {message} <button type="button" className="pat-btn" onClick={onRetry}>Tentar de novo</button>
    </p>
  );
}

function SnapshotFields({ snapshot }: { readonly snapshot: NonNullable<PresentationEvent["snapshot"]> }) {
  return <div>{Object.entries(PRESENTATION_HISTORY_FIELDS).map(([field, label]) => {
    if (!Object.hasOwn(snapshot, field)) return null;
    const value = snapshot[field];
    const display = value == null ? "não informado ou indisponível" : value === "" ? "(vazio)"
      : field === "dueAt" || field === "releasedAt" ? formatInstantDate(value) : value;
    return <DetailProp key={field} label={label}>{display}</DetailProp>;
  })}</div>;
}

/** A impressão usa a mesma projeção do histórico, que o servidor já recortou e mascarou. */
export function PresentationHistorySheet({ events }: { readonly events: readonly PresentationEvent[] }) {
  return <article data-presentation-history-print="">
    <h2>Histórico de reapresentação</h2>
    {events.length === 0 ? <p>Nenhum registro no histórico.</p> : null}
    {events.map((event, index) => <section key={`${event.kind}:${index}`}>
      <h3>{EVENT_LABELS[event.kind]} · {event.at ? formatInstantDateTime(event.at) : "data não informada"}</h3>
      {event.version !== null ? <p>Versão {event.version}</p> : null}
      {event.originLabel ? <p>Origem: {event.originLabel}</p> : null}
      <p>Autor: {event.authorName ?? "não informado"}</p>
      {event.reason ? <p>Motivo: {event.reason}</p> : null}
      {event.proofId ? <p>Com comprovante anexado</p> : null}
      {event.snapshot ? <SnapshotFields snapshot={event.snapshot} /> : null}
    </section>)}
  </article>;
}

const HISTORY_PRINT_STYLE = `@page { size: A4; margin: 16mm; }
@media print {
  body * { visibility: hidden !important; }
  [data-presentation-history-print], [data-presentation-history-print] * { visibility: visible !important; }
  [data-presentation-history-print] { position: absolute; top: 0; left: 0; width: 100%; }
  [data-presentation-history-print] section { break-inside: avoid; }
}`;

function Events({ item, context, onRefused }: Props) {
  const read = useCallback(
    () => fetchPresentationHistory(context, item.processId, item.id),
    [context, item.processId, item.id, item.version, item.state],
  );
  const { load, retry } = useLoad(read, onRefused);
  const [printing, setPrinting] = useState(false);
  const [printFailed, setPrintFailed] = useState(false);
  useEffect(() => {
    if (!printing) return;
    try {
      if (load.status === "ready") window.print();
    } catch {
      setPrintFailed(true);
    } finally {
      setPrinting(false);
    }
  }, [printing, load]);
  return (
    <div className="pat-ab-detail-col" data-historico="">
      <span className="pat-ab-detail-label">Histórico</span>
      {load.status === "loading" ? <p className="pat-ab-detail-note" role="status">Carregando o histórico…</p> : null}
      {load.status === "error" ? <Failure message="Não foi possível carregar o histórico." onRetry={retry} /> : null}
      {load.status === "ready" && load.value.length === 0 ? <p className="pat-ab-detail-note">Nenhum registro no histórico.</p> : null}
      {load.status === "ready" && context.permissions?.includes("presentation:read") ? (
        <button type="button" className="pat-btn" disabled={printing} onClick={() => { setPrintFailed(false); setPrinting(true); }}>
          <Printer size={14} aria-hidden="true" /> Imprimir histórico
        </button>
      ) : null}
      {printFailed && load.status === "ready" ? <p role="alert">Não foi possível abrir a impressão. Tente de novo.</p> : null}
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
            {event.snapshot ? <details>
              <summary>Dados da versão {event.version}</summary>
              <SnapshotFields snapshot={event.snapshot} />
            </details> : null}
          </div>
        );
      }) : null}
      {printing && load.status === "ready" ? <>
        <style>{HISTORY_PRINT_STYLE}</style>
        <PresentationHistorySheet events={load.value} />
      </> : null}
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
export const DETAIL_COLUMNS_CLASS = "ondas-apresentacoes-colunas";

type Props = { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onRefused: () => void };

export function PresentationHistory(props: Props) {
  return (
    <div className={`pat-ab-detail-grid ${DETAIL_COLUMNS_CLASS}`}>
      <Events {...props} />
      {props.context.permissions?.includes("impound:read") ? <Photos {...props} /> : null}
    </div>
  );
}
