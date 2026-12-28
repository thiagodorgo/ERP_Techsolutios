import { Camera, ChevronDown, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { Alert, Button, Card, EmptyState, Skeleton } from "../../../../components/ui";
import { VehicleDrawing, VehiclePositionEmpty, vehicleDrawingSide, type VehicleDrawingSide } from "../../../../components/vehicle-drawing";
import type { Appearance } from "../../../appearance";
import { canUploadInspectionPhotoStage, PhotoThumb } from "../../processes/components/InspectionPhotosPanel";
import { shortPositionLabel } from "../../processes/inspection-photos.labels";
import { formatDateTime } from "../../processes/processes.adapter";
import {
  getInspection,
  invalidateInspectionPhoto,
  uploadInspectionPhoto,
} from "../../processes/processes.service";
import type {
  InspectionPhotoItem,
  InspectionPhotoPositionDescriptor,
  InspectionView,
  ProcessesApiContext,
} from "../../processes/processes.types";
import { useInspectionPhoto } from "../../processes/useInspectionPhoto";
import type { ReleaseApiContext } from "../release.types";

export type ExitPhotoRow = {
  readonly position: InspectionPhotoPositionDescriptor;
  readonly photos: readonly InspectionPhotoItem[];
};

export type FotosSaidaRenderState = {
  readonly status: "loading" | "error" | "ready";
  readonly rows: readonly ExitPhotoRow[];
  readonly stale: boolean;
  readonly canUpload: boolean;
  readonly canInvalidate: boolean;
  readonly busy: boolean;
  readonly pendingFile: File | null;
  readonly actionError: string | null;
  readonly selectedPosition: string | null;
  readonly expandedPhotoId: string | null;
  readonly invalidationPhotoId: string | null;
  readonly invalidationReason: string;
};

type FotosSaidaHandlers = {
  readonly onRetry: () => void;
  readonly onSelectPosition: (position: string) => void;
  readonly onTogglePhoto: (photoId: string) => void;
  readonly onChooseFile: (file: File | null) => void;
  readonly onUpload: () => void;
  readonly onStartInvalidation: (photoId: string) => void;
  readonly onInvalidationReasonChange: (reason: string) => void;
  readonly onInvalidate: () => void;
};

type UploadInspectionPhoto = typeof uploadInspectionPhoto;
type InvalidateInspectionPhoto = typeof invalidateInspectionPhoto;
const panelBody: CSSProperties = { display: "flex", flexDirection: "column", gap: 12 };
const grid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: 12 };
const list: CSSProperties = { display: "flex", flexDirection: "column", gap: 8 };
const split: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: 12 };
const card: CSSProperties = { border: "1px solid var(--ps-fio)", borderRadius: 10, padding: 12, minWidth: 0 };
const touchButton: CSSProperties = { minHeight: 44, width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, textAlign: "left" };
const photoButton: CSSProperties = { ...touchButton, alignItems: "flex-end", border: 0, background: "transparent", padding: "8px 0", cursor: "pointer" };
const preview: CSSProperties = { width: "100%", maxHeight: 240, objectFit: "contain", borderRadius: 8, background: "var(--ps-superficie-2)" };
const actions: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "end", gap: 8, marginTop: 10 };

export function groupExitPhotos(view: InspectionView): ExitPhotoRow[] {
  if (!view) return [];
  const exitPhotos = view.photos.filter((photo) => photo.stage === "EXIT");
  const descriptors = view.positions.filter((position) => position.stage === "EXIT");
  const known = new Set(descriptors.map((position) => position.code));
  const orphanDescriptors = exitPhotos
    .filter((photo) => photo.position && !known.has(photo.position))
    .map((photo) => photo.position as string)
    .filter((position, index, all) => all.indexOf(position) === index)
    .map<InspectionPhotoPositionDescriptor>((code) => ({
      stage: "EXIT",
      code,
      label: code,
      howTo: "Confira a foto registrada nesta posição.",
      recommended: false,
      compareKey: null,
    }));

  return [...descriptors, ...orphanDescriptors].map((position) => ({
    position,
    photos: exitPhotos.filter((photo) => photo.position === position.code),
  }));
}

