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

// Os DTOs importados pelos testes web também carregam este módulo. Use só APIs nativas aqui.
function objectValue(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path}: esperado objeto`);
  }
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== "string") throw new Error(`${path}: esperado texto`);
  return value;
}

function nullableString(value: unknown, path: string): string | null {
  return value === null ? null : stringValue(value, path);
}

function trimmedString(value: unknown, path: string): string {
  const text = stringValue(value, path).trim();
  if (text === "") throw new Error(`${path}: esperado texto não vazio`);
  return text;
}

function stringList(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${path}: esperada lista`);
  return value.map((item, index) => trimmedString(item, `${path}[${index}]`));
}

function parseRecord<T>(value: unknown, path: string, parseValue: (item: unknown, itemPath: string) => T): Record<string, T> {
  const entries = Object.entries(objectValue(value, path))
    .map(([key, item]) => [key, parseValue(item, `${path}.${key}`)] as const);
  return Object.fromEntries(entries.filter(([key]) => key !== "__proto__"));
}

function parseEntry(value: unknown, path: string): CreationRequirementEntry {
  const row = objectValue(value, path);
  const { classe, conferidoEm, falta, naoCobrados, motivo, ...fields } = row;
  if (classe !== "CADASTRO" && classe !== "FILHO" && classe !== "INTERNO") {
    throw new Error(`${path}.classe: esperada CADASTRO, FILHO ou INTERNO`);
  }
  const source = conferidoEm === null ? null : objectValue(conferidoEm, `${path}.conferidoEm`);
  const pending = falta == null ? null : objectValue(falta, `${path}.falta`);
  return {
    ...fields,
    classe,
    exige: stringList(row.exige, `${path}.exige`),
    conferidoEm: source === null ? null : {
      arquivo: stringValue(source.arquivo, `${path}.conferidoEm.arquivo`),
      funcao: stringValue(source.funcao, `${path}.conferidoEm.funcao`),
    },
    tela: nullableString(row.tela, `${path}.tela`),
    teste: nullableString(row.teste, `${path}.teste`),
    rotas: stringList(row.rotas, `${path}.rotas`),
    falta: pending === null ? null : {
      bloco: stringValue(pending.bloco, `${path}.falta.bloco`),
      nota: stringValue(pending.nota, `${path}.falta.nota`),
    },
    ...(naoCobrados === undefined ? {} : { naoCobrados: stringList(naoCobrados, `${path}.naoCobrados`) }),
    ...(motivo === undefined ? {} : { motivo: nullableString(motivo, `${path}.motivo`) }),
  };
}

export function parseCreationRequirements(json: string): CreationRequirementsRegistry {
  try {
    const data = objectValue(JSON.parse(json), "registro");
    if (data.schemaVersion !== 1) throw new Error("schemaVersion: esperado 1");
    const rotulos = parseRecord(data.rotulos, "rotulos", trimmedString);
    const cadastros = parseRecord(data.cadastros, "cadastros", parseEntry);
    if (Object.keys(cadastros).length === 0) throw new Error("cadastros: esperado pelo menos um cadastro");
    const internos = parseRecord(data.internos, "internos", parseEntry);
    const semCriterio = stringList(data.semCriterio, "semCriterio");
    for (const [model, row] of Object.entries(cadastros)) {
      for (const field of row.exige) {
        if (!Object.hasOwn(rotulos, field)) throw new Error(model + ": campo sem rótulo " + field);
      }
    }
    return { schemaVersion: data.schemaVersion, rotulos, cadastros, internos, semCriterio };
  } catch (error) {
    throw new Error("config/requisitos-de-criacao.json inválido: " + String(error), { cause: error });
  }
}

let cache: CreationRequirementsRegistry | null = null;

export function readCreationRequirements(): CreationRequirementsRegistry {
  if (cache === null) {
    const caminho = fileURLToPath(new URL("../../../config/requisitos-de-criacao.json", import.meta.url));
    let json: string;
    try {
      json = readFileSync(caminho, "utf8");
    } catch (error) {
      throw new Error("Falha ao ler " + caminho + ": " + String(error), { cause: error });
    }
    cache = parseCreationRequirements(json);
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
  for (const field of missingCreationRequirements(model, payload)) {
    throw missingError(model, field);
  }
}

/** Enumera as faltas na ordem do registro, sem mudar a primeira recusa da criação. */
export function* missingCreationRequirements(model: string, payload: unknown): IterableIterator<string> {
  const registro = readCreationRequirements();
  const entrada = registro.cadastros[model] ?? registro.internos[model];
  if (!entrada) return;

  const corpo = (payload ?? {}) as Record<string, unknown>;
  for (const campo of entrada.exige) {
    if (campoFaltando(corpo[campo])) yield campo;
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