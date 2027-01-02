import { useEffect, useMemo, useState } from "react";

import { isMockMode } from "../../config/env";
import { apiRequest } from "../../services/api/client";
import { stampRequest, useOpenYard } from "../patios/yards/openYard";
import type { YardsApiContext } from "../patios/yards/yards.types";

// B-SIDEBAR-NOME-PATIO (D-DONO-0101-SIDEBAR-NOME-DO-PATIO) — o nome ao lado da caminhonete, no menu lateral:
//   · página de um pátio (`/patios/patios/:yardId` e filhas): o nome que a própria página leu (`openYard`), para todos;
//   · quem só alcança um pátio (`GET /me`, `onlyYard`): o nome dele no resto do sistema (e enquanto a página carrega);
//   · o resto: o nome da organização ativa.
// `null` = só a caminhonete: carregando, falhou ou a resposta é de outra organização. Cada leitura fica presa à pessoa e à
// organização que a pediram, então o nome anterior nunca sobra na troca. Nenhum nome é escrito aqui.
//
// Ordem: todo nome de pátio leva o carimbo do PEDIDO que o trouxe (`/me` ou a ficha) e vale o do pedido mais novo. Resposta
// atrasada nunca sobrescreve: nada é gravado por cima, o nome é escolhido a cada desenho.

const YARD_PATH = /^\/patios\/patios\/([^/]+)/;

export function yardIdOfPath(pathname: string): string | null {
  return YARD_PATH.exec(pathname)?.[1] ?? null;
}

type Me = { readonly data?: { readonly tenant?: { readonly id?: string }; readonly onlyYard?: Reach["onlyYard"] } };
/** `onlyYard` já conferido: o único pátio da pessoa, ou `null` quando ela alcança nenhum ou vários. */
type Reach = { readonly onlyYard: { readonly id?: string; readonly name?: string } | null; readonly seq: number };
type Named = { readonly name?: string; readonly seq: number };

async function readReach(context: YardsApiContext): Promise<Reach | null> {
  const seq = stampRequest();
  const data = (await apiRequest<Me>("/me", context)).data;
  if (!data || data.onlyYard === undefined || data.tenant?.id !== context.tenantId) return null;
  return { onlyYard: data.onlyYard, seq };
}

export function useSidebarPlaceName({ owner, context, organizationName, pathname }: {
  /** Pessoa e organização: muda o dono, o que foi lido antes não vale. */
  readonly owner: string;
  readonly context: YardsApiContext | null;
  readonly organizationName: string | null;
  readonly pathname: string;
}): string | null {
  const mock = isMockMode();
  const yardId = yardIdOfPath(pathname);
  const reach = useOwned(owner, mock ? null : context, () => readReach(context!));
  const openYard = useOpenYard();
  // Ficha lida antes desta pessoa/organização chegar não vale para ela.
  const since = useMemo(() => stampRequest(), [owner]);
  const page = openYard && openYard.tenantId === context?.tenantId && openYard.seq > since ? openYard : null;

  // O que as fichas já leram, por pátio, para o nome novo continuar valendo depois de sair delas. Sem nova leitura.
  const [seen, setSeen] = useState<{ owner: string; yards: Readonly<Record<string, Named>> } | null>(null);
  useEffect(() => {
    if (!page) return;
    setSeen((previous) => {
      const yards = previous?.owner === owner ? previous.yards : {};
      return (yards[page.id]?.seq ?? 0) >= page.seq ? previous : { owner, yards: { ...yards, [page.id]: page } };
    });
  }, [page?.id, page?.seq, owner]);

  /** Entre o que o `/me` e as fichas disseram deste pátio, o nome do pedido mais novo. */
  const newestName = (id: string): string | null => {
    const known: Array<Named | null | undefined> = [
      reach?.onlyYard?.id === id ? { name: reach.onlyYard.name, seq: reach.seq } : null,
      seen?.owner === owner ? seen.yards[id] : null,
      page?.id === id ? page : null,
    ];
    return known.reduce<Named | null>((best, next) => (next && (!best || next.seq > best.seq) ? next : best), null)?.name ?? null;
  };

  if (!context) return null;
  if (mock) return organizationName;
  if (!reach) return null;
  if (yardId && page?.id === yardId) return newestName(yardId);
  if (reach.onlyYard) return reach.onlyYard.id ? newestName(reach.onlyYard.id) : (reach.onlyYard.name ?? null);
  return yardId ? null : organizationName;
}

/** Uma leitura que só vale para o dono que a pediu. Relê quando um pátio é gravado (`yards:changed`). */
function useOwned<T>(owner: string, context: YardsApiContext | null, read: () => Promise<T | null>): T | null {
  const [state, setState] = useState<{ owner: string; value: T | null } | null>(null);

  useEffect(() => {
    if (!context) {
      setState(null);
      return;
    }
    let latest = 0;
    const refresh = async () => {
      const request = ++latest;
      const value = await read().catch(() => null);
      if (request === latest) setState({ owner, value });
    };
    void refresh();
    window.addEventListener("yards:changed", refresh);
    return () => {
      latest += 1;
      window.removeEventListener("yards:changed", refresh);
    };
    // `read` é recriada a cada desenho; o que ela lê está todo em `owner` e `context`.
  }, [owner, context]);

  return context && state?.owner === owner ? state.value : null;
}
