import { useEffect, useRef, useState } from "react";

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

  useEffect(() => {
    const request = ++revision.current;
    if (!canSync) return;
    let active = true;
    void getAccountPreferences(context).then((preferences) => {
      const columns = preferences.listColumns?.[screen] ?? defaults;
      if (active && request === revision.current) {
        setSelection({ scope, columns });
        writeScreenColumns(storageKey, screen, columns);
      }
    }).catch(() => {
      // A lista pode abrir com a última escolha deste navegador enquanto a conta está indisponível.
    });
    return () => { active = false; };
  }, [canSync, context, defaults, scope, screen, storageKey]);

  const current = selection?.scope === scope ? selection : null;
  const visibleColumns = resolveVisibleColumns(current ? { [screen]: current.columns } : readColumnPrefs(storageKey), screen, options, defaults);

  function chooseColumns(next: readonly string[]) {
    const request = ++revision.current;
    const resolved = resolveVisibleColumns({ [screen]: next }, screen, options, defaults);
    const locked = new Set(options.filter((option) => option.locked).map((option) => option.key));
    const columns = resolved.filter((key) => !locked.has(key));
    setSelection({ scope, columns });
    writeScreenColumns(storageKey, screen, columns);
    if (!canSync) return;

    // A conta preserva as outras listas. Nesta lista, a última escolha deve chegar por último.
    writes.current = writes.current.then(async () => {
      await patchAccountPreferences(context, { listColumns: { [screen]: columns } });
    }).catch(() => {
      if (request === revision.current) {
        setSelection({ scope, columns, error: "As colunas foram ajustadas aqui. Não foi possível guardar a escolha na sua conta." });
      }
    });
  }

  return { visibleColumns, chooseColumns, saveError: current?.error };
}
