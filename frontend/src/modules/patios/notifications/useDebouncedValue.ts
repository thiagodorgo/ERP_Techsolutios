import { useEffect, useState } from "react";

import { debounce } from "./debounce";

// B-LEG-M01-08 — valor atrasado para a busca por placa: o primeiro render usa o valor imediato; mudanças
// seguintes só propagam depois que a digitação parar (debounce). Aplicado só à placa — paginação e bloco
// continuam imediatos.
export function useDebouncedValue<T>(value: T, waitMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const update = debounce(() => setDebounced(value), waitMs);
    update();
    return () => update.cancel();
  }, [value, waitMs]);
  return debounced;
}
