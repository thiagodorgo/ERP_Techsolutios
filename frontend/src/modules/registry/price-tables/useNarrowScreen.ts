import { useEffect, useState } from "react";

// Tela estreita (notebook pequeno): as listas com valor escondem as colunas secundárias antes de cortar o valor.
const NARROW = "(max-width: 1100px)";

const matches = (media: string) => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(media).matches;

export function useNarrowScreen(media: string = NARROW): boolean {
  const [narrow, setNarrow] = useState(() => matches(media));

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(media);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, [media]);

  return narrow;
}