export function canUploadExitPhoto(permissions: readonly string[]): boolean {
  return canUploadInspectionPhotoStage("EXIT", permissions);
}

export function performExitPhotoUpload(
  context: ProcessesApiContext,
  processId: string,
  position: string,
  file: File,
  upload: UploadInspectionPhoto = uploadInspectionPhoto,
) {
  return upload(context, processId, "EXIT", position, file);
}

export function performExitPhotoInvalidation(
  context: ProcessesApiContext,
  processId: string,
  photoId: string,
  reason: string,
  invalidate: InvalidateInspectionPhoto = invalidateInspectionPhoto,
) {
  return invalidate(context, processId, photoId, reason);
}

export async function submitExitPhoto(
  context: ProcessesApiContext,
  processId: string,
  position: string,
  file: File,
  upload: UploadInspectionPhoto = uploadInspectionPhoto,
): Promise<{ readonly ok: boolean; readonly error: string | null; readonly pendingFile: File | null }> {
  try {
    await performExitPhotoUpload(context, processId, position, file, upload);
    return { ok: true, error: null, pendingFile: null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Não foi possível enviar a foto.",
      pendingFile: file,
    };
  }
}

export function FotosSaidaPanel({ processId, context }: { readonly processId: string; readonly context: ReleaseApiContext }) {
  if (!context.permissions?.includes("screen:patios:processo:fotos")) return null;
  return <FotosSaidaPanelContent processId={processId} context={context} />;
}

