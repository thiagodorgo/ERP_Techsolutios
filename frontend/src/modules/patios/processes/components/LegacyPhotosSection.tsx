import { StatePanel } from "../../../../components/patterns";
import { useState } from "react";

import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { numberRepeatedLabels, shortPositionLabel } from "../inspection-photos.labels";
import { LEGACY_PHOTO_STAGE_LABELS, legacyPhotoLabel, legacyPhotoPath, legacyPhotoSide, type LegacyPhotoStage } from "../legacy-photos.logic";
import type { ProcessesApiContext } from "../processes.types";
import { useLegacyPhotos } from "../useLegacyPhotos";
import { LegacyInspectionsSection } from "./LegacyInspectionsSection";
import { LegacyMediaSection, LegacyProtectedPhotoStrip } from "./LegacyMediaSection";

const ORIGIN = "Veio do sistema antigo";

export function LegacyPhotosSection({ processId, context }: { readonly processId: string; readonly context: ProcessesApiContext }) {
  const { state, retry } = useLegacyPhotos(processId, context);
  const [photoAttempt, setPhotoAttempt] = useState(0);

  const photos = state.status === "ready" ? state.photos : [];
  const shownIds = state.status === "loading" ? null : new Set(photos.map((photo) => photo.id));
  const items = (Object.keys(LEGACY_PHOTO_STAGE_LABELS) as LegacyPhotoStage[]).flatMap((stage) => {
    const group = photos.filter((photo) => photo.stage === stage);
    const captions = numberRepeatedLabels(group.map((photo) => shortPositionLabel(legacyPhotoLabel(stage, photo.position))));
    return group.map((photo, index) => ({
      id: photo.id,
      caption: captions[index]!,
      group: LEGACY_PHOTO_STAGE_LABELS[stage],
      dialogCaption: `${captions[index]!} · ${LEGACY_PHOTO_STAGE_LABELS[stage]}`,
      originNote: ORIGIN,
      side: legacyPhotoSide(stage, photo.position),
      path: legacyPhotoPath(processId, photo.id),
      available: photo.available,
      emptyStatus: "Foto não disponível",
    }));
  });

  return (
    <>
      {state.status === "ready" && items.length === 0 ? null : (
        <Card title="Fotos do sistema antigo" action={state.status === "ready" ? <Chip tone="info">{ORIGIN}</Chip> : undefined}>
          {state.status === "loading" ? (
            <div role="status" aria-label="Carregando fotos do sistema antigo"><Skeleton lines={3} /></div>
          ) : state.status === "denied" ? (
            <StatePanel tone="forbidden" title="Sem acesso às fotos do sistema antigo" detail="Seu perfil não tem permissão para consultar as fotos deste processo." />
          ) : state.status === "error" ? (
            <div className="inspection-photos">
              <Alert title="Não foi possível carregar as fotos do sistema antigo" tone="danger">Confira a conexão e tente de novo.</Alert>
              <div className="inspection-photos__actions"><Button type="button" size="sm" variant="secondary" onClick={retry}>Tentar de novo</Button></div>
            </div>
          ) : (
            <LegacyProtectedPhotoStrip
              key={JSON.stringify([processId, context.tenantId, context.branchId, photoAttempt, items.map(({ id, available }) => [id, available])])}
              label="Fotos do sistema antigo"
              items={items}
              context={context}
              onRetry={() => setPhotoAttempt((attempt) => attempt + 1)}
            />
          )}
        </Card>
      )}
      <LegacyInspectionsSection processId={processId} context={context} />
      <LegacyMediaSection processId={processId} context={context} shownIds={shownIds} />
    </>
  );
}

export default LegacyPhotosSection;
