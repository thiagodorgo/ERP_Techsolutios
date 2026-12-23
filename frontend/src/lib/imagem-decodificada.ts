import { useEffect, useState } from "react";

// A espera pela imagem do logotipo nos documentos impressos. Não sabe de onde a imagem vem: quem chama entrega a função que a traz.

/** Estado da carga independente do logo: a URL só existe no "ready" (já decodificada). */
export type IssuingLogoState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly logoUrl: string }
  | { readonly status: "unavailable" };

/** Decodifica a imagem no navegador (sem `Image`, como no SSR, não há o que esperar). */
export async function decodeImageInBrowser(url: string): Promise<void> {
  if (typeof Image === "undefined") return;
  const image = new Image();
  image.src = url;
  if (typeof image.decode === "function") await image.decode();
}

type LogoEntry<C> = { readonly context: C | undefined; readonly id: string | null | undefined; readonly state: IssuingLogoState };

/**
 * Carga de uma imagem já decodificada, presa ao par (contexto, id): ao trocar qualquer um dos dois, o resultado
 * anterior deixa de valer NO MESMO quadro (nunca a imagem de A sob B), a URL anterior é revogada e a resposta
 * atrasada de A é descartada. Uma tentativa por par; sem nova tentativa automática.
 */
export function useDecodedLogo<C>(
  context: C | undefined,
  id: string | null | undefined,
  load: (context: C, id: string) => Promise<Extract<IssuingLogoState, { status: "ready" | "unavailable" }>>,
): IssuingLogoState {
  const enabled = Boolean(context && id);
  const [entry, setEntry] = useState<LogoEntry<C>>({ context, id, state: enabled ? { status: "loading" } : { status: "idle" } });

  useEffect(() => {
    if (!context || !id) {
      setEntry({ context, id, state: { status: "idle" } });
      return;
    }
    let cancelled = false;
    let createdUrl: string | null = null;
    setEntry({ context, id, state: { status: "loading" } });
    void load(context, id).then((next) => {
      if (next.status === "ready") createdUrl = next.logoUrl;
      if (cancelled) {
        if (createdUrl) URL.revokeObjectURL(createdUrl);
        return;
      }
      setEntry({ context, id, state: next });
    });
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
    // `load` é estável por chamada; o contexto e o id decidem a busca.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context, id]);

  if (entry.context !== context || entry.id !== id) return enabled ? { status: "loading" } : { status: "idle" };
  return entry.state;
}
