// B-CONFIGURACOES-USUARIO (F6) — a moldura de quem entrou, com o tamanho do texto e a altura das linhas da conta. A tela de
// entrada fica fora dela. O zoom multiplica os `vh`: por isso a altura é dividida, para a moldura caber na janela.
import type { ReactNode } from "react";

import type { ListDensity, TextSize } from "./account.service";

export function TextSizeFrame({ textSize, listDensity = "comfortable", children }: { readonly textSize: TextSize; readonly listDensity?: ListDensity; readonly children: ReactNode }) {
  return (
    <div
      className="ps-palco"
      data-linhas={listDensity === "compact" ? "compact" : undefined}
      style={textSize === "large" ? { zoom: 1.15, height: "calc(100vh / 1.15)", minHeight: 0 } : undefined}
    >
      {children}
    </div>
  );
}
