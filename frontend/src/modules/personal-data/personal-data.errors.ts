// As recusas do servidor em frases para a pessoa. À parte das funções puras para a entrada (auth) não depender do cliente HTTP.
import { ApiError } from "../../services/api/client";
import {
  CPF_INVALID_MESSAGE,
  CPF_USED_MESSAGE,
  EMAIL_MAYBE_USED_MESSAGE,
  INVALID_DATA_MESSAGE,
  NETWORK_MESSAGE,
  SERVER_MESSAGE,
  type PersonalErrors,
} from "./personal-data";

export type PersonalFailure = { readonly fields?: PersonalErrors; readonly form?: string };

export function describeFailure(error: unknown, options: { readonly emailChanged: boolean }): PersonalFailure {
  if (!(error instanceof ApiError)) return { form: NETWORK_MESSAGE };
  const reason = error.reason ?? error.code;
  if (reason === "cpf_invalido") return { fields: { cpf: CPF_INVALID_MESSAGE } };
  if (reason === "cpf_already_used") return { fields: { cpf: CPF_USED_MESSAGE } };
  if (reason === "invalid_personal_data") return { form: INVALID_DATA_MESSAGE };
  if (error.status >= 500) return { form: options.emailChanged ? EMAIL_MAYBE_USED_MESSAGE : SERVER_MESSAGE };
  return { form: SERVER_MESSAGE };
}
