import { FiscalError, type FiscalActor } from "./fiscal.types.js";

const ufs = new Set("AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" "));
const sourceRefPattern = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.[A-Za-z0-9]+:[1-9][0-9]*$/;

export type CteProfileActor = Pick<FiscalActor, "tenantId" | "userId">;

type CteProfileInput = {
  readonly model: 57;
  readonly uf: string;
  readonly cfop: string;
  readonly nature: string;
  readonly series: string;
  readonly environment: "HOMOLOGATION" | "PRODUCTION";
  readonly sourceRef: string;
};

type NewCteProfileDraft = CteProfileInput & {
  readonly tenantId: string;
  readonly issuerSettingId: string;
  readonly version: number;
  readonly status: "DRAFT";
  readonly createdBy: string;
  readonly createdAt: Date;
};

export type CteProfileDraft = NewCteProfileDraft & { readonly id: string };

export interface CteProfileDraftWriter {
  resolveIssuerSettingId(tenantId: string, at: Date): Promise<string>;
  latestVersion(tenantId: string): Promise<number>;
  insert(draft: NewCteProfileDraft): Promise<CteProfileDraft>;
}

export function normalizeCteProfileInput(input: Readonly<Record<string, unknown>>): CteProfileInput {
  if (input.model !== 57) {
    throw invalidProfile("cte_profile_model_invalid", "O perfil CT-e exige modelo 57.");
  }

  const uf = text(input.uf).toUpperCase();
  const cfop = text(input.cfop);
  const nature = text(input.nature);
  const series = text(input.series);
  const environment = text(input.environment).toUpperCase();
  const sourceRef = text(input.sourceRef);

  if (!sourceRefPattern.test(sourceRef) || sourceRef.split("/").includes("..")) {
    throw invalidProfile("cte_profile_source_ref_required", "Informe a origem do parâmetro no formato arquivo:linha.");
  }
  if (!ufs.has(uf) || !/^[0-9]{4}$/.test(cfop) || !nature || !/^[0-9]{1,3}$/.test(series)) {
    throw invalidProfile("cte_profile_parameters_invalid", "Confira UF, CFOP, natureza e série do perfil CT-e.");
  }
  if (environment !== "HOMOLOGATION" && environment !== "PRODUCTION") {
    throw invalidProfile("cte_profile_environment_invalid", "Informe HOMOLOGATION ou PRODUCTION como ambiente.");
  }

  return { model: 57, uf, cfop, nature, series, environment, sourceRef };
}

// O chamador fornece o ator do servidor e mantém o bloqueio da versão até concluir o INSERT.
export async function createCteProfileDraftInTx(
  writer: CteProfileDraftWriter,
  actor: CteProfileActor,
  input: Readonly<Record<string, unknown>>,
  now: Date,
): Promise<CteProfileDraft> {
  const parameters = normalizeCteProfileInput(input);
  const issuerSettingId = await writer.resolveIssuerSettingId(actor.tenantId, now);
  const version = (await writer.latestVersion(actor.tenantId)) + 1;
  return writer.insert({
    ...parameters,
    tenantId: actor.tenantId,
    issuerSettingId,
    version,
    status: "DRAFT",
    createdBy: actor.userId,
    createdAt: now,
  });
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function invalidProfile(reason: string, message: string): FiscalError {
  return new FiscalError(400, "INVALID_CTE_PROFILE", reason, message);
}
