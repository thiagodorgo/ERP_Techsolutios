import { useCallback, useEffect, useRef } from "react";

import { usePaletteSource } from "../command-palette/sources";

type SearchableList<T> = {
  readonly firstSearchPage: (term: string) => readonly T[];
  readonly setSearch: (term: string) => void;
};

export function useDenseListPalette<T extends { readonly id: string }>(
  enabled: boolean,
  list: SearchableList<T>,
  label: (item: T) => string,
  open: (item: T) => void,
) {
  const { firstSearchPage, setSearch } = list;
  const active = useRef<symbol | null>(null);
  const source = useCallback((term: string) => {
    const scope = active.current;
    if (!scope) return [];
    return firstSearchPage(term).map((item) => ({
      id: item.id,
      label: label(item),
      open: () => {
        if (active.current !== scope) return;
        setSearch(term);
        open(item);
      },
    }));
  }, [firstSearchPage, label, open, setSearch]);

  useEffect(() => {
    active.current = enabled ? Symbol() : null;
    return () => { active.current = null; };
  }, [enabled, source]);
  usePaletteSource(enabled ? source : null);
}
