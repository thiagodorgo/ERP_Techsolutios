import { useCallback, useEffect, useState } from "react";

import { getLegacyCutoverCurrent } from "./legacy-cutover.service";
import type { LegacyCutoverData } from "./legacy-cutover.types";
import { emptyLegacyCutover } from "./legacy-cutover.types";

// B-LEG-M14-11 (T5) — a leitura do console da volta. Uma única origem (o GET
// corrente); trocar de aparência não repete leitura (não há reflexo de data/escopo
// na tela). `refresh` com `background` marca o dado confirmado como desatualizado
// em vez de trocar por números novos quando a atualização falha: a tela nunca
// mistura duas leituras.

/** Regra pura da transição de atualização do console. O modo `background`
 * (atualização sobre um estado já confirmado) NÃO descarta o último dado válido:
 * uma atualização que falha ou cai em acesso negado marca o estado como
 * `stale` e preserva o conteúdo; uma atualização que responde bem substitui o
 * estado e limpa a marca. O modo primeiro plano (`background === false`, usado
 * no primeiro carregamento e no "Tentar de novo") substitui sempre pelo `next`. */
export function applyLegacyCutoverRefresh(
  current: LegacyCutoverData,
  next: LegacyCutoverData,
  background: boolean,
): LegacyCutoverData {
  if (!background) return next;
  if (next.failure !== null || next.forbidden) return { ...current, stale: true };
  return next;
}

export function useLegacyCutover() {
  const [data, setData] = useState<LegacyCutoverData>(() => emptyLegacyCutover("api"));
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    const next = await getLegacyCutoverCurrent();
    setData((current) => applyLegacyCutoverRefresh(current, next, background));
    setLoading(false);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return { data, loading, refresh };
}