import type { CSSProperties } from "react";
import { useEffect, useState } from "react";

import { fetchBranchLogoObjectUrl } from "../branches.service";
import type { BranchesApiContext } from "../branches.types";

// B-LEG-M12-11b — prévia do logo da filial: o binário vem autenticado como blob
// (GET /branches/:id/logo) e vira object URL, revogada no unmount/troca. Nunca URL assinada,
// storage key ou base64 no front (§B2 item 8). Sem logo (ou falha honesta na busca) → null:
// quem chama decide o fallback ("sem logo · os documentos saem só com o nome").
export function BranchLogoPreview({
  context,
  branchId,
  logoAttachmentId,
  width,
  height,
  alt,
  style,
}: {
  readonly context: BranchesApiContext;
  readonly branchId: string;
  readonly logoAttachmentId: string | null | undefined;
  readonly width: number;
  readonly height: number;
  readonly alt: string;
  readonly style?: CSSProperties;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!logoAttachmentId) {
      setObjectUrl(null);
      return;
    }
    let cancelled = false;
    let created: string | null = null;
    void fetchBranchLogoObjectUrl(context, branchId)
      .then((url) => {
        if (cancelled) URL.revokeObjectURL(url);
        else {
          created = url;
          setObjectUrl(url);
        }
      })
      .catch(() => {
        if (!cancelled) setObjectUrl(null);
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [context, branchId, logoAttachmentId]);

  if (!logoAttachmentId || !objectUrl) return null;
  return (
    <img
      src={objectUrl}
      alt={alt}
      width={width}
      height={height}
      style={{ objectFit: "contain", borderRadius: 8, border: "1px solid var(--border-subtle)", background: "var(--impresso-fundo)", ...style }}
    />
  );
}
