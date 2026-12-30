// B-CONFIGURACOES-USUARIO (F5) — o aviso de quem tinha escolhido outro desenho numa tela que agora tem um só. Aparece UMA
// vez: "Entendi" grava a letra do desenho que ficou no lugar da escolha antiga. Nada do que a pessoa cadastrou muda.
import { useCallback, useSyncExternalStore } from "react";

import { Alert, Button } from "../../components/ui";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { appearanceScopeOf, READY_SCREENS } from "./appearance.registry";
import { appearanceStorageKey, platformAppearanceStorageKey, readAppearancePrefs, subscribeAppearance, writeScreenAppearance } from "./appearance.storage";

function useStaleChoice(screenKey: string) {
  let userId: string | undefined;
  let tenantId: string | undefined;
  try {
    // Sem os provedores (renderização isolada, impressão): sem pessoa, sem aviso.
    userId = useAuth().session?.user?.id;
    tenantId = useTenantContext().activeContext?.tenantId;
  } catch {
    userId = undefined;
  }
  const key = appearanceScopeOf(screenKey) === "platform" ? platformAppearanceStorageKey(userId) : appearanceStorageKey(tenantId, userId);
  const ready = READY_SCREENS[screenKey];
  const getSnapshot = useCallback(() => {
    const stored = readAppearancePrefs(key)[screenKey];
    return Boolean(ready && stored && stored !== ready);
  }, [key, screenKey, ready]);
  const stale = useSyncExternalStore(subscribeAppearance, getSnapshot, getSnapshot);
  return { stale, dismiss: () => void (ready && writeScreenAppearance(key, screenKey, ready)) };
}

export function SingleDesignNotice({ screenKey, inlineAction = false }: { readonly screenKey: string; readonly inlineAction?: boolean }) {
  const { stale, dismiss } = useStaleChoice(screenKey);
  if (!stale) return null;
  const button = <Button type="button" size="sm" variant="secondary" onClick={dismiss}>Entendi</Button>;
  return (
    <div data-aviso-desenho-unico={screenKey}>
      <Alert title="Esta tela agora tem um só desenho" tone="info" action={inlineAction ? button : undefined}>
        As funções dos outros desenhos foram trazidas para este. Nada do que você cadastrou mudou.
      </Alert>
      {inlineAction ? null : <div>{button}</div>}
    </div>
  );
}
