import { FiscalError } from "../../fiscal.types.js";
import type { PrivateNfseTaxProfile } from "./private-nfse.contract.js";

/** Só códigos fiscais aprovados. Credenciais e texto livre não são configuração fiscal. */
export function parsePrivateNfseTaxProfile(value: unknown): PrivateNfseTaxProfile | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return invalid();
  const input = value as Record<string, unknown>;
  const patterns: Record<string, RegExp> = {
    municipalRegistration: /^[a-zA-Z0-9.-]{1,30}$/,
    regimeTributario: /^(simples_nacional|normal|lucro_real|lucro_presumido|mei)$/,
    codigoOpcaoSimplesNacional: /^[123]$/, regimeEspecialTributacao: /^\d{1,2}$/, tributacaoIss: /^[1234]$/,
    municipioIbge: /^\d{7}$/, cTribNac: /^\d{6}$/, codigoNbs: /^\d{9}$/,
    issAliquota: /^\d{1,2}(\.\d{1,4})?$/, issTipoTributacao: /^\d{1,2}$/, issExigibilidade: /^\d{1,2}$/,
  };
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(input)) {
    if (key === "ibsCbs") {
      if (!item || typeof item !== "object" || Array.isArray(item)) return invalid();
      const fields: Record<string, unknown> = {};
      const codes: Record<string, RegExp> = { cst: /^\d{3}$/, cClassTrib: /^\d{6}$/, indicadorDestinatario: /^\d{1,2}$/, finalidadeEmissao: /^\d{1,2}$/ };
      for (const [name, code] of Object.entries(item)) {
        if (name === "enviar" && typeof code === "boolean") fields[name] = code;
        else if (Object.hasOwn(codes, name) && typeof code === "string" && codes[name].test(code)) fields[name] = code;
        else return invalid();
      }
      output[key] = Object.freeze(fields);
    } else if (Object.hasOwn(patterns, key) && typeof item === "string" && patterns[key].test(item)) output[key] = item;
    else return invalid();
  }
  return Object.freeze(output) as PrivateNfseTaxProfile;
}
function invalid(): never {
  throw new FiscalError(422, "FISCAL_SETTING_PENDING", "private_fiscal_profile_invalid", "Informe somente os códigos fiscais aprovados pelo contador neste perfil.");
}
