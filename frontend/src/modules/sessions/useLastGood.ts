import { useRef } from "react";

// Guarda o último dado bom da organização em uso: queda de rede ou 5xx mantém a tela com o aviso de desatualizado;
// recusa do servidor (`drop`) apaga o que havia. Só grava quando o objeto de dado muda, para a troca de organização
// não atribuir a resposta antiga à nova.
export type LastGood<T> = { readonly scope: string; readonly value: T; readonly at: string };

export function useLastGood<T>(data: object, ok: boolean, drop: boolean, value: T, scope: string): LastGood<T> | null {
  const ref = useRef<{ seen: object | null; good: LastGood<T> | null }>({ seen: null, good: null });
  if (drop) ref.current = { seen: null, good: null };
  else if (ok && ref.current.seen !== data) ref.current = { seen: data, good: { scope, value, at: new Date().toISOString() } };
  return ref.current.good?.scope === scope ? ref.current.good : null;
}
