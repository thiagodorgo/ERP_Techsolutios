import { useEffect, useState } from "react";

import { Button, Modal, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { getRemovalPhoto, listRemovalPhotos } from "../requests.service";
import type { RequestsApiContext } from "../requests.types";

type Photo = { readonly ref: string; readonly url: string };
type Load =
  | { readonly status: "loading" }
  | { readonly status: "denied" | "error" }
  | { readonly status: "ready"; readonly photos: readonly Photo[] };

/** 403 e 404: fora do alcance de quem abriu. Nada das fotos fica na tela. */
const isDenied = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

/** As fotos do pedido, para quem faz a triagem (o servidor confere o alcance em cada leitura). */
export function RemovalPhotos({ context, requestId }: { readonly context: RequestsApiContext; readonly requestId: string }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const urls: string[] = [];
    let active = true;
    setLoad({ status: "loading" });
    setOpen(null);
    void (async () => {
      const refs = await listRemovalPhotos(context, requestId);
      const photos: Photo[] = [];
      for (const ref of refs) {
        const blob = await getRemovalPhoto(context, requestId, ref, controller.signal);
        if (!active) return;
        const url = URL.createObjectURL(blob);
        urls.push(url);
        photos.push({ ref, url });
      }
      if (active) setLoad({ status: "ready", photos });
    })().catch((error: unknown) => {
      if (active) setLoad({ status: isDenied(error) ? "denied" : "error" });
    });
    return () => {
      active = false;
      controller.abort();
      for (const url of urls) URL.revokeObjectURL(url);
    };
    // Outra organização ou outra sessão chegam num `context` novo.
  }, [context, requestId, attempt]);

  const shown = load.status === "ready" && open !== null ? load.photos[open] : undefined;

  return (
    <section aria-label="Fotos do pedido">
      <h3 style={{ margin: "0 0 8px", fontSize: "var(--text-sm)" }}>Fotos do pedido</h3>
      {load.status === "loading" ? <Skeleton lines={2} /> : null}
      {load.status === "denied" ? <p role="note" style={noteStyle}>Acesso não permitido às fotos deste pedido.</p> : null}
      {load.status === "error" ? (
        <div role="alert" style={{ display: "flex", gap: "var(--space-12)", alignItems: "center", flexWrap: "wrap" }}>
          <span style={noteStyle}>Não foi possível carregar as fotos.</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>Tentar novamente</Button>
        </div>
      ) : null}
      {load.status === "ready" && load.photos.length === 0 ? <p style={noteStyle}>O pedido chegou sem fotos.</p> : null}
      {load.status === "ready" && load.photos.length > 0 ? (
        <div className="inspection-photos__gallery-thumbs" role="group" aria-label="Fotos enviadas pelo órgão">
          {load.photos.map((photo, index) => (
            <button key={photo.ref} type="button" aria-label={`Abrir foto ${index + 1}`} onClick={() => setOpen(index)}>
              <img src={photo.url} alt={`Foto ${index + 1} do pedido`} />
            </button>
          ))}
        </div>
      ) : null}
      {shown && open !== null ? (
        <Modal title={`Foto ${open + 1} do pedido`} open size="lg" onClose={() => setOpen(null)}>
          <img src={shown.url} alt={`Foto ${open + 1} do pedido, ampliada`} style={{ display: "block", width: "100%", maxHeight: "65vh", objectFit: "contain" }} />
        </Modal>
      ) : null}
    </section>
  );
}

const noteStyle = { margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" } as const;
