import { useState } from "react";

import { Alert, Button, Card, Chip, EmptyState, Skeleton } from "../../../../components/ui";
import { VehiclePositionEmpty, type VehicleDrawingSide } from "../../../../components/vehicle-drawing";
import { numberRepeatedLabels, shortPositionLabel } from "../inspection-photos.labels";
import { LEGACY_PHOTO_STAGE_LABELS, legacyPhotoLabel, legacyPhotoPath, legacyPhotoSide, type LegacyPhoto, type LegacyPhotoStage } from "../legacy-photos.logic";
import type { ProcessesApiContext } from "../processes.types";
import { useInspectionPhoto } from "../useInspectionPhoto";
import { useLegacyPhotos } from "../useLegacyPhotos";
import { PhotoGallery, type GalleryPhoto } from "./InspectionPhotosPanel";
import { LegacyInspectionsSection } from "./LegacyInspectionsSection";
import { LegacyMediaSection } from "./LegacyMediaSection";

// B-LEILAO-ENVIO-E-RETORNO FA2 — "Fotos do sistema antigo" na aba Fotos do dossiê: só leitura, no visualizador das
// fotos da vistoria. Sem foto do antigo a seção some.

const ORIGIN = "Veio do sistema antigo";

export function LegacyPhotosSection({ processId, context }: { readonly processId: string; readonly context: ProcessesApiContext }) {
  const { state, retry } = useLegacyPhotos(processId, context);
  const [galleryId, setGalleryId] = useState<string | null>(null);

  // Fotos e documentos da vistoria antiga vêm logo abaixo, sem repetir o que já está aqui.
  const shownIds = state.status === "loading" ? null : new Set(state.status === "ready" ? state.photos.map((photo) => photo.id) : []);
  const media = (
    <>
      <LegacyInspectionsSection processId={processId} context={context} />
      <LegacyMediaSection processId={processId} context={context} shownIds={shownIds} />
    </>
  );

  // Sem foto do antigo o cartão some. A árvore não muda de forma: a seção de baixo não é montada duas vezes.
  const empty = state.status === "ready" && state.photos.length === 0;

  const photos = state.status === "ready" ? state.photos : [];
  // Uma legenda só para a miniatura e para o visualizador: a posição, com número quando se repete na etapa.
  const labels = new Map<string, string>();
  for (const stage of Object.keys(LEGACY_PHOTO_STAGE_LABELS) as LegacyPhotoStage[]) {
    const ofStage = photos.filter((photo) => photo.stage === stage);
    numberRepeatedLabels(ofStage.map((photo) => shortPositionLabel(legacyPhotoLabel(photo.stage, photo.position)))).forEach((label, index) => labels.set(ofStage[index]!.id, label));
  }
  const gallery: GalleryPhoto[] = photos.filter((photo) => photo.available).map((photo) => ({
    id: photo.id,
    fileUrl: legacyPhotoPath(processId, photo.id),
    label: labels.get(photo.id)!,
    stageLabel: LEGACY_PHOTO_STAGE_LABELS[photo.stage],
    note: ORIGIN,
    side: legacyPhotoSide(photo.stage, photo.position),
  }));
  const galleryIndex = gallery.findIndex((photo) => photo.id === galleryId);
  const stages = (Object.keys(LEGACY_PHOTO_STAGE_LABELS) as LegacyPhotoStage[]).filter((stage) => photos.some((photo) => photo.stage === stage));

  return (
    <>
      {empty ? null : <Card title="Fotos do sistema antigo" action={state.status === "ready" ? <Chip tone="info">{ORIGIN}</Chip> : undefined}>
        {state.status === "loading" ? (
          <div role="status" aria-label="Carregando fotos do sistema antigo"><Skeleton lines={3} /></div>
        ) : state.status === "denied" ? (
          <EmptyState title="Sem acesso às fotos do sistema antigo" detail="Seu perfil não tem permissão para consultar as fotos deste processo." />
        ) : state.status === "error" ? (
          <div className="inspection-photos">
            <Alert title="Não foi possível carregar as fotos do sistema antigo" tone="danger">Confira a conexão e tente de novo.</Alert>
            <div className="inspection-photos__actions"><Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button></div>
          </div>
        ) : (
          <div className="inspection-photos">
            {stages.map((stage) => (
              <div key={stage}>
                <h4>{LEGACY_PHOTO_STAGE_LABELS[stage]}</h4>
                <div className="inspection-photos__thumbs inspection-photos__gallery-thumbs" tabIndex={0} aria-label={`Fotos do sistema antigo: ${LEGACY_PHOTO_STAGE_LABELS[stage]}`} style={{ display: "grid", gridAutoColumns: "minmax(104px, 132px)", justifyContent: "start" }}>
                  {photos.filter((photo) => photo.stage === stage).map((photo) => (
                    <LegacyThumb key={photo.id} photo={photo} label={labels.get(photo.id)!} processId={processId} context={context} onOpen={() => setGalleryId(photo.id)} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {galleryIndex >= 0 ? (
          <PhotoGallery photos={gallery} index={galleryIndex} context={context} onIndex={(index) => setGalleryId(gallery[index]!.id)} onClose={() => setGalleryId(null)} />
        ) : null}
      </Card>}
      {media}
    </>
  );
}

function LegacyThumb({ photo, label, processId, context, onOpen }: { readonly photo: LegacyPhoto; readonly label: string; readonly processId: string; readonly context: ProcessesApiContext; readonly onOpen: () => void }) {
  const side = legacyPhotoSide(photo.stage, photo.position);
  if (!photo.available) return <VehiclePositionEmpty side={side} label={label} status="Foto não disponível" />;
  return <LegacyImage label={label} side={side} path={legacyPhotoPath(processId, photo.id)} context={context} onOpen={onOpen} />;
}

function LegacyImage({ label, side, path, context, onOpen }: { readonly label: string; readonly side: VehicleDrawingSide | null; readonly path: string; readonly context: ProcessesApiContext; readonly onOpen: () => void }) {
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

export default LegacyPhotosSection;
