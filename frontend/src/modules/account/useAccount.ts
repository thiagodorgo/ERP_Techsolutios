// B-CONFIGURACOES-USUARIO (F4) — a conta, as preferências e a foto de QUEM ENTROU, nesta organização. Trocar de pessoa ou
// de organização recomeça tudo e descarta a resposta atrasada; ao sair, a foto some da memória do navegador.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import {
  ACCOUNT_CHANGED_EVENT,
  getAccount,
  getAccountPhoto,
  getAccountPreferences,
  type AccountContext,
  type AccountData,
  type AccountPreferences,
} from "./account.service";

export type AccountScope = "tenant" | "platform";

export type AccountFailure = "error" | "forbidden" | "not-found";

type AccountState = {
  readonly key: string;
  readonly account: AccountData | null;
  readonly preferences: AccountPreferences | null;
  readonly photoUrl: string | null;
  readonly failure: AccountFailure | null;
  readonly loadedAt: string | null;
};

const EMPTY: Omit<AccountState, "key"> = { account: null, preferences: null, photoUrl: null, failure: null, loadedAt: null };

function failureFor(error: unknown): AccountFailure {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return "forbidden";
  if (error instanceof ApiError && error.status === 404) return "not-found";
  return "error";
}

export function useAccount(scope: AccountScope = "tenant") {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const userId = session?.user?.id ?? "";
  // A plataforma entra direto no console. A conta pertence à organização da sessão.
  const tenantId = scope === "platform" ? session?.tenant?.id : activeContext?.tenantId;
  const token = session?.accessToken;
  const key = `${userId}:${tenantId ?? ""}`;
  const context = useMemo<AccountContext>(() => ({ token, tenantId }), [token, tenantId]);
  const [state, setState] = useState<AccountState>({ key, ...EMPTY });
  const sequence = useRef(0);
  const photoRef = useRef<string | null>(null);

  const releasePhoto = useCallback(() => {
    if (photoRef.current) URL.revokeObjectURL(photoRef.current);
    photoRef.current = null;
  }, []);

  const reload = useCallback(async () => {
    if (!userId || !tenantId) return;
    const call = ++sequence.current;
    try {
      const [account, preferences] = await Promise.all([getAccount(context), getAccountPreferences(context)]);
      // Falha só da foto não derruba a tela: voltam as iniciais.
      const photo = account.hasPhoto ? await getAccountPhoto(context).catch(() => null) : null;
      if (call !== sequence.current) return;
      releasePhoto();
      photoRef.current = photo ? URL.createObjectURL(photo) : null;
      setState({ key, account, preferences, photoUrl: photoRef.current, failure: null, loadedAt: new Date().toISOString() });
    } catch (error) {
      if (call !== sequence.current) return;
      setState((current) => ({ ...(current.key === key ? current : { key, ...EMPTY }), failure: failureFor(error) }));
    }
  }, [context, key, releasePhoto, tenantId, userId]);

  useEffect(() => {
    void reload();
    const onChanged = () => void reload();
    window.addEventListener(ACCOUNT_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ACCOUNT_CHANGED_EVENT, onChanged);
  }, [reload]);

  useEffect(
    () => () => {
      sequence.current += 1;
      releasePhoto();
    },
    [key, releasePhoto],
  );

  const current = state.key === key ? state : { key, ...EMPTY };
  return { ...current, context, userId, reload };
}
