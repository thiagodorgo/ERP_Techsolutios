import type { ReactNode } from "react";

// B-PADRAO-ONDAS-WEB 0A — campo "propriedade de detalhe" do padrão de blocos clicáveis
// (D-PADRAO-BLOCOS-CLICAVEIS): rótulo + valor do detalhe aberto (classes .pat-ab-detail-field).
// Nasceu das cópias locais `function Prop` de Financeiras e Filiais, com a mesma marcação.

export type DetailPropProps = {
  readonly label: string;
  readonly children: ReactNode;
};

export function DetailProp({ label, children }: DetailPropProps) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}