function FotosSaidaPanelContent({ processId, context }: { readonly processId: string; readonly context: ReleaseApiContext }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [appearance, setAppearance] = useState<Appearance>("A");
  const [view, setView] = useState<InspectionView | undefined>(undefined);
  const viewRef = useRef<InspectionView | undefined>(undefined);
  const [status, setStatus] = useState<FotosSaidaRenderState["status"]>("loading");
  const [stale, setStale] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [selectedPosition, setSelectedPosition] = useState<string | null>(null);
  const [expandedPhotoId, setExpandedPhotoId] = useState<string | null>(null);
  const [invalidationPhotoId, setInvalidationPhotoId] = useState<string | null>(null);
  const [invalidationReason, setInvalidationReason] = useState("");

  const load = useCallback(async (preserveCurrent: boolean) => {
    if (!preserveCurrent) setStatus("loading");
    try {
      const next = await getInspection(context, processId);
      viewRef.current = next;
      setView(next);
      setStatus("ready");
      setStale(false);
      setActionError(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível carregar as fotos de saída.";
      if (preserveCurrent && viewRef.current !== undefined) {
        setStale(true);
        setActionError(message);
      } else {
        setStatus("error");
        setActionError(message);
      }
    }
  }, [context, processId]);

  useEffect(() => {
    void load(false);
  }, [load]);
  useEffect(() => {
    const inherited = panelRef.current?.parentElement?.closest<HTMLElement>("[data-aparencia]")?.dataset.aparencia;
    if (inherited === "A" || inherited === "B" || inherited === "C") setAppearance(inherited);
  }, []);

  const rows = useMemo(() => groupExitPhotos(view ?? null), [view]);
  useEffect(() => {
    if (selectedPosition && rows.some((row) => row.position.code === selectedPosition)) return;
    setSelectedPosition(rows[0]?.position.code ?? null);
  }, [rows, selectedPosition]);

  const chooseFile = (file: File | null) => {
    setActionError(null);
    if (!file) return setPendingFile(null);
    if (file.size > 10 * 1024 * 1024) return setActionError("O arquivo deve ter no máximo 10 MB.");
    if (!["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(file.type)) {
      return setActionError("Use uma imagem JPG, PNG, WEBP ou um arquivo PDF.");
    }
    setPendingFile(file);
  };

  const doUpload = async () => {
    if (!pendingFile || !selectedPosition || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await submitExitPhoto(context, processId, selectedPosition, pendingFile);
      setActionError(result.error);
      setPendingFile(result.pendingFile);
      if (result.ok) await load(true);
    } finally {
      setBusy(false);
    }
  };

  const doInvalidate = async () => {
    if (!invalidationPhotoId || !invalidationReason.trim() || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await performExitPhotoInvalidation(context, processId, invalidationPhotoId, invalidationReason.trim());
      setInvalidationPhotoId(null);
      setInvalidationReason("");
      setExpandedPhotoId(null);
      await load(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Não foi possível invalidar a foto.");
    } finally {
      setBusy(false);
    }
  };

  const renderState: FotosSaidaRenderState = {
    status,
    rows,
    stale,
    canUpload: canUploadExitPhoto(context.permissions ?? []),
    canInvalidate: context.permissions?.includes("screen:patios:processo:fotos:invalidar") ?? false,
    busy,
    pendingFile,
    actionError,
    selectedPosition,
    expandedPhotoId,
    invalidationPhotoId,
    invalidationReason,
  };

  return (
    <div ref={panelRef}>
      <FotosSaidaPanelView
        appearance={appearance}
        state={renderState}
        context={context}
        handlers={{
          onRetry: () => void load(viewRef.current !== undefined),
          onSelectPosition: setSelectedPosition,
          onTogglePhoto: (photoId) => setExpandedPhotoId((current) => current === photoId ? null : photoId),
          onChooseFile: chooseFile,
          onUpload: () => void doUpload(),
          onStartInvalidation: setInvalidationPhotoId,
          onInvalidationReasonChange: setInvalidationReason,
          onInvalidate: () => void doInvalidate(),
        }}
      />
    </div>
  );
}

export function FotosSaidaPanelView({
  appearance,
  state,
  handlers,
  context = {},
}: {
  readonly appearance: Appearance;
  readonly state: FotosSaidaRenderState;
  readonly handlers: FotosSaidaHandlers;
  readonly context?: ProcessesApiContext;
}) {
  if (state.status === "loading") {
    return <Card title="Fotos de saída"><Skeleton lines={4} /></Card>;
  }
  if (state.status === "error") {
    return (
      <Card title="Fotos de saída">
        <Alert title="Não foi possível carregar as fotos de saída" tone="danger">
          {state.actionError ?? "Tente novamente."} <Button type="button" size="sm" variant="secondary" onClick={handlers.onRetry}>Tentar novamente</Button>
        </Alert>
      </Card>
    );
  }

  const selected = state.rows.find((row) => row.position.code === state.selectedPosition) ?? state.rows[0];
  const photoCount = state.rows.reduce((total, row) => total + row.photos.length, 0);
  const renderRow = (row: ExitPhotoRow) => (
    <ExitPhotoPosition
      key={row.position.code}
      row={row}
      context={context}
      state={state}
      handlers={handlers}
      compact={appearance === "B"}
    />
  );

  return (
    <Card title="Fotos de saída">
      <div data-aparencia={appearance} style={panelBody}>
        <p style={{ margin: 0, color: "var(--ps-texto-mudo)" }}>Registre a condição do veículo na retirada. Estas fotos não bloqueiam a liberação.</p>
        {state.stale ? <Alert title="Dados desatualizados" tone="warning">A última atualização falhou. Os dados anteriores continuam visíveis. <Button type="button" size="sm" variant="secondary" onClick={handlers.onRetry}>Atualizar</Button></Alert> : null}
        {state.actionError ? <Alert title="A ação não foi concluída" tone="danger">{state.actionError}</Alert> : null}
        {photoCount === 0 ? <EmptyState title="Nenhuma foto de saída registrada" detail="Escolha uma posição para adicionar a primeira foto da retirada." /> : null}

        {state.rows.length > 0 && appearance === "A" ? <div style={grid}>{state.rows.map(renderRow)}</div> : null}
        {state.rows.length > 0 && appearance === "B" ? <div style={list}>{state.rows.map(renderRow)}</div> : null}
        {state.rows.length > 0 && appearance === "C" ? (
          <div style={split}>
            <div style={list} aria-label="Posições das fotos de saída">
              {state.rows.map((row) => (
                <Button key={row.position.code} type="button" variant={row.position.code === selected?.position.code ? "primary" : "secondary"} onClick={() => handlers.onSelectPosition(row.position.code)}>
                  {row.position.label} · {row.photos.length}
                </Button>
              ))}
            </div>
            <div>{selected ? renderRow(selected) : null}</div>
          </div>
        ) : null}

        {state.canUpload && state.rows.length > 0 ? (
          <div style={{ ...card, ...actions }}>
            <label className="ui-field" style={{ flex: "1 1 230px" }}>
              <span>Adicionar foto de saída</span>
              <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event) => handlers.onChooseFile(event.currentTarget.files?.[0] ?? null)} />
              <small>{state.pendingFile ? state.pendingFile.name : "Nenhum arquivo escolhido"}</small>
            </label>
            <label className="ui-field" style={{ minWidth: 180 }}>
              <span>Posição</span>
              <select value={state.selectedPosition ?? ""} onChange={(event) => handlers.onSelectPosition(event.currentTarget.value)}>
                {state.rows.map((row) => <option key={row.position.code} value={row.position.code}>{row.position.label}</option>)}
              </select>
            </label>
            <Button type="button" disabled={!state.pendingFile || !state.selectedPosition || state.busy} onClick={handlers.onUpload}>
              <Camera size={16} aria-hidden /> {state.busy ? "Enviando…" : "Enviar foto"}
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function ExitPhotoPosition({
  row,
  context,
  state,
  handlers,
  compact,
}: {
  readonly row: ExitPhotoRow;
  readonly context: ProcessesApiContext;
  readonly state: FotosSaidaRenderState;
  readonly handlers: FotosSaidaHandlers;
  readonly compact: boolean;
}) {
  const side = vehicleDrawingSide(row.position);
  const count = row.photos.length === 0 ? "Sem foto" : `${row.photos.length} ${row.photos.length === 1 ? "foto" : "fotos"}`;
  if (compact) {
    const photo = row.photos[0];
    const open = photo ? state.expandedPhotoId === photo.id : false;
    const invalidating = photo ? state.invalidationPhotoId === photo.id : false;
    const summary = `${row.position.label} · ${count}${photo ? ` · ${formatDateTime(photo.createdAt)} · ${photo.uploadedByName ?? "Autor não identificado"}` : ""}`;
    return (
      <article
        data-appearance-b-row="true"
        style={{ ...card, padding: 0, border: 0, boxShadow: "inset 0 0 0 1px var(--ps-fio)", overflow: "hidden" }}
      >
        <button
          type="button"
          style={{ ...touchButton, height: 44, maxHeight: 44, padding: "0 12px", border: 0, background: "transparent", cursor: photo ? "pointer" : "default" }}
          aria-expanded={photo ? open : undefined}
          disabled={!photo}
          onClick={() => photo && handlers.onTogglePhoto(photo.id)}
        >
          <span
            title={summary}
            style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {summary}
          </span>
          {photo ? <ChevronDown size={16} aria-hidden /> : side ? <VehicleDrawing side={side} /> : null}
        </button>
        {photo && open ? (
          <div style={{ ...panelBody, borderTop: "1px solid var(--ps-fio)", padding: 12 }}>
            <PhotoPreview photo={photo} label={row.position.label} side={side} context={context} />
            {state.canInvalidate ? (
              invalidating ? (
                <div style={panelBody}>
                  <label className="ui-field">
                    <span>Motivo da invalidação</span>
                    <input className="ui-input" value={state.invalidationReason} onChange={(event) => handlers.onInvalidationReasonChange(event.currentTarget.value)} />
                  </label>
                  <Button type="button" variant="danger" disabled={!state.invalidationReason.trim() || state.busy} onClick={handlers.onInvalidate}>
                    <XCircle size={16} aria-hidden /> {state.busy ? "Invalidando…" : "Confirmar invalidação"}
                  </Button>
                </div>
              ) : <Button type="button" variant="secondary" onClick={() => handlers.onStartInvalidation(photo.id)}>Invalidar foto</Button>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  }

  return (
    <article style={{ ...card, padding: 12 }}>
      <header>
        <strong title={row.position.label}>{row.position.label}</strong>
        {row.photos.length > 0 || !side ? <p style={{ margin: "2px 0 0", fontSize: 13, color: "var(--ps-texto-mudo)" }}>{count}</p> : null}
      </header>
      {!compact ? <p style={{ fontSize: 13 }}>{row.position.howTo}</p> : null}
      {row.photos.length === 0 ? side && <VehiclePositionEmpty side={side} label={shortPositionLabel(row.position.label)} showLabel={false} size="fill" /> : row.photos.map((photo) => {
        const open = state.expandedPhotoId === photo.id;
        const invalidating = state.invalidationPhotoId === photo.id;
        return (
          <div key={photo.id} style={{ marginTop: 8 }}>
            <button type="button" style={photoButton} aria-expanded={open} onClick={() => handlers.onTogglePhoto(photo.id)}>
              <span className="exit-photo__open">
                {open ? null : <PhotoThumb path={photo.fileUrl} label={shortPositionLabel(row.position.label)} side={side} context={context} />}
                <small>{formatDateTime(photo.createdAt)} · {photo.uploadedByName ?? "Autor não identificado"}</small>
              </span>
              <ChevronDown size={16} aria-hidden />
            </button>
            {open ? (
              <div style={panelBody}>
                <PhotoPreview photo={photo} label={row.position.label} side={side} context={context} />
                {state.canInvalidate ? (
                  invalidating ? (
                    <div style={panelBody}>
                      <label className="ui-field">
                        <span>Motivo da invalidação</span>
                        <input className="ui-input" value={state.invalidationReason} onChange={(event) => handlers.onInvalidationReasonChange(event.currentTarget.value)} />
                      </label>
                      <Button type="button" variant="danger" disabled={!state.invalidationReason.trim() || state.busy} onClick={handlers.onInvalidate}>
                        <XCircle size={16} aria-hidden /> {state.busy ? "Invalidando…" : "Confirmar invalidação"}
                      </Button>
                    </div>
                  ) : <Button type="button" variant="secondary" onClick={() => handlers.onStartInvalidation(photo.id)}>Invalidar foto</Button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </article>
  );
}

function PhotoPreview({ photo, label, side, context }: { readonly photo: InspectionPhotoItem; readonly label: string; readonly side: VehicleDrawingSide | null; readonly context: ProcessesApiContext }) {
  const { state, retry } = useInspectionPhoto(photo.fileUrl, context);
  if (state.status === "loading") return <Skeleton lines={2} />;
  if (state.status === "error") {
    return (
      <VehiclePositionEmpty side={side} label={shortPositionLabel(label)} showLabel={false} size="fill" status="Foto não disponível">
        <span className="vehicle-empty__status">{state.message}</span>
        <Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar novamente</Button>
      </VehiclePositionEmpty>
    );
  }
  if (photo.fileUrl.toLowerCase().includes(".pdf")) return <a href={state.url} target="_blank" rel="noreferrer">Abrir documento da foto</a>;
  return <img src={state.url} alt={`Foto de saída: ${shortPositionLabel(label)}`} style={preview} />;
}

export default FotosSaidaPanel;
