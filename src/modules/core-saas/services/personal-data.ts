import { isValidCpf } from "../../parties/party.validators.js";

export function normalizePersonalCpf(value: string): string {
  if (/[^0-9.\- ]/.test(value) || value.length === 0) throw new Error("cpf_invalido");
  const cpf = value.replace(/\D/g, "");
  if (!isValidCpf(cpf)) throw new Error("cpf_invalido");
  return cpf;
}

export function personalDataDeadline(start: Date | null, now: Date): { prazoEm: string | null; bloqueado: boolean } {
  if (start === null) return { prazoEm: null, bloqueado: false };
  const deadline = start.getTime() + 48 * 60 * 60 * 1000;
  return { prazoEm: new Date(deadline).toISOString(), bloqueado: now.getTime() >= deadline };
}
