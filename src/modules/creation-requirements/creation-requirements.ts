// F1 (R0) — fonte ÚNICA de critérios de criação de cadastro.
//
// `assertCreationRequirements(model, payload)` lê `config/requisitos-de-criacao.json` e lança 422
// `creation_requirement_missing` (com o campo) quando o payload não traz um campo de `exige`. As rotas de
// criação devem ligar este helper nas fatias donas (a virada F10/F12 usará O MESMO helper), e a tela
// lê `GET /creation-requirements` — as três bocas leem o MESMO arquivo.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type CreationRequirementEntry = {
  readonly classe: "CADASTRO" | "FILHO" | "INTERNO";
  readonly exige: readonly string[];
  readonly conferidoEm: { readonly arquivo: string; readonly funcao: string } | null;
  readonly tela: string | null;
  readonly teste: string | null;
  readonly rotas: readonly string[];
  readonly falta: { readonly bloco: string; readonly nota: string } | null;
  readonly naoCobrados?: readonly string[];
  /** Só nos `internos` (#1180): por que a porta não é cadastro — vazio ou genérico reprova na guarda. */
  readonly motivo?: string | null;
};

export type CreationRequirementsRegistry = {
  readonly schemaVersion: number;
  readonly rotulos: Record<string, string>;
  readonly cadastros: Record<string, CreationRequirementEntry>;
  readonly internos: Record<string, CreationRequirementEntry>;
  readonly semCriterio: readonly string[];
};

export type CreationRequirementError = {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
  readonly field: string;
  readonly model: string;
};

let cache: CreationRequirementsRegistry | null = null;

export function readCreationRequirements(): CreationRequirementsRegistry {
  if (cache === null) {
    const caminho = fileURLToPath(new URL("../../../config/requisitos-de-criacao.json", import.meta.url));
    cache = JSON.parse(readFileSync(caminho, "utf8")) as CreationRequirementsRegistry;
  }
  return cache;
}

/** Lança a recusa 422 `creation_requirement_missing` (âncora da mutação M-01). */
export function creationRequirementMissing(model: string, field: string): CreationRequirementError {
  return {
    statusCode: 422,
    code: "creation_requirement_missing",
    reason: "creation_requirement_missing",
    message: `O cadastro exige o campo "${field}".`,
    field,
    model,
  };
}

function campoFaltando(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  if (Array.isArray(value) && value.length === 0) return true;
  return false;
}

/**
 * Confere o payload de criação contra o registro. Modelo sem linha no registro (ou sem `exige`) passa.
 * Por padrão, lança `CreationRequirementError`. O chamador pode fornecer a recusa do contrato da rota.
 */
export function assertCreationRequirements(
  model: string,
  payload: unknown,
  missingError: (model: string, field: string) => unknown = creationRequirementMissing,
): void {
  const registro = readCreationRequirements();
  const entrada = registro.cadastros[model] ?? registro.internos[model];
  if (!entrada || !Array.isArray(entrada.exige) || entrada.exige.length === 0) return;

  const corpo = (payload ?? {}) as Record<string, unknown>;
  for (const campo of entrada.exige) {
    if (campoFaltando(corpo[campo])) {
      throw missingError(model, campo);
    }
  }
}

/** Projeta somente o necessário à tela; caminhos internos e pendências de engenharia não saem pela rota. */
export function listCreationRequirements() {
  const registro = readCreationRequirements();
  return {
    schemaVersion: registro.schemaVersion,
    cadastros: Object.fromEntries(Object.entries(registro.cadastros).map(([modelo, entrada]) => [
      modelo,
      { campos: entrada.exige.map((chave) => ({ chave, obrigatorio: true, texto: registro.rotulos[chave] })) },
    ])),
  };
}