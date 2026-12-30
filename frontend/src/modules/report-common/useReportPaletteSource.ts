import { useLayoutEffect } from "react";

import { registerPaletteSource, type PaletteSource } from "../../components/command-palette/sources";

export function useReportPaletteSource(source: PaletteSource | null): void {
  useLayoutEffect(() => {
    if (!source) return undefined;
    let active = true;
    const unregister = registerPaletteSource(async (term) => {
      if (!active) return [];
      const items = await source(term);
      if (!active) return [];
      return items.map((item) => ({
        ...item,
        open: () => { if (active) item.open(); },
      }));
    });
    return () => { active = false; unregister(); };
  }, [source]);
}
