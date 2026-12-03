import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Expand,
  ImagePlus,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Alert, Button, Chip, EmptyState, Modal } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { formatDateTime } from "../processes.adapter";
import {
  invalidateInspectionPhoto,
  listInspectionPhotoHistory,
  uploadInspectionPhoto,
} from "../processes.service";
import type {
  InspectionPhotoHistoryItem,
  InspectionPhotoItem,
  InspectionPhotoPositionDescriptor,
  InspectionPhotoStage,
  InspectionView,
  ProcessesApiContext,
} from "../processes.types";
import { useInspectionPhoto } from "../useInspectionPhoto";

type PhotoFilter = "all" | "missing" | "duplicate" | "invalidated";

const FALLBACK_STAGE_LABELS: Record<InspectionPhotoStage, string> = {
  ENTRY: "Entrada",
  EXIT: "Saída",
  DOCUMENTS: "Documentos",
  REPAIRS: "Reparos",
};

export function InspectionPhotosPanel({
  processId,
  view,
  context,
  onChanged,
}: {
  readonly processId: string;
  readonly view: InspectionView;
  readonly context: ProcessesApiContext;
  readonly onChanged: () => void;
}) {
  const { session } = useAuth();
  const preferenceKey = `patios:fotos:${session?.user.id ?? "anonimo"}:${processId}`;
  const [stage, setStage] = useState<InspectionPhotoStage>(() => readPreference(preferenceKey).stage);
  const [filter, setFilter] = useState<PhotoFilter>(() => readPreference(preferenceKey).filter);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [history, setHistory] = useState<InspectionPhotoHistoryItem[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => writePreference(preferenceKey, { stage, filter }), [filter, preferenceKey, stage]);
  useEffect(() => {
    let active = true;
    void listInspectionPhotoHistory(context, processId)
      .then((items) => { if (active) { setHistory(items); setHistoryError(null); } })
      .catch((error: unknown) => { if (active) setHistoryError(error instanceof Error ? error.message : "Não foi possível carregar o histórico."); });
    return () => { active = false; };
  }, [context, processId, view?.photos.length]);

  const data = useMemo(() => view ? buildInspectionPhotoRows(view, stage, history) : null, [history, stage, view]);
  const visibleRows = data?.rows.filter((row) => {
    if (filter === "missing") return row.required && row.photos.length === 0;
    if (filter === "duplicate") return row.photos.some((photo) => photo.duplicate);
    if (filter === "invalidated") return row.invalidated.length > 0;
    return true;
  }) ?? [];
  const canUpload = canUploadInspectionPhotoStage(stage, context.permissions ?? []);
  const canInvalidate = context.permissions?.includes("screen:patios:processo:fotos:invalidar") ?? false;
  useEffect(() => {
    if (!expanded) return;
    const target = document.querySelector<HTMLElement>(`[data-photo-position="${expanded}"]`);
    target?.focus();
  }, [expanded, stage]);

  if (!(context.permissions?.includes("impound:read") ?? false)) {
    return <EmptyState title="Sem acesso às fotos" detail="Seu perfil não tem permissão para consultar as fotos deste processo." />;
  }

  if (!view || !data) {
    return <EmptyState title="Fotos ainda indisponíveis" detail="Registre a vistoria de recepção para organizar as fotos por etapa e posição." />;
  }

  const changeStage = (next: InspectionPhotoStage) => {
    setStage(next);
    setFilter("all");
    setExpanded(null);
  };
  const goToFirstMissing = () => {
    if (!data.firstMissingEntry) return;
    setStage("ENTRY");
    setFilter("all");
    setExpanded(data.firstMissingEntry.code);
  };
  const doUpload = async (position: string) => {
    if (!pendingFile) return;
    setBusy(true);
    setActionError(null);
    try {
      await uploadInspectionPhoto(context, processId, stage, position, pendingFile);
      setPendingFile(null);
      const nextMissing = data.rows.find((row) => row.required && row.photos.length === 0 && row.position.code !== position);
      setExpanded(nextMissing?.position.code ?? position);
      onChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Não foi possível enviar a foto.");
    } finally {
      setBusy(false);
    }
  };
  const chooseFile = (file: File | null) => {
    setActionError(null);
    if (!file) return setPendingFile(null);
    if (file.size > 10 * 1024 * 1024) {
      setPendingFile(null);
      return setActionError("O arquivo deve ter no máximo 10 MB.");
    }
    const allowed = stage === "ENTRY"
      ? ["image/jpeg", "image/png", "image/webp"]
      : ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    if (!allowed.includes(file.type)) {
      setPendingFile(null);
      return setActionError(stage === "ENTRY" ? "Use uma imagem JPG, PNG ou WEBP." : "Use uma imagem JPG, PNG, WEBP ou PDF.");
    }
    setPendingFile(file);
  };
  const doInvalidate = async (photoId: string) => {
    if (!reason.trim()) return;
    setBusy(true);
    setActionError(null);
    try {
      await invalidateInspectionPhoto(context, processId, photoId, reason.trim());
      setReason("");
      onChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Não foi possível invalidar a foto.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="inspection-photos">
      <header className="inspection-photos__heading">
        <div>
          <h3>Fotos do veículo</h3>
          <p>Organizadas por etapa e posição, com trilha de envio e invalidação.</p>
        </div>
        <Chip tone={data.missingRequired === 0 ? "success" : "danger"}>
          {data.missingRequired === 0 ? "Obrigatórias completas" : `${data.missingRequired} obrigatória(s) pendente(s)`}
        </Chip>
      </header>

      <div className="inspection-photos__tabs" role="tablist" aria-label="Etapas das fotos">
        {data.stages.map((item) => (
          <button key={item.code} type="button" role="tab" aria-selected={stage === item.code} className={stage === item.code ? "is-active" : ""} onClick={() => changeStage(item.code)}>
            {item.label} <span>{item.count}</span>{item.missing > 0 ? <b>{item.missing}</b> : null}
          </button>
        ))}
      </div>

      <div className="inspection-photos__kpis" aria-label="Filtros das fotos">
        <Kpi label="Posições" value={data.rows.length} active={filter === "all"} onClick={() => setFilter("all")} />
        <Kpi label="Obrigatórias pendentes" value={data.missingRequired} danger active={filter === "missing"} onClick={() => setFilter("missing")} />
        <Kpi label="Imagem repetida" value={data.duplicates} danger active={filter === "duplicate"} onClick={() => setFilter("duplicate")} />
        <Kpi label="Histórico invalidado" value={data.invalidated} active={filter === "invalidated"} onClick={() => setFilter("invalidated")} />
      </div>

      {data.missingRequired > 0 ? (
        <Alert title="Próximo passo sugerido" tone="warning">
          Envie {data.nextMissing?.label.toLowerCase() ?? "a próxima foto obrigatória"}. A custódia só é ativada quando as fotos obrigatórias da entrada estiverem completas.
          <Button type="button" size="sm" variant="secondary" onClick={goToFirstMissing}>Ir para a primeira pendência</Button>
        </Alert>
      ) : stage === "EXIT" && data.rows.some((row) => row.position.recommended && row.photos.length === 0) ? (
        <Alert title="Documento recomendado" tone="info">O documento de liberação ajuda a compor o dossiê, mas sua ausência não bloqueia a saída.</Alert>
      ) : null}

      {data.duplicates > 0 ? <Alert title="Possível imagem repetida" tone="danger">A mesma imagem aparece em posições diferentes. Confira os enquadramentos antes de concluir.</Alert> : null}
      {actionError ? <Alert title="A ação não foi concluída" tone="danger">{actionError}</Alert> : null}
      {historyError ? <Alert title="Histórico indisponível" tone="warning">{historyError}</Alert> : null}

      <div className="inspection-photos__layout">
        <div className="inspection-photos__list">
          {visibleRows.length === 0 ? <EmptyState title="Nenhum item neste filtro" detail="Retire o filtro para consultar todas as posições desta etapa." /> : visibleRows.map((row) => {
            const open = expanded === row.position.code;
            return (
              <article key={`${stage}:${row.position.code}`} className={`inspection-photos__row${row.required && row.photos.length === 0 ? " is-missing" : ""}`}>
                <button type="button" className="inspection-photos__row-button" data-photo-position={row.position.code} aria-expanded={open} onClick={() => setExpanded(open ? null : row.position.code)}>
                  <span>{row.photos.length > 0 ? <CheckCircle2 size={17} aria-hidden /> : <AlertTriangle size={17} aria-hidden />}</span>
                  <strong title={row.position.label}>{row.position.label}</strong>
                  <small>{row.required ? "Obrigatória" : row.position.recommended ? "Recomendada" : "Opcional"}</small>
                  <span>{row.photos.length} {row.photos.length === 1 ? "foto" : "fotos"}</span>
                  <ChevronDown size={16} className={open ? "is-open" : ""} aria-hidden />
                </button>
                {open ? (
                  <div className="inspection-photos__detail">
                    <p><strong>Como fotografar:</strong> {row.position.howTo}</p>
                    {row.photos.length > 0 ? (
                      <div className="inspection-photos__thumbs">
                        {row.photos.map((photo) => (
                          <button key={photo.id} type="button" aria-pressed={selectedPhotoId === photo.id} onClick={() => { setSelectedPhotoId(photo.id); setGalleryIndex(data.gallery.findIndex((item) => item.id === photo.id)); }}>
                            <PhotoThumb photo={photo} context={context} />
                            <span>{formatDateTime(photo.createdAt)} · {photo.uploadedByName ?? "Autor não identificado"}</span>
                            {photo.duplicate ? <b>Imagem repetida</b> : null}
                          </button>
                        ))}
                      </div>
                    ) : <p>Nenhuma foto enviada para esta posição.</p>}
                    {canUpload ? (
                      <div className="inspection-photos__actions">
                        <label className="ui-field">
                          <span>Arquivo {stage === "ENTRY" ? "de imagem" : "de imagem ou PDF"}</span>
                          <input type="file" accept={stage === "ENTRY" ? "image/jpeg,image/png,image/webp" : "image/jpeg,image/png,image/webp,application/pdf"} onChange={(event) => chooseFile(event.currentTarget.files?.[0] ?? null)} />
                        </label>
                        <div className="inspection-photos__drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); chooseFile(event.dataTransfer.files[0] ?? null); }}>
                          Arraste o arquivo aqui ou escolha acima · máximo 10 MB
                        </div>
                        <Button type="button" size="sm" disabled={!pendingFile || busy} onClick={() => void doUpload(row.position.code)}>
                          <ImagePlus size={15} aria-hidden /> {busy ? "Enviando…" : "Enviar para esta posição"}
                        </Button>
                      </div>
                    ) : (
                      <p>Você pode consultar as fotos, mas não tem permissão para enviar nesta etapa.</p>
                    )}
                    {row.invalidated.map((photo) => (
                      <div key={photo.id} className="inspection-photos__history">
                        <strong>Foto invalidada</strong>
                        <PhotoThumb photo={photo} context={context} />
                        <span>{photo.invalidatedReason ?? "Motivo não informado"}</span>
                        <span>{photo.invalidatedAt ? formatDateTime(photo.invalidatedAt) : "Data não informada"} · {photo.invalidatedByName ?? "Autor não identificado"}</span>
                      </div>
                    ))}
                    {canInvalidate && row.photos.length > 0 ? (
                      <div className="inspection-photos__actions">
                        <label className="ui-field"><span>Motivo da invalidação (até 500 caracteres)</span><input className="ui-input" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
                        <Button type="button" size="sm" variant="danger" disabled={!reason.trim() || busy} onClick={() => void doInvalidate(row.photos.find((photo) => photo.id === selectedPhotoId)?.id ?? row.photos[0]!.id)}>Invalidar foto selecionada</Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>

        <aside className="inspection-photos__summary">
          <h4>Fotos por etapa</h4>
          {data.stages.map((item) => (
            <PhotoStageProgressButton key={item.code} {...item} onClick={() => changeStage(item.code)} />
          ))}
          <h4>Ativação da custódia</h4>
          <p>{view.complete ? "Vistoria e fotos obrigatórias concluídas." : `${data.totalEntryMissing} foto(s) obrigatória(s) de entrada pendente(s).`}</p>
          {data.totalEntryMissing > 0 ? <Button type="button" size="sm" variant="secondary" onClick={goToFirstMissing}>Ir para a primeira pendência</Button> : null}
          {data.comparisons.length > 0 ? <><h4>Entrada × saída</h4>{data.comparisons.map((item) => (
            <div className="inspection-photos__comparison" key={item.key}>
              <strong>{item.label}</strong>
              <div><span>Entrada</span>{item.entry ? <PhotoThumb photo={item.entry} context={context} /> : <small>Sem imagem</small>}</div>
              <div><span>Saída</span>{item.exit ? <PhotoThumb photo={item.exit} context={context} /> : <small>Sem imagem</small>}</div>
            </div>
          ))}</> : null}
        </aside>
      </div>

      {galleryIndex !== null && data.gallery[galleryIndex] ? (
        <PhotoGallery photos={data.gallery} index={galleryIndex} context={context} onIndex={setGalleryIndex} onClose={() => setGalleryIndex(null)} />
      ) : null}
    </section>
  );
}

export function PhotoStageProgressButton({
  label,
  filled,
  positions,
  missing,
  onClick,
}: {
  readonly label: string;
  readonly filled: number;
  readonly positions: number;
  readonly missing: number;
  readonly onClick: () => void;
}) {
  const missingLabel = missing > 0 ? `; ${missing} obrigatória(s) pendente(s)` : "";
  return (
    <button type="button" className={missing > 0 ? "is-missing" : ""} onClick={onClick}>
      <span>
        {label}
        <progress
          value={filled}
          max={Math.max(1, positions)}
          aria-label={`Progresso de ${label}: ${filled} de ${positions}${missingLabel}`}
        />
      </span>
      <b>{filled}/{positions}</b>
    </button>
  );
}

function Kpi({ label, value, active, danger, onClick }: { readonly label: string; readonly value: number; readonly active: boolean; readonly danger?: boolean; readonly onClick: () => void }) {
  return <button type="button" aria-pressed={active} className={active ? "is-active" : ""} onClick={onClick}><span>{label}</span><strong className={danger && value > 0 ? "is-danger" : ""}>{value}</strong></button>;
}

function PhotoThumb({ photo, context }: { readonly photo: InspectionPhotoItem; readonly context: ProcessesApiContext }) {
  const { state } = useInspectionPhoto(photo.fileUrl, context);
  if (state.status === "loading") return <span>Carregando…</span>;
  if (state.status === "error") return <span>Prévia indisponível</span>;
  return <img src={state.url} alt="Prévia da foto" loading="lazy" />;
}

export function PhotoGallery({ photos, index, context, onIndex, onClose }: { readonly photos: readonly InspectionPhotoItem[]; readonly index: number; readonly context: ProcessesApiContext; readonly onIndex: (index: number) => void; readonly onClose: () => void }) {
  const photo = photos[index]!;
  const { state } = useInspectionPhoto(photo.fileUrl, context);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") onIndex((index - 1 + photos.length) % photos.length);
      if (event.key === "ArrowRight") onIndex((index + 1) % photos.length);
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, onClose, onIndex, photos.length]);
  return (
    <Modal title={`Galeria · ${index + 1} de ${photos.length}`} open size="lg" onClose={onClose}>
      <div className="inspection-photos__gallery">
        <Button type="button" variant="secondary" aria-label="Foto anterior" onClick={() => onIndex((index - 1 + photos.length) % photos.length)}><ChevronLeft aria-hidden /></Button>
        {state.status === "ready" ? <img src={state.url} alt={`Foto ${index + 1} de ${photos.length}`} /> : <p>{state.status === "loading" ? "Carregando foto…" : state.message}</p>}
        <Button type="button" variant="secondary" aria-label="Próxima foto" onClick={() => onIndex((index + 1) % photos.length)}><ChevronRight aria-hidden /></Button>
      </div>
      <div className="inspection-photos__gallery-actions">
        <span><Expand size={14} aria-hidden /> {formatDateTime(photo.createdAt)} · {photo.uploadedByName ?? "Autor não identificado"}</span>
        {state.status === "ready" ? <a className="ui-button ui-button--secondary ui-button--sm" href={state.url} download><Download size={14} aria-hidden /> Baixar</a> : null}
      </div>
      <div className="inspection-photos__gallery-thumbs" aria-label="Miniaturas da galeria">
        {photos.map((item, itemIndex) => (
          <button key={item.id} type="button" className={itemIndex === index ? "is-active" : ""} aria-label={`Abrir foto ${itemIndex + 1}`} aria-pressed={itemIndex === index} onClick={() => onIndex(itemIndex)}>
            <PhotoThumb photo={item} context={context} />
            <span>{formatDateTime(item.createdAt)}<br />{item.uploadedByName ?? "Autor não identificado"}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function buildInspectionPhotoRows(view: NonNullable<InspectionView>, stage: InspectionPhotoStage, history: readonly InspectionPhotoHistoryItem[]) {
  const stages = (view.stages.length > 0 ? view.stages : Object.entries(FALLBACK_STAGE_LABELS).map(([code, label]) => ({ code: code as InspectionPhotoStage, label })));
  const positions = view.positions.filter((position) => position.stage === stage);
  const photosFor = (code: string) => view.photos.filter((photo) => photo.stage === stage && photo.position === code);
  const historyFor = (code: string) => history.filter((photo) => photo.stage === stage && photo.position === code && photo.status === "invalidated");
  const rows = positions.map((position) => ({
    position,
    required: stage === "ENTRY" && view.requiredSets.includes(position.code),
    photos: photosFor(position.code),
    invalidated: historyFor(position.code),
  }));
  const missingRequired = rows.filter((row) => row.required && row.photos.length === 0).length;
  const allRows = view.positions.map((position) => ({ position, photos: view.photos.filter((photo) => photo.stage === position.stage && photo.position === position.code) }));
  const stageSummaries = stages.map((item) => {
    const stageRows = allRows.filter((row) => row.position.stage === item.code);
    return {
      ...item,
      count: stageRows.reduce((sum, row) => sum + row.photos.length, 0),
      positions: stageRows.length,
      filled: stageRows.filter((row) => row.photos.length > 0).length,
      missing: item.code === "ENTRY" ? stageRows.filter((row) => view.requiredSets.includes(row.position.code) && row.photos.length === 0).length : 0,
    };
  });
  const compareEntries = new Map<string, { label: string; entry?: InspectionPhotoItem; exit?: InspectionPhotoItem }>();
  for (const row of allRows) {
    if (!row.position.compareKey) continue;
    const current = compareEntries.get(row.position.compareKey) ?? { label: row.position.label.replace(/ na saída$/, "") };
    if (row.position.stage === "ENTRY") current.entry = row.photos[0];
    if (row.position.stage === "EXIT") current.exit = row.photos[0];
    compareEntries.set(row.position.compareKey, current);
  }
  return {
    rows,
    stages: stageSummaries,
    gallery: view.photos.filter((photo) => photo.stage === stage),
    missingRequired,
    totalEntryMissing: stageSummaries.find((item) => item.code === "ENTRY")?.missing ?? 0,
    nextMissing: rows.find((row) => row.required && row.photos.length === 0)?.position,
    firstMissingEntry: allRows.find((row) => row.position.stage === "ENTRY" && view.requiredSets.includes(row.position.code) && row.photos.length === 0)?.position,
    duplicates: view.photos.filter((photo) => photo.stage === stage && photo.duplicate).length,
    invalidated: history.filter((photo) => photo.stage === stage && photo.status === "invalidated").length,
    comparisons: [...compareEntries.entries()].map(([key, value]) => ({ key, ...value })).filter((item) => item.entry || item.exit),
  };
}

export function canUploadInspectionPhotoStage(stage: InspectionPhotoStage, permissions: readonly string[]): boolean {
  if (!permissions.includes("screen:patios:processo:fotos")) return false;
  if (permissions.includes("impound:inspect")) return true;
  if (stage === "DOCUMENTS") return permissions.includes("impound:photos_upload_documents");
  if (stage === "REPAIRS") return permissions.includes("impound:photos_upload_repairs");
  return false;
}

function readPreference(key: string): { stage: InspectionPhotoStage; filter: PhotoFilter } {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? "null") as { stage?: string; filter?: string } | null;
    const stage = parsed?.stage;
    const filter = parsed?.filter;
    return {
      stage: stage === "ENTRY" || stage === "EXIT" || stage === "DOCUMENTS" || stage === "REPAIRS" ? stage : "ENTRY",
      filter: filter === "missing" || filter === "duplicate" || filter === "invalidated" ? filter : "all",
    };
  } catch { return { stage: "ENTRY", filter: "all" }; }
}

function writePreference(key: string, value: { stage: InspectionPhotoStage; filter: PhotoFilter }) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* preferência não bloqueia a tela */ }
}

export default InspectionPhotosPanel;
