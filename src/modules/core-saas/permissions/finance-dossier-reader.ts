import { ROLE_PERMISSIONS, type Role } from "./catalog.js";

// D-DONO-0101-FINANCEIRO-CONSULTA-FICHA — o Financeiro consulta a ficha do veículo, só leitura. A chave da ficha
// (`impound:read`) também abre outras telas do pátio; para quem a tem SÓ pelo perfil financeiro, ela vale apenas na lista
// de processos, na ficha e na fila de Liberações. Rota nova guardada por essa chave nasce fechada para ele.
const DOSSIER_ROLES: ReadonlySet<string> = new Set(["finance", "legacy_finance"]);
const DOSSIER_KEY = "impound:read";

const PROCESS = "(?::processId|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})";
const DOSSIER_READS: readonly RegExp[] = [
  // A lista e o que a tela dela lê.
  /^\/api\/v1\/impound-processes\/?$/i,
  /^\/api\/v1\/impound-processes\/(?:branch-options|yard-transfers)\/?$/i,
  /^\/api\/v1\/parties\/process-filters\/preferences\/?$/i,
  // A ficha e as guias dela. Nome fixo no lugar do processo (funil do leilão, filas de saída) não casa.
  new RegExp(`^/api/v1/impound-processes/${PROCESS}(?:/.*)?$`, "i"),
  new RegExp(`^/api/v1/legacy-archive/processes/${PROCESS}/.+$`, "i"),
  // Repasse antigo dentro da ficha: a rota só pede a chave da ficha quando vem dela, com o filtro do processo.
  /^\/api\/v1\/legacy-archive\/payouts\/?$/i,
  // A etiqueta lida leva à ficha.
  /^\/api\/v1\/impound-qr\/[^/]+\/?$/i,
  // Fila de Liberações, só leitura.
  /^\/api\/v1\/reports\/release-queue\/(?:export|exports\/[^/]+)\/?$/i,
];
// O filtro preferido da própria pessoa na lista: a única gravação que a leitura da ficha sustenta.
const DOSSIER_PREFERENCES = /^\/api\/v1\/parties\/process-filters\/preferences\/?$/i;
const DOSSIER_MENU_ITEMS: ReadonlySet<string> = new Set(["patios.processes", "patios.releases"]);

/** Verdadeiro para quem tem a chave da ficha só pelo perfil financeiro. Outro perfil que já a dá mantém o alcance dele. */
export function readsOnlyTheDossier(roles: readonly string[]): boolean {
  return roles.some((role) => DOSSIER_ROLES.has(role)) && !roles.some((role) =>
    !DOSSIER_ROLES.has(role) && (ROLE_PERMISSIONS[role as Role] as readonly string[] | undefined)?.includes(DOSSIER_KEY));
}

/** A chave da ficha vale nesta operação? (`path` é o caminho da rota, com ou sem os valores.) */
export function dossierKeyApplies(roles: readonly string[], method: string, path: string): boolean {
  if (!readsOnlyTheDossier(roles)) return true;
  if (method === "GET" || method === "HEAD") return DOSSIER_READS.some((pattern) => pattern.test(path));
  return method === "PUT" && DOSSIER_PREFERENCES.test(path);
}

export function dossierMenuItemAllowed(roles: readonly string[], item: { readonly id: string; readonly requiredPermissions: readonly string[] }): boolean {
  return !item.requiredPermissions.includes(DOSSIER_KEY) || DOSSIER_MENU_ITEMS.has(item.id) || !readsOnlyTheDossier(roles);
}
