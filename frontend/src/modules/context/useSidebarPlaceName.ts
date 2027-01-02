import { useEffect, useState } from "react";

import { isMockMode } from "../../config/env";
import { apiRequest } from "../../services/api/client";
import { useOpenYard } from "../patios/yards/openYard";
import type { YardsApiContext } from "../patios/yards/yards.types";

// B-SIDEBAR-NOME-PATIO (D-DONO-0101-SIDEBAR-NOME-DO-PATIO) — o nome ao lado da caminhonete, no menu lateral:
//   · quem só alcança um pátio (`GET /me`, `onlyYard`): o nome dele, sempre;
//   · página de um pátio (`/patios/patios/:yardId` e filhas): o nome desse pátio, contado pela própria página (`openYard`);
//   · o resto: o nome da organização ativa.
// `null` = só a caminhonete: carregando, falhou ou a resposta é de outra organização. Cada leitura fica presa à pessoa e à
// organização que a pediram, então o nome anterior nunca sobra na troca. Nenhum nome é escrito aqui.

const YARD_PATH = /^\/patios\/patios\/([^/]+)/;

export function yardIdOfPath(pathname: string): string | null {
  return YARD_PATH.exec(pathname)?.[1] ?? null;
}

type Me = { readonly data?: { readonly tenant?: { readonly id?: string }; readonly onlyYard?: { readonly name?: string } | null } };
/** `onlyYard` já conferido: `name` do único pátio, ou `null` quando a pessoa alcança nenhum ou vários. */
type Reach = { readonly onlyYard: string | null };

async function readReach(context: YardsApiContext): Promise<Reach | null> {
  const data = (await apiRequest<Me>("/me", context)).data;
  if (!data || data.onlyYard === undefined || data.tenant?.id !== context.tenantId) return null;
  return { onlyYard: data.onlyYard?.name ?? null };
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

  if (!context) return null;
  if (mock) return organizationName;
  if (!reach) return null;
  if (reach.onlyYard) return reach.onlyYard;
  if (!yardId) return organizationName;
  return openYard && openYard.id === yardId && openYard.tenantId === context.tenantId ? openYard.name : null;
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
