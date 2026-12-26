// As recusas do servidor em frases para a pessoa. À parte das funções puras para a entrada (auth) não depender do cliente HTTP.
import { ApiError } from "../../services/api/client";
import {
  CPF_INVALID_MESSAGE,
  CPF_USED_MESSAGE,
  EMAIL_CHANGED_MESSAGE,
  INVALID_DATA_MESSAGE,
  ALREADY_COMPLETE_MESSAGE,
  NETWORK_MESSAGE,
  SERVER_MESSAGE,
  type PersonalErrors,
} from "./personal-data";

export type PersonalFailure = { readonly fields?: PersonalErrors; readonly form?: string };

/** O servidor diz que esta pessoa não tem dados a completar (por exemplo, já completou em outro aparelho). */
export function isNothingPending(error: unknown): boolean {
  return error instanceof ApiError && error.reason === "personal_data_not_pending";
}

export function describeFailure(error: unknown): PersonalFailure {
  if (!(error instanceof ApiError)) return { form: NETWORK_MESSAGE };
  const reason = error.reason ?? error.code;
  if (reason === "cpf_invalido") return { fields: { cpf: CPF_INVALID_MESSAGE } };
  if (reason === "cpf_already_used") return { fields: { cpf: CPF_USED_MESSAGE } };
  if (reason === "invalid_personal_data") return { form: INVALID_DATA_MESSAGE };
  if (reason === "email_confirmation_mismatch") return { fields: { email: EMAIL_CHANGED_MESSAGE } };
  if (isNothingPending(error)) return { form: ALREADY_COMPLETE_MESSAGE };
  return { form: SERVER_MESSAGE };
}
