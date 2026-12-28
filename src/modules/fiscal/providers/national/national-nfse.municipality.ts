import { NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY } from "./national-nfse.contract.js";

type NationalNfseMunicipalityService = {
  readonly municipalityCode: string;
  readonly nationalTaxCode: string;
};

export type NationalNfseMunicipalityCheck = NationalNfseMunicipalityService & {
  readonly requiredParameterNames: readonly string[];
};

type ParameterValue = string | number | boolean | null;

/** Resposta interna normalizada da consulta de convênio e de parâmetros por serviço. */
export type NationalNfseMunicipalityParameters = {
  readonly municipalityCode: string;
  readonly adhesion: "confirmed" | "not_adhered" | "unknown";
  readonly service: {
    readonly nationalTaxCode: string;
    readonly parameters: Readonly<Record<string, ParameterValue>> | null;
  } | null;
};

export interface NationalNfseMunicipalityParametersPort {
  lookup(service: NationalNfseMunicipalityService): Promise<NationalNfseMunicipalityParameters | null>;
}

const UNAVAILABLE = Object.freeze({
  kind: "unavailable",
  status: 422,
  code: NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY,
});

export type NationalNfseMunicipalityEligibility =
  | { readonly kind: "eligible" }
  | typeof UNAVAILABLE;

function hasParameter(parameters: Readonly<Record<string, ParameterValue>>, name: string): boolean {
  if (!Object.hasOwn(parameters, name)) return false;

  const value = parameters[name];
  return typeof value === "string" && value.trim() !== "" ||
    typeof value === "number" && Number.isFinite(value) ||
    typeof value === "boolean";
}

/** O fluxo de emissão chama a guarda antes de reservar, com identidade e requisitos resolvidos no servidor. */
export async function checkNationalNfseMunicipality(
  port: NationalNfseMunicipalityParametersPort,
  { municipalityCode, nationalTaxCode, requiredParameterNames }: NationalNfseMunicipalityCheck,
): Promise<NationalNfseMunicipalityEligibility> {
  if (requiredParameterNames.length === 0) return UNAVAILABLE;

  try {
    const result = await port.lookup({ municipalityCode, nationalTaxCode });
    if (result?.municipalityCode !== municipalityCode || result.adhesion !== "confirmed") return UNAVAILABLE;

    const service = result.service;
    if (service?.nationalTaxCode !== nationalTaxCode) return UNAVAILABLE;

    const parameters = service.parameters;
    if (!parameters || !requiredParameterNames.every((name) => hasParameter(parameters, name))) return UNAVAILABLE;

    return { kind: "eligible" };
  } catch {
    return UNAVAILABLE;
  }
}
