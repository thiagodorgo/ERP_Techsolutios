import { useEffect, useState } from "react";

import { fetchBranchLogoObjectUrl, fetchYardLogoObjectUrl, getBranch, getYardBranchId } from "./branches.service";
import type { BranchItem, BranchesApiContext } from "./branches.types";

// B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 1) — a MARCA DA FILIAL nos documentos impressos (recibo de liberação,
// dossiê impresso e notificação ao proprietário). A filial emissora é a do pátio do processo (GET /yards/:id →
// branchId → GET /branches/:id); o logo vem pelo mesmo caminho autenticado da prévia (blob → object URL, nunca URL
// assinada nem storage key — §B2 item 8) e só libera a impressão DEPOIS de decodificado: imprimir antes faria o
// documento sair sem a imagem. Sem logo → o nome da filial. Falha (403, rede, pátio sem filial) → "indisponível" e
// o documento sai sem marca de filial — nunca com a marca de outra.
//
// B-LEG-IMPRESSOS-F2b (E4.1/E5.3, D-DONO-0512-LOGO-TODOS-VEEM) — o LOGO tem carga própria, independente do cadastro:
// `GET /branches/logo-by-yard/:yardId` devolve só a imagem a todo membro da organização. Quem não lê o cadastro da
// filial (403) continua recebendo a imagem. No modo "external", o cadastro não busca imagem nenhuma (um download só).

export type IssuingBranchState =
  /** Sem pátio ou sem contexto: não há filial a buscar (o documento usa o nome da organização). */
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly branch: BranchItem; readonly logoUrl: string | null }
  | { readonly status: "unavailable" };

/** Estado da carga independente do logo: a URL só existe no "ready" (já decodificada). */
export type IssuingLogoState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly logoUrl: string }
  | { readonly status: "unavailable" };

export type IssuingBranchDeps = {
  readonly getYardBranchId: typeof getYardBranchId;
  readonly getBranch: typeof getBranch;
  readonly fetchLogoObjectUrl: typeof fetchBranchLogoObjectUrl;
  /** Espera a imagem decodificar antes de liberar a impressão. */
  readonly decodeImage: (url: string) => Promise<void>;
};

export type IssuingLogoDeps = {
  readonly fetchYardLogoObjectUrl: typeof fetchYardLogoObjectUrl;
  /** Espera a imagem decodificar antes de liberar a impressão. */
  readonly decodeImage: (url: string) => Promise<void>;
};

/** Decodifica a imagem no navegador (sem `Image`, como no SSR, não há o que esperar). */
export async function decodeImageInBrowser(url: string): Promise<void> {
  if (typeof Image === "undefined") return;
  const image = new Image();
  image.src = url;
  if (typeof image.decode === "function") await image.decode();
}

const DEFAULT_DEPS: IssuingBranchDeps = {
  getYardBranchId,
  getBranch,
  fetchLogoObjectUrl: fetchBranchLogoObjectUrl,
  decodeImage: decodeImageInBrowser,
};

const DEFAULT_LOGO_DEPS: IssuingLogoDeps = {
  fetchYardLogoObjectUrl,
  decodeImage: decodeImageInBrowser,
};

/** `true` quando a marca já está decidida (com logo, só com nome, ou sem filial) — só então se imprime. */
export function isIssuingBranchSettled(state: IssuingBranchState): boolean {
  return state.status !== "loading";
}

/** `true` quando o logo já está decidido (pronto, sem logo ou falhou) — só então se imprime. */
export function isIssuingLogoSettled(state: IssuingLogoState): boolean {
  return state.status !== "loading";
}

/** Resolve a filial emissora do pátio. Nunca lança: falha vira "unavailable". */
export async function loadIssuingBranch(
  context: BranchesApiContext,
  yardId: string,
  deps: IssuingBranchDeps = DEFAULT_DEPS,
  options: { readonly logoMode?: "internal" | "external" } = {},
): Promise<Exclude<IssuingBranchState, { status: "idle" | "loading" }>> {
  const logoMode = options.logoMode ?? "internal";
  let branch: BranchItem | null;
  try {
    const branchId = await deps.getYardBranchId(context, yardId);
    if (!branchId) return { status: "unavailable" };
    branch = await deps.getBranch(context, branchId);
  } catch {
    return { status: "unavailable" };
  }
  if (!branch) return { status: "unavailable" };
  // Modo "external": a imagem é de `useIssuingLogo`; o cadastro não baixa nem decodifica logo nenhum.
  if (logoMode === "external") return { status: "ready", branch, logoUrl: null };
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
  options: { readonly logoMode?: "internal" | "external" } = {},
): IssuingBranchState {
  const logoMode = options.logoMode ?? "internal";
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
    void loadIssuingBranch(context, yardId, deps, { logoMode }).then((next) => {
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
    // `deps` é estável por chamada (padrão ou injetado pelo teste); o contexto, o pátio e o modo decidem a busca.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context, yardId, logoMode]);

  return state;
}

/** Busca o logo do pátio e espera decodificar. Nunca lança: falha (404, 403, rede, decode) vira "unavailable". */
export async function loadIssuingLogo(
  context: BranchesApiContext,
  yardId: string,
  deps: IssuingLogoDeps = DEFAULT_LOGO_DEPS,
): Promise<Extract<IssuingLogoState, { status: "ready" | "unavailable" }>> {
  let createdUrl: string | null = null;
  try {
    const logoUrl = await deps.fetchYardLogoObjectUrl(context, yardId);
    createdUrl = logoUrl;
    await deps.decodeImage(logoUrl); // print-logo-ready
    return { status: "ready", logoUrl };
  } catch {
    if (createdUrl) URL.revokeObjectURL(createdUrl);
    return { status: "unavailable" };
  }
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

/** Logo do pátio para os documentos impressos, independente do cadastro da filial. */
export function useIssuingLogo(
  context: BranchesApiContext | undefined,
  yardId: string | null | undefined,
  deps: IssuingLogoDeps = DEFAULT_LOGO_DEPS,
): IssuingLogoState {
  return useDecodedLogo(context, yardId, (ctx: BranchesApiContext, id: string) => loadIssuingLogo(ctx, id, deps));
}
