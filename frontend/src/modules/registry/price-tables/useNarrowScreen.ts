import { useEffect, useState } from "react";

// Tela estreita (notebook pequeno): as listas com valor escondem as colunas secundárias antes de cortar o valor.
const NARROW = "(max-width: 1100px)";

const matches = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(NARROW).matches;

export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(matches);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  return narrow;
}
