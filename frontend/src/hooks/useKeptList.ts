import { useRef, useState } from "react";

// Lista que sobrevive à falha de atualização. O hook de dados troca a lista por vazia quando a consulta falha:
// aqui fica a última resposta boa, presa à organização e filial ativas. O registro devolvido pelo servidor ao
// salvar entra nela na hora — senão a próxima edição partiria do registro velho se a recarga falhasse.
export function useKeptList<T extends { readonly id: string }>({
  items,
  total,
  failed,
  scope,
  belongs = () => true,
}: {
  readonly items: readonly T[];
  readonly total: number;
  readonly failed: boolean;
  readonly scope: string;
  /** Diz se o registro salvo continua nesta lista (ex.: cidade que deixou de ser atendida sai). */
  readonly belongs?: (record: T) => boolean;
}) {
  const lastGood = useRef<{ scope: string; source: readonly T[]; items: readonly T[]; total: number; at: string } | null>(null);
  const seen = useRef<readonly T[]>(items);
  const [, setRevision] = useState(0);
  if (seen.current !== items) {
    seen.current = items;
    if (!failed) lastGood.current = { scope, source: items, items, total, at: new Date().toISOString() };
  }
  const good = lastGood.current?.scope === scope ? lastGood.current : null;
  const kept = failed && good && good.items.length > 0 ? good : null;
  const current = kept ?? (good && good.source === items ? good : null);

  function applySaved(saved: T | undefined) {
    const base = lastGood.current;
    if (!saved || base?.scope !== scope) return;
    const existed = base.items.some((item) => item.id === saved.id);
    const stays = belongs(saved);
    const next = existed
      ? base.items.flatMap((item) => (item.id !== saved.id ? [item] : stays ? [saved] : []))
      : stays
        ? [...base.items, saved]
        : base.items;
    lastGood.current = { ...base, items: next, total: base.total + next.length - base.items.length };
    setRevision((revision) => revision + 1);
  }

  return {
    rows: current ? current.items : items,
    total: current ? current.total : total,
    kept,
    unavailable: failed && !kept,
    applySaved,
  };
}
