import { X } from "lucide-react";

// B-PADRAO-ONDAS-WEB 0A — chip do filtro ativo acima da lista; sai com um clique.
// (classes .pat-filtro-chip-bar / .pat-filtro-chip). Marcação fiel à cópia canônica
// `FilterChip` de dashboard.shared.tsx (a assinatura que o plano manda para a biblioteca).

export type FilterChipProps = {
  readonly label: string | null;
  readonly onClear: () => void;
  /** Nome acessível do botão que tira o filtro, quando a tela já tinha um próprio. */
  readonly clearLabel?: string;
};

export function FilterChip({ label, onClear, clearLabel = "Limpar filtro" }: FilterChipProps) {
  if (!label) return null;
  return (
    <div className="pat-filtro-chip-bar">
      <span className="pat-filtro-chip" data-filtro-ativo="">
        <span>{`Filtro: ${label}`}</span>
        <button type="button" aria-label={clearLabel} onClick={onClear}>
          <X size={11} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}