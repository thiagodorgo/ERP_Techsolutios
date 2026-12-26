// B-CADASTROS-COMPLETOS F11a (tela) — os dados pessoais que a própria pessoa completa. Funções puras: ler o que o
// servidor informa, escrever o prazo, conferir o que foi digitado e traduzir as recusas. O servidor é a autoridade.
import { isValidCpfDigits } from "./cpf";

export const PERSONAL_FIELDS = ["name", "email", "cpf", "phone"] as const;
export type PersonalField = (typeof PERSONAL_FIELDS)[number];
export type PersonalValues = Partial<Record<PersonalField, string>>;
export type PersonalErrors = Partial<Record<PersonalField, string>>;

export type PersonalDataPending = {
  readonly falta: readonly PersonalField[];
  readonly prazoEm: string | null;
  readonly bloqueado: boolean;
  /** A pessoa escolheu "Completar depois" nesta entrada. Só existe na sessão guardada no navegador. */
  readonly adiado?: boolean;
};

export const PERSONAL_FIELD_LABELS: Readonly<Record<PersonalField, string>> = {
  name: "Nome completo",
  email: "E-mail",
  cpf: "CPF",
  phone: "Celular",
};

/** Lê `personalData` do servidor. Sem nada faltando (e sem bloqueio) não há pendência. */
export function readPersonalData(value: unknown): PersonalDataPending | null {
  if (!value || typeof value !== "object") return null;
  const { falta, prazoEm, bloqueado } = value as { falta?: unknown; prazoEm?: unknown; bloqueado?: unknown };
  const fields = Array.isArray(falta) ? PERSONAL_FIELDS.filter((field) => falta.includes(field)) : [];
  if (fields.length === 0 && bloqueado !== true) return null;
  return {
    falta: fields.length > 0 ? fields : PERSONAL_FIELDS,
    prazoEm: typeof prazoEm === "string" && !Number.isNaN(Date.parse(prazoEm)) ? prazoEm : null,
    bloqueado: bloqueado === true,
  };
}

const DEADLINE_DATE = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });
const DEADLINE_TIME = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

/** "28/12/2026 às 06:25", sempre no horário de São Paulo. */
export function formatDeadline(iso: string): string {
  const date = new Date(iso);
  return `${DEADLINE_DATE.format(date)} às ${DEADLINE_TIME.format(date)}`;
}

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

export function formatCpfTyping(value: string): string {
  return onlyDigits(value)
    .slice(0, 11)
    .replace(/^(\d{3})(\d)/, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/\.(\d{3})(\d)/, ".$1-$2");
}

export function formatPhoneTyping(value: string): string {
  const digits = onlyDigits(value).slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  const split = digits.length === 11 ? 7 : 6;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, split)}-${digits.slice(split)}`;
}

export const CPF_INVALID_MESSAGE = "CPF inválido. Confira os números.";
export const CPF_USED_MESSAGE = "Este CPF já está cadastrado para outra pessoa da organização. Confira os números ou fale com o administrador.";
export const PHONE_INVALID_MESSAGE = "Informe o DDD e o número.";
export const EMAIL_INVALID_MESSAGE = "E-mail inválido. Use o formato nome@empresa.com.br.";
export const NOTHING_TO_SEND_MESSAGE = "Preencha pelo menos um dos campos.";
export const INVALID_DATA_MESSAGE = "Algum dado não foi aceito. Confira os campos e tente de novo.";
export const NETWORK_MESSAGE = "Não foi possível falar com o sistema. O que você digitou continua aqui: confira a conexão e tente de novo.";
export const SERVER_MESSAGE = "O sistema não conseguiu salvar agora. Tente de novo em instantes.";
export const EMAIL_MAYBE_USED_MESSAGE = "O sistema não conseguiu salvar. Se você trocou o e-mail, ele pode já estar em uso: confira e tente de novo.";

/** O que vai ao servidor: só os campos que faltam e foram preenchidos. Campo vazio fica para depois. */
export function buildPatch(fields: readonly PersonalField[], values: PersonalValues): { patch: PersonalValues; errors: PersonalErrors } {
  const patch: PersonalValues = {};
  const errors: PersonalErrors = {};
  for (const field of fields) {
    const value = (values[field] ?? "").trim();
    if (!value) continue;
    if (field === "cpf") {
      if (isValidCpfDigits(onlyDigits(value))) patch.cpf = onlyDigits(value);
      else errors.cpf = CPF_INVALID_MESSAGE;
    } else if (field === "phone") {
      const digits = onlyDigits(value);
      if (digits.length === 10 || digits.length === 11) patch.phone = digits;
      else errors.phone = PHONE_INVALID_MESSAGE;
    } else if (field === "email") {
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) patch.email = value;
      else errors.email = EMAIL_INVALID_MESSAGE;
    } else {
      patch.name = value;
    }
  }
  return { patch, errors };
}
