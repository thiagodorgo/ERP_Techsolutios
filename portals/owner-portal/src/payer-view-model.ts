// M08-09b — regras puras do formulário do pagador. O servidor é quem decide; aqui só se evita o envio incompleto.
import type { OwnerPayerInput, OwnerPayerOutcome } from "./api.js";

export const BRAZILIAN_STATES = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");

export type PayerField = {
  readonly name: keyof OwnerPayerInput;
  readonly label: string;
  readonly maxLength: number;
  readonly inputMode?: "numeric" | "tel";
  readonly autocomplete: string;
  readonly optional?: boolean;
};

export const PAYER_FIELDS: readonly PayerField[] = [
  { name: "payerName", label: "Nome completo ou razão social", maxLength: 120, autocomplete: "name" },
  { name: "payerDocument", label: "CPF ou CNPJ", maxLength: 18, inputMode: "numeric", autocomplete: "off" },
  { name: "phone", label: "Telefone com DDD", maxLength: 24, inputMode: "tel", autocomplete: "tel" },
  { name: "postalCode", label: "CEP", maxLength: 9, inputMode: "numeric", autocomplete: "postal-code" },
  { name: "street", label: "Rua ou avenida", maxLength: 160, autocomplete: "address-line1" },
  { name: "number", label: "Número", maxLength: 32, autocomplete: "off" },
  { name: "complement", label: "Complemento (opcional)", maxLength: 120, autocomplete: "address-line2", optional: true },
  { name: "neighborhood", label: "Bairro", maxLength: 120, autocomplete: "address-level3" },
  { name: "city", label: "Cidade", maxLength: 120, autocomplete: "address-level2" },
  { name: "state", label: "Estado", maxLength: 2, autocomplete: "address-level1" },
];

const digits = (value: string) => value.replace(/\D/g, "");

/** Primeiro campo a corrigir, com a frase para a pessoa; nulo quando pode enviar. */
export function payerProblem(payer: OwnerPayerInput): { readonly field: keyof OwnerPayerInput; readonly message: string } | null {
  const missing = PAYER_FIELDS.find((field) => !field.optional && !(payer[field.name] ?? "").trim());
  if (missing) return { field: missing.name, message: `Preencha o campo "${missing.label}".` };
  if (payer.payerName.trim().length < 3) return { field: "payerName", message: "Informe o nome completo." };
  if (![11, 14].includes(digits(payer.payerDocument).length)) return { field: "payerDocument", message: "Confira o CPF ou CNPJ." };
  if (!/^\d{10,13}$/.test(digits(payer.phone))) return { field: "phone", message: "Informe o telefone com DDD." };
  if (!/^\d{5}-?\d{3}$/.test(payer.postalCode.trim())) return { field: "postalCode", message: "O CEP tem 8 números." };
  if (!BRAZILIAN_STATES.includes(payer.state.trim().toUpperCase())) return { field: "state", message: "Escolha o estado." };
  return null;
}

export function payerFailureMessage(kind: Exclude<OwnerPayerOutcome["kind"], "ok" | "session_invalid"> | "conflict", online: boolean): string {
  // O 409 do servidor é genérico: a frase não afirma a causa.
  if (kind === "conflict") return "Não foi possível registrar estes dados para este processo. Procure o atendimento do pátio.";
  if (kind === "rate_limited") return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
  if (kind === "invalid") return "Algum dado não foi aceito. Confira o CPF ou CNPJ, o telefone e o CEP.";
  return online ? "Não foi possível enviar. Tente novamente em instantes." : "Sem conexão. Ligue a internet e envie de novo.";
}
