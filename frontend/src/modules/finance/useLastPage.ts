import { useEffect, type Dispatch, type SetStateAction } from "react";

type Page = { readonly size: number; readonly offset: number };

/** A lista encolheu e a página aberta deixou de existir: volta para a última que existe. `true` enquanto a volta não chega. */
export function useLastPage(page: Page, total: number | undefined, setPage: Dispatch<SetStateAction<Page>>): boolean {
  const last = total ? Math.floor((total - 1) / page.size) * page.size : null;
  const pastEnd = last !== null && page.offset > last;
  useEffect(() => {
    if (pastEnd && last !== null) setPage((current) => ({ ...current, offset: last }));
  }, [pastEnd, last, setPage]);
  return pastEnd;
}
