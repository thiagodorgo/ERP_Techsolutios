import type { ColumnOption } from "../../../components/dense-list";
import type { Appearance } from "../../appearance";
import type { ExitQueue } from "./processes.types";

// B-FECHA-PATIO-COLUNAS-SAIDA (fluxo patio-entrada-saida-010) — o "Informações Adicionais" do sistema antigo nas duas
// filas de saída: o botão "Colunas" da biblioteca, com as mesmas visões da lista de Processos ("Visão principal" e
// "Visão alternativa"). Lógica pura, sem React. A escolha é PESSOAL (organização + usuário, `columnVisibility.ts`) e
// cada fila tem a sua chave de tela, para a escolha de uma não mudar a outra. Nenhum dado novo: chassi e documento de
// remoção já vêm na resposta da lista.

/** Chave de tela de cada fila na preferência de colunas do usuário. */
export const EXIT_COLUMNS_SCREEN_KEY: Readonly<Record<ExitQueue, string>> = {
  other_destinations: "patios-saidas-outros",
  judicial: "patios-saidas-judicial",
};

// Placa e Veículo identificam a linha: travadas, nunca somem e não aparecem no seletor.
const PLATE_OPTION: ColumnOption = { key: "plate", label: "Placa", locked: true };
const VEHICLE_OPTION: ColumnOption = { key: "vehicle", label: "Veículo", locked: true };
// Mesmos rótulos da lista de Processos (`PROCESS_COLUMN_OPTIONS`).
const CHASSIS_OPTION: ColumnOption = { key: "chassis", label: "N. Chassi" };
const REMOVAL_DOCUMENT_OPTION: ColumnOption = { key: "removalDocument", label: "Documento de remoção" };

// A ordem das opções é a ordem da grade (resolveVisibleColumns preserva a ordem da tela): as duas colunas da visão
// alternativa entram logo depois de "Veículo"; as demais seguem a ordem que a fila já tinha.
const EXIT_COLUMN_OPTIONS: Readonly<Record<ExitQueue, readonly ColumnOption[]>> = {
  other_destinations: [
    PLATE_OPTION,
    VEHICLE_OPTION,
    CHASSIS_OPTION,
    REMOVAL_DOCUMENT_OPTION,
    { key: "destination", label: "Destino" },
    { key: "reason", label: "Motivo" },
    { key: "exitAt", label: "Saída" },
    { key: "days", label: "Dias" },
    { key: "yard", label: "Saiu de" },
  ],
  judicial: [
    PLATE_OPTION,
    VEHICLE_OPTION,
    CHASSIS_OPTION,
    REMOVAL_DOCUMENT_OPTION,
    { key: "courtCase", label: "Nº do processo" },
    { key: "exitAt", label: "Saída" },
    { key: "days", label: "Dias" },
    { key: "term", label: "Termo" },
  ],
};

export function exitColumnOptions(queue: ExitQueue): readonly ColumnOption[] {
  return EXIT_COLUMN_OPTIONS[queue];
}

/** Visão principal: as colunas que a fila já mostrava, na mesma ordem (as travadas entram sempre). */
export const EXIT_DEFAULT_COLUMNS: Readonly<Record<ExitQueue, readonly string[]>> = {
  other_destinations: ["destination", "reason", "exitAt", "days", "yard"],
  judicial: ["courtCase", "exitAt", "days", "term"],
};

// Visão alternativa: a principal mais o chassi e o documento de remoção (legado: pagInicial_Patio.php:1244, RN-PP-006).
const ALTERNATE_EXTRA: readonly string[] = ["chassis", "removalDocument"];

export const EXIT_ALTERNATE_COLUMNS: Readonly<Record<ExitQueue, readonly string[]>> = {
  other_destinations: [...EXIT_DEFAULT_COLUMNS.other_destinations, ...ALTERNATE_EXTRA],
  judicial: [...EXIT_DEFAULT_COLUMNS.judicial, ...ALTERNATE_EXTRA],
};

// Larguras com o chassi ou o documento na grade. A tabela tem layout fixo e nunca fica menor que a soma das colunas; com
// as larguras da visão principal, as duas extras passavam do cartão em 1440 px, a coluna sem largura ("Motivo") sumia e a
// grade invadia a lateral. Estas cabem no cartão mais estreito (aparência C em 1440 px: 792 px, menos a barra de rolagem);
// quando sobra espaço, todas crescem na proporção. O que não cabe corta com reticências e aparece inteiro ao passar o mouse.
const COMPACT_WIDTHS: Readonly<Record<ExitQueue, Readonly<Record<string, number>>>> = {
  other_destinations: { plate: 76, vehicle: 84, chassis: 138, removalDocument: 108, destination: 110, reason: 72, exitAt: 92, days: 52, yard: 92 },
  judicial: { plate: 76, vehicle: 60, chassis: 138, removalDocument: 100, courtCase: 134, exitAt: 90, days: 50, term: 84 },
};

/** Só muda a largura quando uma das duas colunas extras está na grade: a visão principal fica como era. */
export function fitExitColumns<C extends { readonly key: string; readonly width?: string | number }>(queue: ExitQueue, columns: readonly C[]): readonly C[] {
  if (!columns.some((column) => ALTERNATE_EXTRA.includes(column.key))) return columns;
  return columns.map((column) => ({ ...column, width: COMPACT_WIDTHS[queue][column.key] ?? column.width }));
}

/** A aparência C não desenha a coluna "Saiu de": o seletor dela não oferece uma caixa sem efeito. */
export function exitSelectorOptions(queue: ExitQueue, appearance: Appearance): readonly ColumnOption[] {
  const options = EXIT_COLUMN_OPTIONS[queue];
  return appearance === "C" ? options.filter((option) => option.key !== "yard") : options;
}
