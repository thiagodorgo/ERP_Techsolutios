import { StatePanel } from "../../../../components/patterns";
import { Download, FileText } from "lucide-react";
import { useState } from "react";

import { PhotoStrip, type PhotoStripItem } from "../../../../components/photo-strip";
import { Alert, Button, Card, Chip, Modal, Skeleton } from "../../../../components/ui";
import { VehiclePositionEmpty } from "../../../../components/vehicle-drawing";
import { useEvidenceSources } from "../../../checklists/components/ChecklistEvidencePhotos";
import { numberRepeatedLabels, shortPositionLabel } from "../inspection-photos.labels";
import { isLegacyDocument, LEGACY_MEDIA_STAGE_LABELS, legacyMediaLabel, legacyMediaPath, legacyMediaSide, type LegacyMediaPiece, type LegacyMediaStage } from "../legacy-media.logic";
import { downloadInspectionPhoto } from "../processes.service";
import type { ProcessesApiContext } from "../processes.types";
import { useInspectionPhoto } from "../useInspectionPhoto";
import { useLegacyMedia } from "../useLegacyMedia";
import { PhotoGallery, type GalleryPhoto } from "./InspectionPhotosPanel";

// B-LEG-M02-15 15c — "Fotos e documentos da vistoria antiga" na ficha: só leitura, no visualizador das fotos da
// vistoria. Arquivo não conferido aparece com o rótulo do servidor e não abre.

const ORIGIN = "Veio do sistema antigo";
const TITLE = "Fotos e documentos da vistoria antiga";

/** `shownIds`: o que "Fotos do sistema antigo" já mostra; `null` enquanto ela ainda carrega. */
export function LegacyMediaSection({ processId, context, shownIds }: { readonly processId: string; readonly context: ProcessesApiContext; readonly shownIds: ReadonlySet<string> | null }) {
  const { state, retry } = useLegacyMedia(processId, context);

  if (state.status === "hidden") return null;
  const media = state.status === "ready" ? state.media : null;
  if (media && media.pieces.length === 0 && media.counters.length === 0) return null;

  const all = media && shownIds ? media.pieces : [];
  // Número quando o rótulo se repete na etapa, como nas fotos do sistema antigo.
  const labels = new Map<string, string>();
  const stages = (Object.keys(LEGACY_MEDIA_STAGE_LABELS) as LegacyMediaStage[]).map((stage) => {
    const ofStage = all.filter((piece) => piece.stage === stage);
    numberRepeatedLabels(ofStage.map((piece) => shortPositionLabel(legacyMediaLabel(piece)))).forEach((label, index) => labels.set(ofStage[index]!.id, label));
    return { stage, pieces: ofStage.filter((piece) => !shownIds!.has(piece.id)) };
  }).filter((group) => group.pieces.length > 0);
  const repeated = all.filter((piece) => shownIds!.has(piece.id)).length;
  const loading = state.status === "loading" || (media !== null && shownIds === null);

  return (
    <Card title={TITLE} action={media ? <Chip tone="info">{ORIGIN}</Chip> : undefined}>
      {loading ? (
        <div role="status" aria-label="Carregando fotos e documentos da vistoria antiga"><Skeleton lines={3} /></div>
      ) : state.status === "denied" ? (
        <StatePanel tone="forbidden" title="Sem acesso às fotos e documentos da vistoria antiga" detail="Seu perfil não tem permissão para consultar os arquivos antigos deste processo." />
      ) : state.status === "error" ? (
        <div className="inspection-photos">
          <Alert title="Não foi possível carregar as fotos e documentos da vistoria antiga" tone="danger">Confira a conexão e tente de novo.</Alert>
          <div className="inspection-photos__actions"><Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button></div>
        </div>
      ) : (
        <div className="inspection-photos">
          {media!.counters.length > 0 ? (
            <div className="inspection-photos__actions" aria-label="Arquivos esperados e encontrados">
              {media!.counters.map((counter, index) => (
                <Chip key={index} tone={counter.found < counter.declared ? "warning" : "default"}>
                  {`${counter.label}: ${counter.found} de ${counter.declared}${counter.found < counter.declared ? `, faltam ${counter.declared - counter.found}` : ""}`}
                </Chip>
              ))}
            </div>
          ) : null}
          {repeated > 0 ? <p>{repeated === 1 ? "1 foto já aparece" : `${repeated} fotos já aparecem`} em Fotos do sistema antigo.</p> : null}
          <LegacyMediaGroups groups={stages} labels={labels} processId={processId} context={context} />
        </div>
      )}
    </Card>
  );
}

