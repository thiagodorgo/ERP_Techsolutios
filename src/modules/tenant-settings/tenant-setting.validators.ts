import { TenantSettingError } from "./tenant-setting.types.js";
import { isVehicleWorkHours } from "../field-location/vehicle-position-name.js";

// Chave: minúsculas + snake_case/pontos, 2–80 chars (primeiro char [a-z], demais [a-z0-9_.]).
const keyPattern = /^[a-z][a-z0-9_.]{1,79}$/;

export function parseKey(value: unknown): string {
  const key = typeof value === "string" ? value : "";
  if (!keyPattern.test(key)) {
    throw new TenantSettingError(
      400,
      "TENANT_SETTING_INVALID",
      "invalid_key",
      "key must be lowercase snake_case/dot-separated (2-80 chars).",
    );
  }
  return key;
}

// B-GRV-PATIO-INTEGRACOES — a configuração livre da organização NÃO guarda credencial nem integração de pagamento:
// gestor e auditor leem tudo o que está aqui (RBAC_MATRIX), e a API de pagamento própria do pátio é pós-MVP (no MVP
// o pátio só recebe por baixa manual auditada). A chave, já validada por `parseKey`, é dividida em segmentos por `.`
// e `_`; recusa se tiver um segmento de credencial, um par adjacente de credencial, ou se o PRIMEIRO segmento for
// um namespace de integração. É defesa em profundidade por nome: não detecta segredo sob chave inocente.
const CREDENTIAL_SEGMENTS: ReadonlySet<string> = new Set([
  "secret",
  "secrets",
  "token",
  "tokens",
  "password",
  "passwd",
  "senha",
  "credential",
  "credentials",
  "apikey",
  "privatekey",
  "webhook",
  "certificate",
  "certificado",
]);
const CREDENTIAL_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["api", "key"],
  ["private", "key"],
  ["access", "key"],
  ["client", "secret"],
];
const INTEGRATION_NAMESPACES: ReadonlySet<string> = new Set(["payment", "payments", "gateway", "integration", "integrations", "provider"]);

export function assertNotIntegrationCredentialKey(key: string): void {
  const segments = key.split(/[._]/).filter((segment) => segment.length > 0);
  const refused =
    INTEGRATION_NAMESPACES.has(segments[0] ?? "") ||
    segments.some((segment) => CREDENTIAL_SEGMENTS.has(segment)) ||
    segments.some((segment, index) =>
      CREDENTIAL_PAIRS.some(([first, second]) => segment === first && segments[index + 1] === second),
    );
  if (refused) {
    // A mensagem não ecoa a chave nem o valor.
    throw new TenantSettingError(
      422,
      "TENANT_SETTING_INVALID",
      "integration_credential_not_supported",
      "Integration credentials are not configurable in organization settings.",
    );
  }
}

// B-SAN3-12a (§4.4, R2-08) — chaves com VALIDADOR PRÓPRIO: o valor livre não vale para elas. A política que delega
// o desfazer da conciliação ao Financeiro só aceita "true" ou "false" (fora disso → 400 invalid_value); só o
// Administrador a liga (`tenant_settings:update`). Chave nova com regra própria entra AQUI, com o seu teste.
const KEY_VALUE_RULES: Readonly<Record<string, readonly string[]>> = {
  "finance.unreconcile_delegated_to_finance": ["true", "false"],
};

// value é obrigatório no upsert; texto livre (pode conter JSON serializado), ≤5000. NÃO faz trim do
// conteúdo (preserva JSON/formatação), mas rejeita value vazio/só-espaços — um parâmetro precisa ter
// conteúdo (veto junta Ω2-e: value em branco é dado incompleto). Para "remover" um parâmetro use um
// value significativo; não há DELETE nesta fatia.
export function parseValue(key: string, value: unknown): string {
  if (value === undefined || value === null) {
    throw new TenantSettingError(400, "TENANT_SETTING_INVALID", "required_value", "value is required.");
  }
  if (typeof value !== "string") {
    throw new TenantSettingError(400, "TENANT_SETTING_INVALID", "invalid_value", "value must be a string.");
  }
  if (value.trim().length === 0) {
    throw new TenantSettingError(400, "TENANT_SETTING_INVALID", "required_value", "value must not be empty.");
  }
  if (value.length > 5000) {
    throw new TenantSettingError(400, "TENANT_SETTING_INVALID", "value_too_long", "value must be at most 5000 characters.");
  }
  if (key === "field_operations.work_hours") {
    let hours: unknown;
    try { hours = JSON.parse(value); } catch { hours = undefined; }
    if (hours !== null && !isVehicleWorkHours(hours)) {
      throw new TenantSettingError(400, "TENANT_SETTING_INVALID", "invalid_value", "Informe os dias e os horários válidos do expediente.");
    }
  }
  const allowed = KEY_VALUE_RULES[key];
  if (allowed !== undefined && !allowed.includes(value)) {
    throw new TenantSettingError(400, "TENANT_SETTING_INVALID", "invalid_value", `value for ${key} must be one of ${allowed.join(", ")}.`);
  }
  return value;
}

function parseOptionalBounded(value: unknown, field: string, maxLength: number): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return undefined;
  if (normalized.length > maxLength) {
    throw new TenantSettingError(
      400,
      "TENANT_SETTING_INVALID",
      `invalid_${field}`,
      `${field} must be at most ${maxLength} characters.`,
    );
  }
  return normalized;
}

export function parseOptionalCategory(value: unknown): string | undefined {
  return parseOptionalBounded(value, "category", 40);
}

export function parseOptionalDescription(value: unknown): string | undefined {
  return parseOptionalBounded(value, "description", 300);
}

// Filtro de lista ?category= — não valida tamanho (só recorta), pois filtro inválido não é erro.
export function parseOptionalCategoryFilter(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized ? normalized.slice(0, 40) : undefined;
}
