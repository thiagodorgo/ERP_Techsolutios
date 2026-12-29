import { useEffect, useRef, useState } from "react";

import { PhotoStrip, type PhotoStripItem } from "../../../components/photo-strip";
import { revokeChecklistAttachmentDownloadUrl } from "../checklist-attachments.service";
import type { ChecklistAttachment, ChecklistAttachmentDownloadResult } from "../types";

/** As fotos (imagens) já anexadas à vistoria, lidas pelo download protegido; os demais arquivos ficam na lista. */
export function ChecklistEvidencePhotos({
  title,
  attachments,
  minimum = 0,
  onDownload,
}: {
  readonly title: string;
  readonly attachments: readonly ChecklistAttachment[];
  /** Mínimo de fotos configurado no campo: o que falta aparece como lugar marcado. */
  readonly minimum?: number;
  readonly onDownload: (attachment: ChecklistAttachment) => Promise<ChecklistAttachmentDownloadResult>;
}) {
  const images = attachments.filter((attachment) => attachment.mimeType?.startsWith("image/"));
  const [sources, setSources] = useState<Readonly<Record<string, string | null>>>({});
  const urls = useRef(new Map<string, string>());
  const asked = useRef(new Set<string>());
  const alive = useRef(true);
  const key = images.map((attachment) => attachment.id).join();

  useEffect(() => {
    for (const attachment of images) {
      if (asked.current.has(attachment.id)) continue;
      asked.current.add(attachment.id);
      onDownload(attachment).then(
        (result) => {
          if (!alive.current) return revokeChecklistAttachmentDownloadUrl(result.objectUrl);
          urls.current.set(attachment.id, result.objectUrl);
          setSources((current) => ({ ...current, [attachment.id]: result.objectUrl }));
        },
        () => {
          if (alive.current) setSources((current) => ({ ...current, [attachment.id]: null }));
        },
      );
    }
  }, [key]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const url of urls.current.values()) revokeChecklistAttachmentDownloadUrl(url);
      urls.current.clear();
      asked.current.clear();
    };
  }, []);

  const items: PhotoStripItem[] = images.map((attachment, index) => ({
    id: attachment.id,
    caption: attachment.fileName ?? `Foto ${index + 1}`,
    src: sources[attachment.id],
    emptyStatus: "Foto não disponível",
  }));
  for (let index = images.length; index < minimum; index += 1) {
    items.push({ id: `falta-${index}`, caption: `Foto ${index + 1}`, src: null });
  }
  if (items.length === 0) return null;
  return <PhotoStrip items={items} label={`Fotos: ${title}`} />;
}
