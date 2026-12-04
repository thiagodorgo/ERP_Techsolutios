import { useEffect, useState } from "react";

import { fetchBranchLogoObjectUrl, getBranch, getYardBranchId } from "./branches.service";
import type { BranchItem, BranchesApiContext } from "./branches.types";

// B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 1) — a MARCA DA FILIAL nos documentos impressos (recibo de liberação,
// dossiê impresso e notificação ao proprietário). A filial emissora é a do pátio do processo (GET /yards/:id →
// branchId → GET /branches/:id); o logo vem pelo mesmo caminho autenticado da prévia (blob → object URL, nunca URL
// assinada nem storage key — §B2 item 8) e só libera a impressão DEPOIS de decodificado: imprimir antes faria o
// documento sair sem a imagem. Sem logo → o nome da filial. Falha (403, rede, pátio sem filial) → "indisponível" e
// o documento sai sem marca de filial — nunca com a marca de outra.

export type IssuingBranchState =
  /** Sem pátio ou sem contexto: não há filial a buscar (o documento usa o nome da organização). */
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly branch: BranchItem; readonly logoUrl: string | null }
  | { readonly status: "unavailable" };

export type IssuingBranchDeps = {
  readonly getYardBranchId: typeof getYardBranchId;
  readonly getBranch: typeof getBranch;
  readonly fetchLogoObjectUrl: typeof fetchBranchLogoObjectUrl;
  /** Espera a imagem decodificar antes de liberar a impressão. */
  readonly decodeImage: (url: string) => Promise<void>;
};

async function decodeInBrowser(url: string): Promise<void> {
  if (typeof Image === "undefined") return;
  const image = new Image();
  image.src = url;
  if (typeof image.decode === "function") await image.decode();
}

const DEFAULT_DEPS: IssuingBranchDeps = {
  getYardBranchId,
  getBranch,
  fetchLogoObjectUrl: fetchBranchLogoObjectUrl,
  decodeImage: decodeInBrowser,
};

/** `true` quando a marca já está decidida (com logo, só com nome, ou sem filial) — só então se imprime. */
export function isIssuingBranchSettled(state: IssuingBranchState): boolean {
  return state.status !== "loading";
}

/** Resolve a filial emissora do pátio. Nunca lança: falha vira "unavailable". */
export async function loadIssuingBranch(
  context: BranchesApiContext,
  yardId: string,
  deps: IssuingBranchDeps = DEFAULT_DEPS,
): Promise<Exclude<IssuingBranchState, { status: "idle" | "loading" }>> {
  let branch: BranchItem | null;
  try {
    const branchId = await deps.getYardBranchId(context, yardId);
    if (!branchId) return { status: "unavailable" };
    branch = await deps.getBranch(context, branchId);
  } catch {
    return { status: "unavailable" };
  }
  if (!branch) return { status: "unavailable" };
  if (!branch.logoAttachmentId) return { status: "ready", branch, logoUrl: null };
  let logoUrl: string | null = null;
  try {
    logoUrl = await deps.fetchLogoObjectUrl(context, branch.id);
    await deps.decodeImage(logoUrl);
    return { status: "ready", branch, logoUrl };
  } catch {
    // Logo ilegível ou negado: o documento sai com o NOME desta filial (a maquete: "sem logo, o nome").
    if (logoUrl) URL.revokeObjectURL(logoUrl);
    return { status: "ready", branch, logoUrl: null };
  }
}

export function useIssuingBranch(
  context: BranchesApiContext | undefined,
  yardId: string | null | undefined,
  deps: IssuingBranchDeps = DEFAULT_DEPS,
): IssuingBranchState {
  const enabled = Boolean(context && yardId);
  const [state, setState] = useState<IssuingBranchState>(enabled ? { status: "loading" } : { status: "idle" });

  useEffect(() => {
    if (!context || !yardId) {
      setState({ status: "idle" });
      return;
    }
    let cancelled = false;
    let createdUrl: string | null = null;
    setState({ status: "loading" });
    void loadIssuingBranch(context, yardId, deps).then((next) => {
      if (next.status === "ready" && next.logoUrl) createdUrl = next.logoUrl;
      if (cancelled) {
        if (createdUrl) URL.revokeObjectURL(createdUrl);
        return;
      }
      setState(next);
    });
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
    // `deps` é estável por chamada (padrão ou injetado pelo teste); o contexto e o pátio decidem a busca.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context, yardId]);

  return state;
}
