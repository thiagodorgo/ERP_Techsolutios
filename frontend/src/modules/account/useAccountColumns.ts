import { useCallback, useEffect, useRef, useState } from "react";

import {
  columnPrefsStorageKey,
  readColumnPrefs,
  resolveVisibleColumns,
  writeScreenColumns,
  type ColumnOption,
} from "../../components/dense-list";
import { getAccountPreferences, patchAccountPreferences, type AccountContext } from "./account.service";

type Selection = {
  readonly scope: string | null;
  readonly columns: readonly string[];
  readonly error?: string;
};

export function useAccountColumns({ context, userId, screen, options, defaults, enabled = true }: {
  readonly context: AccountContext;
  readonly userId: string | undefined;
  readonly screen: string;
  readonly options: readonly ColumnOption[];
  readonly defaults: readonly string[];
  readonly enabled?: boolean;
}) {
  const storageKey = columnPrefsStorageKey(context.tenantId, userId);
  const scope = storageKey && `${storageKey}:${screen}`;
  const canSync = enabled && Boolean(scope && context.token);
  const [selection, setSelection] = useState<Selection | null>(null);
  const revision = useRef(0);
  const writes = useRef(Promise.resolve());

  const optionalColumns = useCallback((next: readonly string[]) => {
    const resolved = resolveVisibleColumns({ [screen]: next }, screen, options, defaults);
    const locked = new Set(options.filter((option) => option.locked).map((option) => option.key));
    return resolved.filter((key) => !locked.has(key));
  }, [defaults, options, screen]);

  const saveColumns = useCallback((columns: readonly string[], request: number) => {
    // Nesta lista, a última escolha deve chegar por último.
    writes.current = writes.current.then(async () => {
      await patchAccountPreferences(context, { listColumns: { [screen]: columns } });
    }).catch(() => {
      if (request === revision.current) {
        setSelection({ scope, columns, error: "As colunas foram ajustadas aqui. Não foi possível guardar a escolha na sua conta." });
      }
    });
  }, [context, scope, screen]);

  useEffect(() => {
    const request = ++revision.current;
    if (!canSync) return;
    let active = true;
    void writes.current.then(() => getAccountPreferences(context)).then((preferences) => {
      if (!active || request !== revision.current) return;
      const accountColumns = preferences.listColumns?.[screen];
      if (accountColumns !== undefined) {
        setSelection({ scope, columns: accountColumns });
        writeScreenColumns(storageKey, screen, accountColumns);
        return;
      }

      const browserColumns = readColumnPrefs(storageKey)[screen];
      if (browserColumns !== undefined) saveColumns(optionalColumns(browserColumns), request);
    }).catch(() => {
      // A lista pode abrir com a última escolha deste navegador enquanto a conta está indisponível.
    });
    return () => { active = false; };
  }, [canSync, context, optionalColumns, saveColumns, scope, screen, storageKey]);

  const current = selection?.scope === scope ? selection : null;
  const visibleColumns = resolveVisibleColumns(current ? { [screen]: current.columns } : readColumnPrefs(storageKey), screen, options, defaults);

  function chooseColumns(next: readonly string[]) {
    const request = ++revision.current;
    const columns = optionalColumns(next);
    setSelection({ scope, columns });
    writeScreenColumns(storageKey, screen, columns);
    if (canSync) saveColumns(columns, request);
  }

  return { visibleColumns, chooseColumns, saveError: current?.error };
}
