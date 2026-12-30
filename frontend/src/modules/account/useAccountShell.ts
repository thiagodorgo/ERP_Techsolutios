// B-CONFIGURACOES-USUARIO (F4) — o que os dois shells aplicam ao entrar: a cor da conta, o menu aberto ou recolhido, o
// apelido e a foto do cartão. A cor do APARELHO nunca sobe para a conta: o computador pode ser compartilhado.
import { useEffect, useRef } from "react";

import { chooseThemeColor, readPersonalThemeColor, syncPersonalThemeColor } from "../appearance/theme.storage";
import { patchAccountPreferences, type SidebarStart } from "./account.service";
import { setDefaultYard } from "./default-yard";
import { setPreferredPageSize } from "./page-size";
import { useAccount, type AccountScope } from "./useAccount";

export function useAccountShell(setCollapsed: (collapsed: boolean) => void, scope: AccountScope = "tenant") {
  const { account, preferences, photoUrl, context, userId, key } = useAccount(scope);
  const appliedStart = useRef<{ key: string; value: SidebarStart | undefined } | null>(null);

  const legacyChecked = useRef<string | null>(null);

  // Ao entrar, a cor pessoal deste navegador vale antes da resposta da conta (antes era o menu de aparência que fazia).
  useEffect(() => {
    syncPersonalThemeColor(userId);
  }, [userId]);

  useEffect(() => {
    if (!preferences) return;
    // A cor antiga deste navegador só é oferecida à conta na ENTRADA; depois, quem grava é a tela ou o menu.
    const entering = legacyChecked.current !== key;
    legacyChecked.current = key;
    if (preferences.colorScheme) {
      chooseThemeColor(userId, preferences.colorScheme);
      return;
    }
    const legacyColor = entering ? readPersonalThemeColor(userId) : null;
    // Recusa (esquema que o servidor ainda não guarda) ou rede fora: a escolha continua neste navegador.
    if (legacyColor) void patchAccountPreferences(context, { colorScheme: legacyColor }).catch(() => undefined);
  }, [preferences, userId, context, key]);

  // Só quando o valor GUARDADO muda: recolher ou abrir o menu à mão continua valendo depois disso.
  useEffect(() => {
    if (!preferences) return;
    const value = preferences.sidebarStart;
    if (appliedStart.current?.key === key && appliedStart.current.value === value) return;
    appliedStart.current = { key, value };
    if (value) setCollapsed(value === "collapsed");
  }, [preferences, key, setCollapsed]);

  useEffect(() => {
    setPreferredPageSize(preferences?.pageSize);
    setDefaultYard(key, preferences?.defaultYard);
  }, [preferences, key]);

  return { nickname: account?.nickname ?? null, photoUrl, textSize: preferences?.textSize ?? "default", listDensity: preferences?.listDensity ?? "comfortable" };
}
