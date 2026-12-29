// Ajudante de TESTE (B-CONFIGURACOES-USUARIO, F5): o menu "Aparência das telas" saiu do sistema. Os testes das telas que
// ainda têm três desenhos escolhem por aqui, gravando direto pela mesma porta que a tela lê (`useScreenAppearance`).
import * as React from "react";

import { appearanceScreensFor, useScreenAppearance, type AppearanceScope, type AppearanceScreen } from "../../src/modules/appearance";

export function AppearanceChoices({ onChosen, scope = "tenant" }: { readonly onChosen: () => void; readonly scope?: AppearanceScope }) {
  return (
    <>
      {appearanceScreensFor(scope).map((screen) => (
        <Group key={screen.key} screen={screen} onChosen={onChosen} />
      ))}
    </>
  );
}

function Group({ screen, onChosen }: { readonly screen: AppearanceScreen; readonly onChosen: () => void }) {
  const { appearance, setAppearance } = useScreenAppearance(screen.key);
  return (
    <div role="group" aria-labelledby={`aparencia-${screen.key}`}>
      <div id={`aparencia-${screen.key}`}>{screen.label}</div>
      {screen.options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="menuitemradio"
          aria-checked={option.value === appearance}
          onClick={() => {
            setAppearance(option.value);
            onChosen();
          }}
        >
          {`${option.value} · ${option.label}`}
        </button>
      ))}
    </div>
  );
}
