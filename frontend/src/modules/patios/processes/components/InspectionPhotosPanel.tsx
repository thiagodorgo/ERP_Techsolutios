import { StatePanel } from "../../../../components/patterns";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ImagePlus,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { PhotoStrip } from "../../../../components/photo-strip";
import { Alert, Button, Chip, Modal } from "../../../../components/ui";
import { VehicleDrawing, VehiclePositionEmpty, vehicleDrawingSide, type VehicleDrawingSide } from "../../../../components/vehicle-drawing";
import { useAuth } from "../../../../providers/AuthProvider";
import { ApiError } from "../../../../services/api/client";
import { numberRepeatedLabels, shortPositionLabel } from "../inspection-photos.labels";
import {
  describeBatch,
  invalidateInSequence,
  photosToInvalidate,
  positionsStillSelected,
  requiredLeftEmpty,
  resolveUnknown,
  selectablePositions,
  type BatchSummary,
} from "../inspection-photos.selection";
import { formatDateTime } from "../processes.adapter";
import {
  findOpenRepairPresentationId,
  invalidateInspectionPhoto,
  listInspectionPhotoHistory,
  uploadInspectionPhoto,
} from "../processes.service";
import type {
  ImpoundStatus,
  InspectionPhotoHistoryItem,
  InspectionPhotoItem,
  InspectionPhotoPositionDescriptor,
  InspectionPhotoStage,
  InspectionView,
  ProcessesApiContext,
} from "../processes.types";
import { PHOTO_STORAGE_MESSAGE } from "../recepcao.logic";
import { useInspectionPhoto, useInspectionPhotoSources } from "../useInspectionPhoto";

type PhotoFilter = "all" | "missing" | "duplicate" | "invalidated";

/** O mínimo do processo que o painel precisa para os destaques (t1-22): a situação e a data de entrada. */
export type PhotoProcessSummary = {
  readonly status: ImpoundStatus;
  readonly enteredAt: string | null;
};

const FALLBACK_STAGE_LABELS: Record<InspectionPhotoStage, string> = {
  ENTRY: "Entrada",
  EXIT: "Saída",
  DOCUMENTS: "Documentos",
  REPAIRS: "Reparos",
};

type InspectionPhotosPanelProps = {
  readonly processId: string;
  readonly view: InspectionView;
  readonly context: ProcessesApiContext;
  readonly processSummary: PhotoProcessSummary;
  readonly onChanged: () => void;
};

export function InspectionPhotosPanel(props: InspectionPhotosPanelProps) {
  const { session } = useAuth();
  const owner = JSON.stringify([session?.user.id, session?.sessionId, props.context.tenantId, props.context.branchId, props.processId]);
  const preferenceKey = `patios:fotos:${session?.user.id ?? "anonimo"}:${props.processId}`;
  return <InspectionPhotosContent key={owner} {...props} preferenceKey={preferenceKey} />;
}

type RepairPhotoDraft = {
  readonly position: string;
  readonly presentationId: string;
  readonly file: File;
  readonly actionId: string;
  readonly tried: boolean;
};

