import { useState } from "react";

import { Alert, Button, Card, Chip, EmptyState, Skeleton } from "../../../../components/ui";
import { LEGACY_PHOTO_STAGE_LABELS, legacyPhotoLabel, legacyPhotoPath, type LegacyPhoto, type LegacyPhotoStage } from "../legacy-photos.logic";
import type { ProcessesApiContext } from "../processes.types";
import { useInspectionPhoto } from "../useInspectionPhoto";
import { useLegacyPhotos } from "../useLegacyPhotos";
import { PhotoGallery, type GalleryPhoto } from "./InspectionPhotosPanel";

// B-LEILAO-ENVIO-E-RETORNO FA2 — "Fotos do sistema antigo" na aba Fotos do dossiê: só leitura, no visualizador das
// fotos da vistoria. Sem foto do antigo a seção some.

const ORIGIN = "Veio do sistema antigo";

export function LegacyPhotosSection({ processId, context }: { readonly processId: string; readonly context: ProcessesApiContext }) {
  const { state, retry } = useLegacyPhotos(processId, context);
  const [galleryId, setGalleryId] = useState<string | null>(null);

  if (state.status === "ready" && state.photos.length === 0) return null;

  const photos = state.status === "ready" ? state.photos : [];
  const gallery: GalleryPhoto[] = photos.filter((photo) => photo.available).map((photo) => ({
    id: photo.id,
    fileUrl: legacyPhotoPath(processId, photo.id),
    caption: `${LEGACY_PHOTO_STAGE_LABELS[photo.stage]} · ${legacyPhotoLabel(photo.stage, photo.position)} · ${ORIGIN}`,
  }));
  const galleryIndex = gallery.findIndex((photo) => photo.id === galleryId);
  const stages = (Object.keys(LEGACY_PHOTO_STAGE_LABELS) as LegacyPhotoStage[]).filter((stage) => photos.some((photo) => photo.stage === stage));

  return (
    <Card title="Fotos do sistema antigo" action={state.status === "ready" ? <Chip tone="info">{ORIGIN}</Chip> : undefined}>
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
              <div className="inspection-photos__thumbs">
                {photos.filter((photo) => photo.stage === stage).map((photo) => (
                  <LegacyThumb key={photo.id} photo={photo} processId={processId} context={context} onOpen={() => setGalleryId(photo.id)} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {galleryIndex >= 0 ? (
        <PhotoGallery photos={gallery} index={galleryIndex} context={context} onIndex={(index) => setGalleryId(gallery[index]!.id)} onClose={() => setGalleryId(null)} />
      ) : null}
    </Card>
  );
}

function LegacyThumb({ photo, processId, context, onOpen }: { readonly photo: LegacyPhoto; readonly processId: string; readonly context: ProcessesApiContext; readonly onOpen: () => void }) {
  const label = legacyPhotoLabel(photo.stage, photo.position);
  if (!photo.available) {
    return <div className="inspection-photos__tile"><p>Foto não disponível</p><span title={label}>{label}</span></div>;
  }
  return <LegacyImage label={label} path={legacyPhotoPath(processId, photo.id)} context={context} onOpen={onOpen} />;
}

function LegacyImage({ label, path, context, onOpen }: { readonly label: string; readonly path: string; readonly context: ProcessesApiContext; readonly onOpen: () => void }) {
  const { state, retry } = useInspectionPhoto(path, context);
  if (state.status !== "ready") {
    return (
      <div className="inspection-photos__tile">
        {state.status === "loading" ? <p>Carregando foto…</p> : (
          <>
            <p>{state.message}</p>
            <Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button>
          </>
        )}
        <span title={label}>{label}</span>
      </div>
    );
  }
  return (
    <button type="button" aria-label={`Abrir ${label}`} onClick={onOpen}>
      <img src={state.url} alt={`${label}, ${ORIGIN.toLowerCase()}`} />
      <span title={label}>{label}</span>
    </button>
  );
}

export default LegacyPhotosSection;
