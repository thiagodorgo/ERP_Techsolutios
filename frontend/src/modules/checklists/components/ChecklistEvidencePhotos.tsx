import { useEffect, useRef, useState } from "react";

import { PhotoStrip, type PhotoStripItem } from "../../../components/photo-strip";
import { revokeChecklistAttachmentDownloadUrl } from "../checklist-attachments.service";
import type { ChecklistAttachment, ChecklistAttachmentDownloadResult } from "../types";

/** Lê cada imagem uma vez pelo download protegido: URL, `null` quando não veio e `undefined` enquanto carrega. */
export function useEvidenceSources<T extends { readonly id: string }>(
  files: readonly T[],
  onDownload: (file: T) => Promise<ChecklistAttachmentDownloadResult>,
): Readonly<Record<string, string | null | undefined>> {
  const [sources, setSources] = useState<Readonly<Record<string, string | null>>>({});
  const urls = useRef(new Map<string, string>());
  const asked = useRef(new Set<string>());
  const alive = useRef(true);
  const key = files.map((file) => file.id).join();

  useEffect(() => {
    for (const file of files) {
      if (asked.current.has(file.id)) continue;
      asked.current.add(file.id);
      onDownload(file).then(
        (result) => {
          if (!alive.current) return revokeChecklistAttachmentDownloadUrl(result.objectUrl);
          urls.current.set(file.id, result.objectUrl);
          setSources((current) => ({ ...current, [file.id]: result.objectUrl }));
        },
        () => {
          if (alive.current) setSources((current) => ({ ...current, [file.id]: null }));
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

  return sources;
}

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
  const sources = useEvidenceSources(images, onDownload);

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