/** A faixa de fotos e os outros arquivos da seção ou do detalhe da vistoria antiga. */
export function LegacyMediaGroups({ groups, labels, processId, context }: { readonly groups: readonly { readonly stage: LegacyMediaStage; readonly pieces: readonly LegacyMediaPiece[] }[]; readonly labels: ReadonlyMap<string, string>; readonly processId: string; readonly context: ProcessesApiContext }) {
  const [galleryId, setGalleryId] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [photoAttempt, setPhotoAttempt] = useState(0);
  const shown = groups.flatMap((group) => group.pieces);
  const photos = shown.filter((piece) => piece.kind === "photo");
  const otherGroups = groups.map(({ stage, pieces }) => ({ stage, pieces: pieces.filter((piece) => piece.kind !== "photo") }));
  const gallery: GalleryPhoto[] = otherGroups.flatMap((group) => group.pieces).filter((piece) => piece.available && !isLegacyDocument(piece)).map((piece) => ({
    id: piece.id,
    fileUrl: legacyMediaPath(processId, piece.id),
    label: labels.get(piece.id)!,
    stageLabel: LEGACY_MEDIA_STAGE_LABELS[piece.stage],
    note: ORIGIN,
    side: legacyMediaSide(piece),
  }));
  const galleryIndex = gallery.findIndex((photo) => photo.id === galleryId);
  const openDocument = shown.find((piece) => piece.id === documentId);
  return (
    <>
      {photos.length > 0 ? (
        <LegacyProtectedPhotoStrip
          key={JSON.stringify([processId, context.tenantId, context.branchId, photoAttempt, photos.map(({ id, available }) => [id, available])])}
          label="Fotos da vistoria antiga"
          items={photos.map((piece) => ({
            id: piece.id,
            caption: labels.get(piece.id) ?? "Foto",
            path: legacyMediaPath(processId, piece.id),
            group: LEGACY_MEDIA_STAGE_LABELS[piece.stage],
            side: legacyMediaSide(piece),
            available: piece.available,
            emptyStatus: piece.pendingLabel,
          }))}
          context={context}
          onRetry={() => setPhotoAttempt((attempt) => attempt + 1)}
        />
      ) : null}
      {otherGroups.filter((group) => group.pieces.length > 0).map((group) => (
        <div key={group.stage}>
          <h4>{LEGACY_MEDIA_STAGE_LABELS[group.stage]}</h4>
          <div className="inspection-photos__thumbs">
            {group.pieces.map((piece) => (
              <MediaTile key={piece.id} piece={piece} label={labels.get(piece.id)!} processId={processId} context={context}
                onOpenPhoto={() => setGalleryId(piece.id)} onOpenDocument={() => setDocumentId(piece.id)} />
            ))}
          </div>
        </div>
      ))}
      {galleryIndex >= 0 ? (
        <PhotoGallery photos={gallery} index={galleryIndex} context={context} onIndex={(index) => setGalleryId(gallery[index]!.id)} onClose={() => setGalleryId(null)} />
      ) : null}
      {openDocument ? (
        <DocumentViewer name={`${labels.get(openDocument.id)!} · ${LEGACY_MEDIA_STAGE_LABELS[openDocument.stage]}`} path={legacyMediaPath(processId, openDocument.id)} context={context} onClose={() => setDocumentId(null)} />
      ) : null}
    </>
  );
}

type ProtectedPhoto = Omit<PhotoStripItem, "src"> & { readonly path: string; readonly available: boolean };

