// B-CADASTROS F11 (tela) — a pendência de dados pessoais de cada pessoa na lista de Usuários. Funções puras; quem decide
// o alcance e se o gestor pode completar (`editavelSemLogin`) é o servidor.
import { PERSONAL_FIELDS, PERSONAL_FIELD_LABELS, formatDeadline, type PersonalField } from "../personal-data/personal-data";

export type UserPersonalPending = {
  readonly userId: string;
  readonly falta: readonly PersonalField[];
  readonly prazoEm: string | null;
  readonly bloqueado: boolean;
  readonly editavelSemLogin: boolean;
};

export function adaptUserPersonalPending(data: unknown): ReadonlyMap<string, UserPersonalPending> {
  if (!Array.isArray(data)) throw new Error("invalid_personal_data_status");
  return new Map(
    data.map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      if (typeof row.userId !== "string" || !Array.isArray(row.falta)) throw new Error("invalid_personal_data_status");
      const falta = PERSONAL_FIELDS.filter((field) => (row.falta as unknown[]).includes(field));
      const prazoEm = typeof row.prazoEm === "string" && !Number.isNaN(Date.parse(row.prazoEm)) ? row.prazoEm : null;
      return [row.userId, { userId: row.userId, falta, prazoEm, bloqueado: row.bloqueado === true, editavelSemLogin: row.editavelSemLogin === true }] as const;
    }),
  );
}

/** Quanto falta da janela de 48 horas, arredondado para cima (nunca "0" com tempo restante). `null` = sem relógio. */
export function remainingLabel(pending: UserPersonalPending, now: Date): string | null {
  if (pending.bloqueado) return "Prazo vencido";
  if (!pending.prazoEm) return null;
  const minutes = Math.ceil((Date.parse(pending.prazoEm) - now.getTime()) / 60_000);
  if (minutes <= 0) return "Prazo vencido";
  if (minutes < 60) return `Restam ${minutes} min`;
  return `Restam ${Math.ceil(minutes / 60)} h`;
}

export function missingLabel(pending: UserPersonalPending): string {
  return pending.falta.map((field) => PERSONAL_FIELD_LABELS[field]).join(", ");
}

export function deadlineSentence(pending: UserPersonalPending, now: Date): string {
  const remaining = remainingLabel(pending, now);
  if (!remaining) return "O prazo de 48 horas começa no primeiro acesso.";
  if (remaining === "Prazo vencido") return "Prazo vencido: o acesso fica bloqueado até completar.";
  return `${remaining} (até ${formatDeadline(pending.prazoEm!)}).`;
}