function InspectionPhotosContent({ processId, view, context, processSummary, onChanged, preferenceKey }: InspectionPhotosPanelProps & {
  readonly preferenceKey: string;
}) {
  const [stage, setStage] = useState<InspectionPhotoStage>(() => readPreference(preferenceKey).stage);
  const [filter, setFilter] = useState<PhotoFilter>(() => readPreference(preferenceKey).filter);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [gallery, setGallery] = useState<{ openedPhotoId: string; index: number } | null>(null);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [history, setHistory] = useState<InspectionPhotoHistoryItem[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [repairDrafts, setRepairDrafts] = useState<ReadonlyMap<string, RepairPhotoDraft>>(() => new Map());
  const repairSending = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [reason, setReason] = useState("");
  const [repairPresentationId, setRepairPresentationId] = useState<string | null>(null);
  const [repairPresentationError, setRepairPresentationError] = useState<string | null>(null);
  const [repairPresentationBusy, setRepairPresentationBusy] = useState(false);
  // F2 (B-FECHA-VISTORIA-FOTOS): "Selecionar itens". As chaves levam a etapa (`ENTRY:FRONT`) para a marcação de uma aba não valer na outra.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [batchReason, setBatchReason] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  // O resultado do lote guarda a ETAPA onde ele nasceu: conferir de novo em outra aba nunca marca posição ali.
  const [batchOutcome, setBatchOutcome] = useState<{ readonly stage: InspectionPhotoStage; readonly summary: BatchSummary } | null>(null);
  const batchResult = batchOutcome?.summary ?? null;
  const [historyReload, setHistoryReload] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => writePreference(preferenceKey, { stage, filter }), [filter, preferenceKey, stage]);
  useEffect(() => {
    let active = true;
    void listInspectionPhotoHistory(context, processId)
      .then((items) => { if (active) { setHistory(items); setHistoryError(null); } })
      .catch(() => { if (active) setHistoryError("Não foi possível carregar o histórico das fotos. Confira a conexão e tente de novo."); });
    return () => { active = false; };
  }, [context, processId, view?.photos.length, historyReload]);

  const data = useMemo(() => view ? buildInspectionPhotoRows(view, stage, history, repairPresentationId) : null, [history, repairPresentationId, stage, view]);
  const requiredProgress = useMemo(() => view ? buildRequiredEntryProgress(view) : null, [view]);
  // t1-22: o relógio é o da tela só para "há quanto tempo em recepção"; a troca usa a hora da foto substituta.
  const highlights = view ? buildPhotoAbnormalHighlights({ view, history, processSummary, now: new Date() }) : [];
  const isRepair = stage === "REPAIRS";
  const imageOnly = stage === "ENTRY" || isRepair;
  const repairPickerUnavailable = isRepair && (busy || repairPresentationBusy || !repairPresentationId);
  const isMissing = (row: NonNullable<typeof data>["rows"][number]) => (isRepair || row.required) && row.photos.length === 0;
  const visibleRows = data?.rows.filter((row) => {
    if (filter === "missing") return isMissing(row);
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

  useEffect(() => {
    if (stage !== "REPAIRS") return;
    let active = true;
    setRepairPresentationBusy(true);
    void findOpenRepairPresentationId(context, processId)
      .then((id) => {
        if (!active) return;
        setRepairPresentationId(id);
        setRepairPresentationError(null);
        setRepairDrafts((current) => new Map([...current].filter(([, draft]) => draft.presentationId === id)));
      })
      .catch((error: unknown) => {
        if (!active) return;
        setRepairPresentationId(null);
        setRepairPresentationError(error instanceof Error ? error.message : "Não foi possível consultar a obrigação de reapresentação.");
      })
      .finally(() => { if (active) setRepairPresentationBusy(false); });
    return () => { active = false; };
  }, [context, processId, stage, view?.photos.length]);

  if (!(context.permissions?.includes("impound:read") ?? false)) {
    return <StatePanel tone="forbidden" title="Sem acesso às fotos" detail="Seu perfil não tem permissão para consultar as fotos deste processo." />;
  }

  if (!view || !data) {
    return (
      <div className="inspection-photos">
        <StatePanel tone="empty" title="Fotos ainda indisponíveis" detail="Registre a vistoria de recepção para organizar as fotos por etapa e posição." />
        <div className="inspection-photos__thumbs inspection-photos__thumbs--center">
          {VEHICLE_SIDES.map((item) => <VehiclePositionEmpty key={item.side} side={item.side} label={item.label} />)}
        </div>
      </div>
    );
  }

  const changeStage = (next: InspectionPhotoStage) => {
    if (next === "REPAIRS" && next !== stage) setRepairPresentationBusy(true);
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
  const draft = expanded ? repairDrafts.get(expanded) : undefined;
  const currentDraft = draft?.presentationId === repairPresentationId ? draft : undefined;
  const updateRepairDraft = (position: string, value: RepairPhotoDraft | null) => {
    setRepairDrafts((current) => {
      const updated = new Map(current);
      if (value) updated.set(position, value);
      else updated.delete(position);
      return updated;
    });
  };
  const pendingFile = isRepair ? currentDraft?.file ?? null : selectedFile;
  const doUpload = async (position: string) => {
    if (!canUpload || !pendingFile || busy || repairSending.current) return;
    if (isRepair && (!currentDraft || currentDraft.position !== position || repairPresentationBusy)) return;
    if (isRepair && currentDraft) {
      repairSending.current = true;
      updateRepairDraft(position, { ...currentDraft, tried: true });
    }
    setBusy(true);
    setActionError(null);
    try {
      await uploadInspectionPhoto(
        context,
        processId,
        stage,
        position,
        pendingFile,
        isRepair ? currentDraft?.presentationId : undefined,
        isRepair ? currentDraft?.actionId : undefined,
      );
      if (!mounted.current) return;
      if (isRepair) {
        updateRepairDraft(position, null);
      } else {
        setSelectedFile(null);
        const nextMissing = data.rows.find((row) => row.required && row.photos.length === 0 && row.position.code !== position);
        setExpanded(nextMissing?.position.code ?? position);
      }
      onChanged();
    } catch (error) {
      if (mounted.current) {
        setActionError(error instanceof ApiError && error.status >= 500
          ? PHOTO_STORAGE_MESSAGE
          : error instanceof Error ? error.message : "Não foi possível enviar a foto.");
      }
    } finally {
      if (isRepair) repairSending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const chooseFile = (position: string, file: File | null) => {
    if (repairPickerUnavailable || repairSending.current) return;
    setActionError(null);
    if (isRepair) updateRepairDraft(position, null);
    else setSelectedFile(null);
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setActionError("O arquivo deve ter no máximo 10 MB.");
      return;
    }
    const allowed = ["image/jpeg", "image/png", "image/webp", ...(imageOnly ? [] : ["application/pdf"])];
    if (!allowed.includes(file.type)) {
      setActionError(imageOnly ? "Use uma imagem JPG, PNG ou WEBP." : "Use uma imagem JPG, PNG, WEBP ou PDF.");
      return;
    }
    if (isRepair && repairPresentationId) {
      updateRepairDraft(position, { position, file, presentationId: repairPresentationId, actionId: crypto.randomUUID(), tried: false });
    } else {
      setSelectedFile(file);
    }
  };
  // Seleção em lote: só conta posição que ainda tem foto válida (depois de recarregar, a marcação velha cai sozinha).
  const selectingNow = selecting && canInvalidate;
  const selectableCodes = new Set(selectablePositions(data.rows));
  const selectedCodes = new Set(data.rows.filter((row) => selected.has(`${stage}:${row.position.code}`) && selectableCodes.has(row.position.code)).map((row) => row.position.code));
  const batchPhotos = photosToInvalidate(data.rows, selectedCodes);
  const requiredEmptied = requiredLeftEmpty(data.rows, selectedCodes, stage);
  const setSelectionOfStage = (target: InspectionPhotoStage, codes: readonly string[]) => setSelected((previous) => {
    const next = new Set([...previous].filter((key) => !key.startsWith(`${target}:`)));
    for (const code of codes) next.add(`${target}:${code}`);
    return next;
  });
  const setStageSelection = (codes: readonly string[]) => setSelectionOfStage(stage, codes);
  const toggleSelected = (code: string) => {
    const next = new Set(selectedCodes);
    if (next.has(code)) next.delete(code); else next.add(code);
    setStageSelection([...next]);
  };
  const toggleSelecting = () => {
    setSelecting((current) => !current);
    setConfirmOpen(false);
    setBatchOutcome(null);
  };
  // Releitura do que o servidor tem hoje (histórico de invalidadas). Se ela também falhar, nada é afirmado.
  const rereadBatch = async (summary: BatchSummary): Promise<BatchSummary> => {
    try {
      const reread = await listInspectionPhotoHistory(context, processId);
      return resolveUnknown(summary, new Set(reread.filter((item) => item.status === "invalidated").map((item) => item.id)));
    } catch {
      return summary;
    }
  };
  const doRecheck = async () => {
    if (!batchOutcome || batchOutcome.summary.unknown.length === 0 || busy) return;
    setBusy(true);
    try {
      const final = await rereadBatch(batchOutcome.summary);
      setBatchOutcome({ stage: batchOutcome.stage, summary: final });
      setSelectionOfStage(batchOutcome.stage, positionsStillSelected(final));
      if (final.unknown.length === 0) onChanged();
    } finally {
      setBusy(false);
    }
  };
  const doBatchInvalidate = async () => {
    const reasonText = batchReason.trim();
    if (!reasonText || batchPhotos.length === 0 || busy) return;
    const items = batchPhotos;
    setConfirmOpen(false);
    setBusy(true);
    setActionError(null);
    setBatchOutcome(null);
    try {
      const summary = await invalidateInSequence(items, (photoId) => invalidateInspectionPhoto(context, processId, photoId, reasonText));
      const final = summary.unknown.length > 0 ? await rereadBatch(summary) : summary;
      setBatchOutcome({ stage, summary: final });
      setSelectionOfStage(stage, positionsStillSelected(final));
      if (final.failed.length === 0 && final.unknown.length === 0) setBatchReason("");
      // Com resultado desconhecido ou parcial a vistoria também é relida: a lista na tela tem de bater com o servidor.
      onChanged();
    } finally {
      setBusy(false);
    }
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
        {/* O título "Fotos do veículo" é o do cartão que recebe este painel (ficha e janela do dossiê). */}
        <p>Organizadas por etapa e posição, com trilha de envio e invalidação.</p>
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
        <Kpi label={isRepair ? "Posições sem foto" : "Obrigatórias pendentes"} value={isRepair ? data.rows.filter(isMissing).length : data.missingRequired} danger active={filter === "missing"} onClick={() => { setFilter("missing"); if (isRepair) setExpanded(null); }} />
        <Kpi label="Imagem repetida" value={data.duplicates} danger active={filter === "duplicate"} onClick={() => setFilter("duplicate")} />
        <Kpi label="Histórico invalidado" value={data.invalidated} active={filter === "invalidated"} onClick={() => setFilter("invalidated")} />
      </div>

      {canInvalidate ? (
        <PhotoSelectionBar
          selecting={selectingNow}
          busy={busy}
          selectableCount={selectableCodes.size}
          positionCount={selectedCodes.size}
          photoCount={batchPhotos.length}
          requiredEmptied={requiredEmptied}
          reason={batchReason}
          result={batchResult}
          onToggle={toggleSelecting}
          onSelectAll={() => setStageSelection(visibleRows.filter((row) => selectableCodes.has(row.position.code)).map((row) => row.position.code))}
          onClear={() => setStageSelection([])}
          onReasonChange={setBatchReason}
          onSubmit={() => setConfirmOpen(true)}
          onRecheck={() => void doRecheck()}
        />
      ) : null}

      {stage === "ENTRY" && requiredProgress ? <RequiredEntryProgress progress={requiredProgress} /> : null}

      {data.missingRequired > 0 ? (
        <Alert title="Próximo passo sugerido" tone="warning">
          Envie {data.nextMissing?.label.toLowerCase() ?? "a próxima foto obrigatória"}. A custódia só é ativada quando as fotos obrigatórias da entrada estiverem completas.
          <Button type="button" size="sm" variant="secondary" onClick={goToFirstMissing}>Ir para a primeira pendência</Button>
        </Alert>
      ) : stage === "EXIT" && data.rows.some((row) => row.position.recommended && row.photos.length === 0) ? (
        <Alert title="Documento recomendado" tone="info">O documento de liberação ajuda a compor o dossiê, mas sua ausência não bloqueia a saída.</Alert>
      ) : null}

      {data.duplicates > 0 ? <Alert title="Possível imagem repetida" tone="danger">A mesma imagem aparece em posições diferentes. Confira os enquadramentos antes de concluir.</Alert> : null}
      <PhotoAbnormalHighlights items={highlights} />
      {actionError ? <Alert title="A ação não foi concluída" tone="danger">{actionError}</Alert> : null}
      {historyError ? (
        <Alert title="Histórico indisponível" tone="warning">
          {historyError}
          <Button type="button" size="sm" variant="secondary" onClick={() => setHistoryReload((count) => count + 1)}>Tentar de novo</Button>
        </Alert>
      ) : null}
      {stage === "REPAIRS" && !repairPresentationId ? (
        <Alert title="Reparos sem obrigação aberta" tone="warning">
          {repairPresentationBusy
            ? "Consultando a obrigação de reapresentação deste processo…"
            : repairPresentationError ?? "As fotos de reparo só entram numa obrigação de reapresentação aberta. A obrigação nasce da liberação para reparo."}
        </Alert>
      ) : null}

      <div className="inspection-photos__layout">
        <div className="inspection-photos__list">
          {visibleRows.length === 0 ? <StatePanel tone="empty" title="Nenhum item neste filtro" detail="Retire o filtro para consultar todas as posições desta etapa." /> : visibleRows.map((row) => {
            const open = expanded === row.position.code;
            const side = vehicleDrawingSide(row.position);
            const labels = numberRepeatedLabels(row.photos.map(() => shortPositionLabel(row.position.label)));
            return (
              <article key={`${stage}:${row.position.code}`} className={`inspection-photos__row${isMissing(row) ? " is-missing" : ""}${selectingNow ? " inspection-photos__select-row" : ""}`}>
                {selectingNow ? (
                  <label className="inspection-photos__select-cell" title={selectableCodes.has(row.position.code) ? undefined : "Sem foto válida para invalidar"}>
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${row.position.label}`}
                      checked={selectedCodes.has(row.position.code)}
                      disabled={busy || !selectableCodes.has(row.position.code)}
                      onChange={() => toggleSelected(row.position.code)}
                    />
                  </label>
                ) : null}
                <button type="button" className="inspection-photos__row-button" data-photo-position={row.position.code} aria-expanded={open} onClick={() => setExpanded(open ? null : row.position.code)}>
                  <span>{row.photos.length > 0 ? <CheckCircle2 size={17} aria-hidden /> : <AlertTriangle size={17} aria-hidden />}</span>
                  <strong title={row.position.label}>{row.position.label}</strong>
                  <small>{row.required ? "Obrigatória" : row.position.recommended ? "Recomendada" : "Opcional"}</small>
                  {row.photos.length === 0 && side ? <VehicleDrawing side={side} /> : <span />}
                  <span>{row.photos.length === 0 ? "Sem foto" : `${row.photos.length} ${row.photos.length === 1 ? "foto" : "fotos"}`}</span>
                  <ChevronDown size={16} className={open ? "is-open" : ""} aria-hidden />
                </button>
                {open ? (
                  <div className="inspection-photos__detail">
                    <p><strong>Como fotografar:</strong> {row.position.howTo}</p>
                    {row.photos.length > 0 ? (
                      <div className={`inspection-photos__thumbs${isRepair ? " inspection-photos__thumbs--strip" : ""}`}>
                        {row.photos.map((photo, photoIndex) => (
                          <RowPhoto
                            key={photo.id}
                            photo={photo}
                            label={labels[photoIndex]!}
                            side={side}
                            context={context}
                            selected={selectedPhotoId === photo.id}
                            onOpen={() => {
                              setSelectedPhotoId(photo.id);
                              setGallery({ openedPhotoId: photo.id, index: data.gallery.findIndex((item) => item.id === photo.id) });
                            }}
                            onSelect={canInvalidate ? () => setSelectedPhotoId(photo.id) : undefined}
                          />
                        ))}
                      </div>
                    ) : <VehiclePositionEmpty side={side} label={shortPositionLabel(row.position.label)} />}
                    {canUpload ? (
                      <div className="inspection-photos__actions">
                        <label className="ui-field inspection-photos__file">
                          <span>Arquivo {imageOnly ? "de imagem" : "de imagem ou PDF"}</span>
                          <input
                            ref={fileInputRef}
                            className="sr-only"
                            type="file"
                            disabled={repairPickerUnavailable}
                            accept={imageOnly ? "image/jpeg,image/png,image/webp" : "image/jpeg,image/png,image/webp,application/pdf"}
                            onChange={(event) => {
                              chooseFile(row.position.code, event.currentTarget.files?.[0] ?? null);
                              event.currentTarget.value = "";
                            }}
                          />
                          <span className="inspection-photos__file-row">
                            <Button type="button" size="sm" variant="secondary" disabled={repairPickerUnavailable} onClick={() => fileInputRef.current?.click()}>Escolher arquivo</Button>
                            <small>{pendingFile ? pendingFile.name : "Nenhum arquivo escolhido"}</small>
                          </span>
                        </label>
                        <div className="inspection-photos__drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); chooseFile(row.position.code, event.dataTransfer.files[0] ?? null); }}>
                          Arraste o arquivo aqui ou escolha acima · máximo 10 MB
                        </div>
                        <Button type="button" size="sm" disabled={!pendingFile || busy || (isRepair && repairPresentationBusy)} onClick={() => void doUpload(row.position.code)}>
                          <ImagePlus size={15} aria-hidden /> {busy ? "Enviando…" : isRepair && currentDraft?.tried ? "Reenviar para esta posição" : "Enviar para esta posição"}
                        </Button>
                      </div>
                    ) : (
                      <p>Você pode consultar as fotos, mas não tem permissão para enviar nesta etapa.</p>
                    )}
                    {row.invalidated.map((photo) => (
                      <div key={photo.id} className="inspection-photos__history">
                        <strong>Foto invalidada</strong>
                        <PhotoThumb path={photo.fileUrl} label={shortPositionLabel(row.position.label)} side={side} context={context} />
                        <span>{photo.invalidatedReason ?? "Motivo não informado"}</span>
                        <span>{photo.invalidatedAt ? formatDateTime(photo.invalidatedAt) : "Data não informada"} · {photo.invalidatedByName ?? "Autor não identificado"}</span>
                      </div>
                    ))}
                    {canInvalidate && row.photos.length > 0 ? (
                      <PhotoInvalidationActions
                        label={row.position.label}
                        onlyValidRequired={isOnlyValidRequiredPhoto(row)}
                        reason={reason}
                        busy={busy}
                        onReasonChange={setReason}
                        onSubmit={() => void doInvalidate(row.photos.find((photo) => photo.id === selectedPhotoId)?.id ?? row.photos[0]!.id)}
                      />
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
        </aside>
      </div>
      {filter === "all" && data.gallery.length > 0 ? (
        <InspectionPhotoStrip photos={data.gallery} context={context} label={`Fotos: ${FALLBACK_STAGE_LABELS[stage]}`} />
      ) : null}
      {data.comparisons.length > 0 ? (
        <section className="page-stack" aria-label="Comparação de entrada e saída">
          <h4>Entrada × saída</h4>
          <div className="inspection-photos__comparisons" tabIndex={0}>
            {data.comparisons.map((item) => (
              <div className="inspection-photos__comparison" key={item.key}>
                <strong>{item.label}</strong>
                {([["Entrada", item.entry], ["Saída", item.exit]] as const).map(([when, photo]) => (
                  <div key={when}>
                    <span>{when}</span>
                    {photo
                      ? <PhotoThumb path={photo.fileUrl} label={`${item.label}, ${when.toLowerCase()}`} side={item.side} context={context} />
                      : <VehiclePositionEmpty side={item.side} label={`${item.label}, ${when.toLowerCase()}`} showLabel={false} size="sm" />}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Modal
        title={`Invalidar ${batchPhotos.length} ${batchPhotos.length === 1 ? "foto" : "fotos"} de ${selectedCodes.size} ${selectedCodes.size === 1 ? "posição" : "posições"}?`}
        open={confirmOpen && selectingNow}
        onClose={() => setConfirmOpen(false)}
      >
        <div className="inspection-photos__confirm">
          <p>As fotos não são apagadas: saem da contagem e da galeria e ficam no histórico com o seu nome, a data e o motivo.</p>
          <p className="inspection-photos__confirm-reason"><strong>Motivo:</strong> {batchReason.trim()}</p>
          {requiredEmptied.length > 0 ? <p className="inspection-photos__confirm-warning"><AlertTriangle size={14} aria-hidden /> {requiredEmptyText(requiredEmptied)}</p> : null}
          <div className="inspection-photos__confirm-actions">
            <Button type="button" variant="secondary" onClick={() => setConfirmOpen(false)}>Cancelar</Button>
            <Button type="button" variant="danger" disabled={busy} onClick={() => void doBatchInvalidate()}>Confirmar invalidação</Button>
          </div>
        </div>
      </Modal>

      {gallery && data.gallery[gallery.index] ? (
        <PhotoGallery
          key={`${processId}:${gallery.openedPhotoId}`}
          photos={data.gallery}
          index={gallery.index}
          context={context}
          onIndex={(index) => setGallery((current) => current && { ...current, index })}
          onClose={() => setGallery(null)}
        />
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

/**
 * t1-04: a barra das obrigatórias da ENTRADA (decisão M02-3: foto só é exigida para ativar a custódia). Conta o conjunto
 * obrigatório do perfil, não o total de posições nem o de fotos; nomeia TODAS as que faltam.
 */
export function RequiredEntryProgress({ progress }: { readonly progress: RequiredEntryProgressData }) {
  if (progress.required === 0) {
    return (
      <div className="inspection-photos__required is-complete">
        <div className="inspection-photos__required-title"><b>Obrigatórias da entrada: nenhuma exigida pelo perfil</b></div>
      </div>
    );
  }
  const complete = progress.done === progress.required;
  const missingText = progress.missingLabels.length === 1 ? `falta ${progress.missingLabels[0]}` : `faltam ${joinPt(progress.missingLabels)}`;
  return (
    <div className={`inspection-photos__required${complete ? " is-complete" : ""}`}>
      <div className="inspection-photos__required-title">
        <b>Obrigatórias da entrada: {progress.done} de {progress.required}</b>
        <span>{complete ? "completas: a custódia pode ser ativada" : missingText}</span>
      </div>
      <progress value={progress.done} max={progress.required} aria-label="Fotos obrigatórias da entrada" />
      {complete ? null : <p><AlertTriangle size={13} aria-hidden /> Fotos em vermelho são obrigatórias para ativar a custódia.</p>}
    </div>
  );
}

/**
 * t1-10: o fluxo de invalidar avisa ANTES do envio que a foto não é apagada e, quando ela é a única foto válida de uma
 * posição obrigatória da entrada, que a custódia só ativa quando chegar outra. O aviso fala da ativação; não promete
 * travar liberação, quitação nem cálculo, nem desativar custódia já ativa (decisão M02-3).
 */
export function PhotoInvalidationActions({
  label,
  onlyValidRequired,
  reason,
  busy,
  onReasonChange,
  onSubmit,
}: {
  readonly label: string;
  readonly onlyValidRequired: boolean;
  readonly reason: string;
  readonly busy: boolean;
  readonly onReasonChange: (value: string) => void;
  readonly onSubmit: () => void;
}) {
  return (
    <div className="inspection-photos__invalidate">
      <Alert title="A foto não é apagada." tone="info">Sai da contagem e da galeria e fica no histórico com o seu nome, a data e o motivo.</Alert>
      {onlyValidRequired ? (
        <Alert title={`${label} é obrigatória.`} tone="warning">Esta é a única foto válida da posição: depois de invalidar, a custódia só ativa quando chegar outra.</Alert>
      ) : null}
      <div className="inspection-photos__actions">
        <label className="ui-field"><span>Motivo da invalidação (até 500 caracteres)</span><input className="ui-input" maxLength={500} value={reason} onChange={(event) => onReasonChange(event.target.value)} /></label>
        <Button type="button" size="sm" variant="danger" disabled={!reason.trim() || busy} onClick={onSubmit}>Invalidar foto selecionada</Button>
      </div>
    </div>
  );
}

function requiredEmptyText(labels: readonly string[]): string {
  return `${joinPt(labels)} ${labels.length === 1 ? "é obrigatória e ficará sem foto válida" : "são obrigatórias e ficarão sem foto válida"}: a custódia só ativa quando chegarem outras.`;
}

/**
 * F2: a barra do "Selecionar itens". Fechada, é só o botão. Aberta, marca posições com foto válida, pede UM motivo e
 * invalida em lote (a foto não é apagada). O resultado diz quantas foram e quais ficaram — falha parcial nunca parece sucesso.
 */
export function PhotoSelectionBar({
  selecting,
  busy,
  selectableCount,
  positionCount,
  photoCount,
  requiredEmptied,
  reason,
  result,
  onToggle,
  onSelectAll,
  onClear,
  onReasonChange,
  onSubmit,
  onRecheck,
}: {
  readonly selecting: boolean;
  readonly busy: boolean;
  readonly selectableCount: number;
  readonly positionCount: number;
  readonly photoCount: number;
  readonly requiredEmptied: readonly string[];
  readonly reason: string;
  readonly result: BatchSummary | null;
  readonly onToggle: () => void;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onReasonChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onRecheck: () => void;
}) {
  const summary = result ? describeBatch(result) : null;
  return (
    <div className="inspection-photos__select">
      <div className="inspection-photos__select-head">
        <Button type="button" size="sm" variant="secondary" aria-pressed={selecting} disabled={busy || (!selecting && selectableCount === 0)} title={!selecting && selectableCount === 0 ? "Nenhuma posição desta etapa tem foto válida" : undefined} onClick={onToggle}>
          {selecting ? "Sair da seleção" : "Selecionar itens"}
        </Button>
        {selecting ? (
          <>
            <Button type="button" size="sm" variant="ghost" disabled={busy || selectableCount === 0} onClick={onSelectAll}>Selecionar todas</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy || positionCount === 0} onClick={onClear}>Limpar</Button>
            <strong className="inspection-photos__select-count" aria-live="polite">
              {positionCount} {positionCount === 1 ? "posição" : "posições"} · {photoCount} {photoCount === 1 ? "foto selecionada" : "fotos selecionadas"}
            </strong>
          </>
        ) : null}
      </div>
      {selecting ? (
        <div className="inspection-photos__select-panel">
          <Alert title="A foto não é apagada." tone="info">Invalidar tira a foto da contagem e da galeria; ela fica no histórico com o seu nome, a data e o motivo.</Alert>
          {requiredEmptied.length > 0 ? <Alert title="Posição obrigatória sem foto" tone="warning">{requiredEmptyText(requiredEmptied)}</Alert> : null}
          <div className="inspection-photos__select-actions">
            <label className="ui-field">
              <span>Motivo da invalidação (obrigatório, até 500 caracteres)</span>
              <input className="ui-input" aria-label="Motivo da invalidação em lote" maxLength={500} value={reason} disabled={busy} onChange={(event) => onReasonChange(event.target.value)} />
            </label>
            <Button type="button" size="sm" variant="danger" disabled={!reason.trim() || photoCount === 0 || busy} onClick={onSubmit}>
              {busy ? "Invalidando…" : "Invalidar selecionadas"}
            </Button>
          </div>
        </div>
      ) : null}
      {summary ? (
        <div role="status">
          <Alert title={summary.title} tone={summary.tone}>{summary.detail}</Alert>
          {result && result.unknown.length > 0 ? <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onRecheck}>Conferir de novo</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** t1-22: o bloco "Fora do normal". Sem destaque, não aparece. */
export function PhotoAbnormalHighlights({ items }: { readonly items: readonly PhotoAbnormalHighlight[] }) {
  if (items.length === 0) return null;
  return (
    <div className="inspection-photos__abnormal" role="note" aria-label="Fora do normal">
      <span className="inspection-photos__abnormal-title"><AlertTriangle size={14} aria-hidden /> Fora do normal</span>
      {items.map((item) => <Chip key={item.key} tone="warning">{item.text}</Chip>)}
    </div>
  );
}

function Kpi({ label, value, active, danger, onClick }: { readonly label: string; readonly value: number; readonly active: boolean; readonly danger?: boolean; readonly onClick: () => void }) {
  return <button type="button" aria-pressed={active} className={active ? "is-active" : ""} onClick={onClick}><span>{label}</span><strong className={danger && value > 0 ? "is-danger" : ""}>{value}</strong></button>;
}

const VEHICLE_SIDES = [
  { side: "front", label: "Frente" },
  { side: "back", label: "Traseira" },
  { side: "left", label: "Lateral esquerda" },
  { side: "right", label: "Lateral direita" },
] as const;

type PhotoImageProps = { readonly path: string; readonly label: string; readonly side: VehicleDrawingSide | null; readonly context: ProcessesApiContext };

/** Miniatura protegida. A que não abre vira o desenho da posição com o motivo, nunca um ícone de imagem quebrada. */
export function PhotoThumb({ path, label, side, context }: PhotoImageProps) {
  const { state } = useInspectionPhoto(path, context);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  if (state.status === "loading") return <span className="inspection-photos__waiting">Carregando…</span>;
  if (state.status === "error") return <VehiclePositionEmpty side={side} label={label} showLabel={false} size="sm" status="Foto não disponível" />;
  if (unreadable === state.url) return <VehiclePositionEmpty side={null} label={label} showLabel={false} size="sm" status="Arquivo sem prévia" />;
  return <img src={state.url} alt={label} loading="lazy" onError={() => setUnreadable(state.url)} />;
}

/** A foto dentro da linha da posição: abre a galeria. A que não carregou não abre, mas ainda pode ser escolhida para invalidar. */
function RowPhoto({ photo, label, side, context, selected, onOpen, onSelect }: {
  readonly photo: InspectionPhotoItem;
  readonly label: string;
  readonly side: VehicleDrawingSide | null;
  readonly context: ProcessesApiContext;
  readonly selected: boolean;
  readonly onOpen: () => void;
  readonly onSelect?: () => void;
}) {
  const { state, retry } = useInspectionPhoto(photo.fileUrl, context);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const repeated = photo.duplicate ? <b>Imagem repetida</b> : null;
  if (state.status === "error") {
    return (
      <VehiclePositionEmpty side={side} label={label} status="Foto não disponível">
        <Button type="button" size="sm" variant="secondary" aria-label={`Tentar de novo: ${label}`} onClick={retry}>Tentar de novo</Button>
        {onSelect ? <Button type="button" size="sm" variant="ghost" aria-pressed={selected} aria-label={`Selecionar foto: ${label}`} onClick={onSelect}>{selected ? "Selecionada" : "Selecionar foto"}</Button> : null}
        {repeated}
      </VehiclePositionEmpty>
    );
  }
  return (
    <button type="button" aria-pressed={selected} aria-label={`Abrir foto: ${label}${photo.duplicate ? ", imagem repetida" : ""}`} onClick={onOpen}>
      {state.status === "loading" ? <span className="inspection-photos__waiting">Carregando…</span>
        : unreadable === state.url ? <VehiclePositionEmpty side={null} label={label} showLabel={false} size="sm" status="Arquivo sem prévia" />
        : <img src={state.url} alt="" loading="lazy" onError={() => setUnreadable(state.url)} />}
      <span className="inspection-photos__caption">{label}</span>
      {repeated}
    </button>
  );
}

/** A foto que o visualizador mostra: a posição é a legenda; `note` (data e autor, ou a origem) só aparece na foto aberta. */
export type GalleryPhoto = {
  readonly id: string;
  readonly fileUrl: string;
  readonly label: string;
  readonly stageLabel: string;
  readonly note: string;
  readonly side: VehicleDrawingSide | null;
};

type StripPhoto = Pick<GalleryPhoto, "id" | "label" | "stageLabel"> & { readonly fileUrl: string | null };

export function InspectionPhotoStrip({ photos, context, label }: {
  readonly photos: readonly StripPhoto[];
  readonly context: ProcessesApiContext;
  readonly label: string;
}) {
  const sources = useInspectionPhotoSources(photos.flatMap((photo) => photo.fileUrl ?? []), context);
  const items = photos.map((photo) => {
    const state = photo.fileUrl ? sources.at(photo.fileUrl) : null;
    const readyImage = state?.status === "ready" && (!state.contentType || state.contentType.startsWith("image/"));
    const src = readyImage ? state.url : state?.status === "loading" ? undefined : null;
    return {
      id: photo.id,
      caption: photo.label,
      group: photo.stageLabel,
      src,
      emptyStatus: state?.status === "error" ? state.message : state?.status === "ready" ? "Arquivo sem prévia" : undefined,
    };
  });
  const files = photos.flatMap((photo) => {
    if (!photo.fileUrl) return [];
    const file = sources.at(photo.fileUrl);
    return file.status === "ready" && file.contentType && !file.contentType.startsWith("image/")
      ? [{ id: photo.id, label: photo.label, url: file.url }]
      : [];
  });
  const failed = photos.some((photo) => {
    const state = photo.fileUrl ? sources.at(photo.fileUrl) : null;
    return state?.status === "error" && state.retryable;
  });
  return (
    <div className="page-stack">
      <PhotoStrip items={items} label={label} />
      {files.length ? (
        <ul>
          {files.map((file) => <li key={file.id}><a className="pat-link" href={file.url} download>Baixar {file.label}</a></li>)}
        </ul>
      ) : null}
      {failed ? <div><Button type="button" size="sm" variant="secondary" onClick={sources.retry}>Recarregar fotos</Button></div> : null}
    </div>
  );
}

export function PhotoGallery({ photos, index, context, onIndex, onClose }: { readonly photos: readonly GalleryPhoto[]; readonly index: number; readonly context: ProcessesApiContext; readonly onIndex: (index: number) => void; readonly onClose: () => void }) {
  const photo = photos[index]!;
  const { state, retry } = useInspectionPhoto(photo.fileUrl, context);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const thumbsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") onIndex((index - 1 + photos.length) % photos.length);
      if (event.key === "ArrowRight") onIndex((index + 1) % photos.length);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // A galeria trata a tecla antes que ela chegue à linha expandida do dossiê.
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onEscape, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onEscape, true);
    };
  }, [index, onClose, onIndex, photos.length]);
  useEffect(() => {
    thumbsRef.current?.children?.[index]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [index]);
  const name = `${photo.label} · ${photo.stageLabel}`;
  return (
    <Modal title={name} open size="lg" onClose={onClose}>
      <div className="inspection-photos__gallery">
        <Button type="button" variant="secondary" aria-label="Foto anterior" onClick={() => onIndex((index - 1 + photos.length) % photos.length)}><ChevronLeft aria-hidden /></Button>
        {state.status === "ready" && unreadable !== state.url ? <img src={state.url} alt={name} onError={() => setUnreadable(state.url)} /> : (
          <div className="inspection-photos__gallery-empty">
            {state.status === "loading" ? <p role="status">Carregando foto…</p>
              : state.status === "error" ? (
                <VehiclePositionEmpty side={photo.side} label={photo.label} status="Foto não disponível" size="fill">
                  <span className="vehicle-empty__status">{state.message}</span>
                  <Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button>
                </VehiclePositionEmpty>
              ) : <VehiclePositionEmpty side={null} label={photo.label} status="Este arquivo não tem prévia. Use Baixar para abrir." size="fill" />}
          </div>
        )}
        <Button type="button" variant="secondary" aria-label="Próxima foto" onClick={() => onIndex((index + 1) % photos.length)}><ChevronRight aria-hidden /></Button>
      </div>
      <div className="inspection-photos__gallery-actions">
        <small>{photo.note}</small>
        <small aria-live="polite">{index + 1} de {photos.length}</small>
        {state.status === "ready" ? <a className="ui-button ui-button--secondary ui-button--sm" href={state.url} download aria-label={`Baixar foto: ${name}`}><Download size={14} aria-hidden /> Baixar</a> : <span />}
      </div>
      <div ref={thumbsRef} className="inspection-photos__gallery-thumbs" role="group" aria-label="Miniaturas da galeria">
        {photos.map((item, itemIndex) => (
          <button key={item.id} type="button" className={itemIndex === index ? "is-active" : ""} aria-label={`Abrir foto ${itemIndex + 1}: ${item.label}`} aria-pressed={itemIndex === index} onClick={() => onIndex(itemIndex)}>
            <PhotoThumb path={item.fileUrl} label={item.label} side={item.side} context={context} />
            <span className="inspection-photos__caption">{item.label}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function buildInspectionPhotoRows(view: NonNullable<InspectionView>, stage: InspectionPhotoStage, history: readonly InspectionPhotoHistoryItem[], repairPresentationId: string | null = null) {
  const stages = (view.stages.length > 0 ? view.stages : Object.entries(FALLBACK_STAGE_LABELS).map(([code, label]) => ({ code: code as InspectionPhotoStage, label })));
  const positions = view.positions.filter((position) => position.stage === stage);
  const belongsToRepair = (photo: InspectionPhotoItem) => stage !== "REPAIRS" || repairPresentationId === null || photo.presentationId === repairPresentationId;
  const activePhotos = view.photos.filter((photo) => photo.stage === stage && belongsToRepair(photo));
  const photosFor = (code: string) => activePhotos.filter((photo) => photo.position === code);
  const historyFor = (code: string) => history.filter((photo) => photo.stage === stage && belongsToRepair(photo) && photo.position === code && photo.status === "invalidated");
  const rows = positions.map((position) => ({
    position,
    required: stage === "ENTRY" && view.requiredSets.includes(position.code),
    photos: photosFor(position.code),
    invalidated: historyFor(position.code),
  }));
  const missingRequired = rows.filter((row) => row.required && row.photos.length === 0).length;
  const allRows = view.positions.map((position) => ({ position, photos: view.photos.filter((photo) => photo.stage === position.stage && photo.position === position.code && (position.stage !== "REPAIRS" || belongsToRepair(photo))) }));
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
  const compareEntries = new Map<string, { label: string; side: VehicleDrawingSide | null; entry?: InspectionPhotoItem; exit?: InspectionPhotoItem }>();
  for (const row of allRows) {
    if (!row.position.compareKey) continue;
    const current = compareEntries.get(row.position.compareKey) ?? { label: shortPositionLabel(row.position.label), side: vehicleDrawingSide(row.position) };
    if (row.position.stage === "ENTRY") current.entry = row.photos[0];
    if (row.position.stage === "EXIT") current.exit = row.photos[0];
    compareEntries.set(row.position.compareKey, current);
  }
  // A galeria segue a ordem das posições; foto de posição que a tela não conhece vai para o fim.
  const stageLabel = stages.find((item) => item.code === stage)?.label ?? FALLBACK_STAGE_LABELS[stage];
  const placed = [
    ...rows.flatMap((row) => row.photos.map((photo) => ({ photo, label: shortPositionLabel(row.position.label), side: vehicleDrawingSide(row.position) }))),
    ...activePhotos.filter((photo) => !positions.some((position) => position.code === photo.position)).map((photo) => ({ photo, label: "Foto do veículo", side: null })),
  ];
  const galleryLabels = numberRepeatedLabels(placed.map((item) => item.label));
  const gallery = placed.map<GalleryPhoto>(({ photo, side }, index) => ({
    id: photo.id,
    fileUrl: photo.fileUrl,
    label: galleryLabels[index]!,
    stageLabel,
    note: `${formatDateTime(photo.createdAt)} · ${photo.uploadedByName ?? "Autor não identificado"}`,
    side,
  }));
  return {
    rows,
    stages: stageSummaries,
    gallery,
    missingRequired,
    totalEntryMissing: stageSummaries.find((item) => item.code === "ENTRY")?.missing ?? 0,
    nextMissing: rows.find((row) => row.required && row.photos.length === 0)?.position,
    firstMissingEntry: allRows.find((row) => row.position.stage === "ENTRY" && view.requiredSets.includes(row.position.code) && row.photos.length === 0)?.position,
    duplicates: view.photos.filter((photo) => photo.stage === stage && photo.duplicate).length,
    invalidated: history.filter((photo) => photo.stage === stage && photo.status === "invalidated").length,
    comparisons: [...compareEntries.entries()].map(([key, value]) => ({ key, ...value })).filter((item) => item.entry || item.exit),
  };
}

const isValidPhoto = (photo: InspectionPhotoItem) => photo.status !== "invalidated";

export type RequiredEntryProgressData = {
  readonly required: number;
  readonly done: number;
  readonly missingLabels: readonly string[];
};

/** t1-04: o conjunto obrigatório da entrada (sem repetir código), quantas posições dele têm foto válida e quais faltam. */
export function buildRequiredEntryProgress(view: NonNullable<InspectionView>): RequiredEntryProgressData {
  const labels = new Map(view.positions.filter((position) => position.stage === "ENTRY").map((position) => [position.code, position.label]));
  const required = [...new Set(view.requiredSets)].filter((code) => labels.has(code));
  const filled = new Set(view.photos.filter((photo) => isValidPhoto(photo) && photo.stage === "ENTRY").map((photo) => photo.position));
  const missing = required.filter((code) => !filled.has(code));
  return { required: required.length, done: required.length - missing.length, missingLabels: missing.map((code) => labels.get(code)!) };
}

/** t1-10: a foto escolhida é a ÚNICA válida de uma posição obrigatória (o histórico invalidado não conta). */
export function isOnlyValidRequiredPhoto(row: { readonly required: boolean; readonly photos: readonly InspectionPhotoItem[] }): boolean {
  return row.required && row.photos.filter(isValidPhoto).length === 1;
}

export type PhotoAbnormalHighlight = { readonly key: string; readonly text: string };

/**
 * t1-22: os destaques "fora do normal", só com dado que o servidor já manda e sem inventar nada:
 * - parado em recepção com obrigatória da entrada pendente (a duração só aparece com data de entrada válida);
 * - a mesma imagem em posições diferentes (o servidor diz `duplicate`; o hash nunca chega à tela);
 * - foto da entrada TROCADA depois da entrada: só quando o histórico comprova uma foto invalidada da MESMA etapa e posição
 *   enviada antes da válida. Primeiro envio tardio não é troca. O intervalo é entrada → envio da substituta.
 * Não há limiar de "muito depois": o limiar numérico é pergunta aberta ao dono; o destaque mostra o fato com a duração real.
 */
export function buildPhotoAbnormalHighlights({
  view,
  history,
  processSummary,
  now,
}: {
  readonly view: NonNullable<InspectionView>;
  readonly history: readonly InspectionPhotoHistoryItem[];
  readonly processSummary: PhotoProcessSummary;
  readonly now: Date;
}): PhotoAbnormalHighlight[] {
  const items: PhotoAbnormalHighlight[] = [];
  const entered = parseTime(processSummary.enteredAt);
  const progress = buildRequiredEntryProgress(view);
  const pending = progress.required - progress.done;
  if (processSummary.status === "RECEPTION" && pending > 0) {
    const pendingText = `${pending} ${pending === 1 ? "obrigatória pendente" : "obrigatórias pendentes"}`;
    const nowMs = now.getTime();
    items.push({
      key: "reception",
      text: entered !== null && entered <= nowMs ? `Em recepção há ${formatElapsedPt(nowMs - entered)}, com ${pendingText}` : `Em recepção com ${pendingText}`,
    });
  }
  const labelOf = (stage: InspectionPhotoStage | null, code: string | null) => {
    const position = view.positions.find((item) => item.stage === stage && item.code === code);
    const stageLabel = view.stages.find((item) => item.code === stage)?.label ?? (stage ? FALLBACK_STAGE_LABELS[stage] : null);
    if (!position) return null;
    return stage === "ENTRY" || !stageLabel ? position.label : `${position.label} (${stageLabel})`;
  };
  const duplicateLabels = [...new Set(view.photos.filter((photo) => isValidPhoto(photo) && photo.duplicate).map((photo) => labelOf(photo.stage, photo.position)))]
    .filter((label): label is string => label !== null);
  if (duplicateLabels.length > 0) items.push({ key: "duplicate", text: `Mesma imagem em ${joinPt(duplicateLabels)}` });
  if (entered !== null) {
    for (const position of view.positions.filter((item) => item.stage === "ENTRY")) {
      const replacedAt = history
        .filter((item) => item.status === "invalidated" && item.stage === "ENTRY" && item.position === position.code)
        .map((item) => parseTime(item.createdAt))
        .filter((time): time is number => time !== null);
      if (replacedAt.length === 0) continue;
      const substituteAt = view.photos
        .filter((photo) => isValidPhoto(photo) && photo.stage === "ENTRY" && photo.position === position.code)
        .map((photo) => parseTime(photo.createdAt))
        .filter((time): time is number => time !== null && time > entered && replacedAt.some((old) => old < time));
      if (substituteAt.length === 0) continue;
      items.push({ key: `replaced:${position.code}`, text: `${position.label} trocada ${formatElapsedPt(Math.max(...substituteAt) - entered)} depois da entrada` });
    }
  }
  return items;
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export function formatElapsedPt(ms: number): string {
  const totalMinutes = Math.floor(Math.max(0, ms) / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  if (days >= 1) return `${days} ${days === 1 ? "dia" : "dias"}`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 1) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return minutes >= 1 ? `${minutes} min` : "menos de 1 min";
}

function joinPt(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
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