export function LegacyProtectedPhotoStrip({ label, items, context, onRetry }: {
  readonly label: string;
  readonly items: readonly ProtectedPhoto[];
  readonly context: ProcessesApiContext;
  readonly onRetry: () => void;
}) {
  const sources = useEvidenceSources(items.filter((item) => item.available), async (item) => {
    const blob = await downloadInspectionPhoto(context, item.path, AbortSignal.timeout(15_000));
    return {
      blob,
      objectUrl: URL.createObjectURL(blob),
      fileName: item.caption,
      mimeType: blob.type,
    };
  });
  return (
    <>
      <PhotoStrip
        label={label}
        items={items.map(({ path: _path, available, ...item }) => ({
          ...item,
          src: available ? sources[item.id] : null,
          emptyStatus: available ? "Não foi possível carregar a foto." : item.emptyStatus,
        }))}
      />
      {items.some((item) => item.available && sources[item.id] === null) ? (
        <Button type="button" size="sm" variant="secondary" onClick={onRetry}>Tentar carregar as fotos de novo</Button>
      ) : null}
    </>
  );
}

function MediaTile({ piece, label, processId, context, onOpenPhoto, onOpenDocument }: { readonly piece: LegacyMediaPiece; readonly label: string; readonly processId: string; readonly context: ProcessesApiContext; readonly onOpenPhoto: () => void; readonly onOpenDocument: () => void }) {
  const side = legacyMediaSide(piece);
  if (!piece.available) return <VehiclePositionEmpty side={side} label={label} status={piece.pendingLabel} />;
  if (isLegacyDocument(piece)) {
    return (
      <button type="button" className="inspection-photos__tile" aria-label={`Abrir documento: ${label}`} onClick={onOpenDocument}>
        <FileText size={32} aria-hidden />
        <span className="inspection-photos__caption">{label}</span>
      </button>
    );
  }
  return <MediaImage label={label} side={side} path={legacyMediaPath(processId, piece.id)} context={context} onOpen={onOpenPhoto} />;
}

function MediaImage({ label, side, path, context, onOpen }: { readonly label: string; readonly side: GalleryPhoto["side"]; readonly path: string; readonly context: ProcessesApiContext; readonly onOpen: () => void }) {
  const { state, retry } = useInspectionPhoto(path, context);
  if (state.status === "error") {
    return (
      <VehiclePositionEmpty side={side} label={label} status={state.message}>
        <Button type="button" size="sm" variant="secondary" aria-label={`Tentar de novo: ${label}`} onClick={retry}>Tentar de novo</Button>
      </VehiclePositionEmpty>
    );
  }
  if (state.status === "loading") {
    return <div className="inspection-photos__tile"><p>Carregando foto…</p><span className="inspection-photos__caption">{label}</span></div>;
  }
  return (
    <button type="button" aria-label={`Abrir ${label}`} onClick={onOpen}>
      <img src={state.url} alt={`${label}, ${ORIGIN.toLowerCase()}`} />
      <span className="inspection-photos__caption">{label}</span>
    </button>
  );
}

// O tipo do arquivo é decidido pelos bytes no servidor: PDF e imagem têm prévia; o resto só baixa.
function DocumentViewer({ name, path, context, onClose }: { readonly name: string; readonly path: string; readonly context: ProcessesApiContext; readonly onClose: () => void }) {
  const { state, retry } = useInspectionPhoto(path, context);
  return (
    <Modal title={name} open size="lg" onClose={onClose}>
      {state.status === "loading" ? <p role="status">Carregando documento…</p>
        : state.status === "error" ? (
          <Alert title="Não foi possível abrir o documento" tone="danger">
            <p>Confira a conexão e tente de novo.</p>
            <Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button>
          </Alert>
        ) : (
          <div className="inspection-photos">
            <div className="inspection-photos__gallery-actions">
              <small>{ORIGIN}</small>
              <a className="ui-button ui-button--secondary ui-button--sm" href={state.url} download={`documento-do-sistema-antigo${EXTENSIONS[state.contentType] ?? ""}`}><Download size={14} aria-hidden /> Baixar</a>
            </div>
            {state.contentType === "application/pdf" ? <iframe title={name} src={state.url} style={{ width: "100%", height: "60vh", border: 0 }} />
              : state.contentType.startsWith("image/") ? <img src={state.url} alt={name} style={{ maxWidth: "100%", maxHeight: "60vh", objectFit: "contain", display: "block", margin: "0 auto" }} />
              : <p>Este arquivo não tem prévia. Use Baixar para abrir.</p>}
          </div>
        )}
    </Modal>
  );
}

const EXTENSIONS: Readonly<Record<string, string>> = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
