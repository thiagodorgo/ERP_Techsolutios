import { env } from "../../config/env.js";
import { NavigationError, type NavigationActor, type NavigationMode } from "./navigation.types.js";

export type NavigationConfig = {
  openRoutingBaseUrl: string; awsServerKey: string; awsMobileMapKey: string; awsRegion: string; awsRoutesEnabled: boolean;
  dailyTenantCap: number; dailyGlobalCap: number; minIntervalSeconds: number;
};
export type NavigationSetting = { id: string; name: string; mode: NavigationMode; version: number; updated_at: string | null; updated_by: string | null; reason: string | null };
export type NavigationChange = { mode: NavigationMode; version: number; reason: string; actorId: string };
export type NavigationSettingsStore = {
  list(): Promise<readonly NavigationSetting[]>;
  forTenant(tenantId: string): Promise<NavigationMode>;
  put(groupId: string, input: NavigationChange): Promise<NavigationSetting>;
};
export function assertNavigationPlatformAdmin(actor: NavigationActor) {
  if (!actor.userId || actor.userId === "anonymous" || !actor.roles.includes("platform_admin")) throw new NavigationError(403, "platform_admin_required", "Só o administrador da plataforma pode configurar a navegação.");
}
function validOpenUrl(value: string): boolean {
  try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash; } catch { return false; }
}
export class NavigationSettingsService {
  constructor(private readonly store: NavigationSettingsStore, readonly config: NavigationConfig) {}
  options() {
    const quotasReady = this.config.dailyTenantCap > 0 && this.config.dailyGlobalCap > 0 && this.config.minIntervalSeconds > 0;
    const openReady = validOpenUrl(this.config.openRoutingBaseUrl) && quotasReady;
    const awsReady = Boolean(quotasReady && this.config.awsRoutesEnabled && this.config.awsServerKey && this.config.awsMobileMapKey && this.config.awsServerKey !== this.config.awsMobileMapKey && /^[a-z]{2}-[a-z]+-\d+$/.test(this.config.awsRegion));
    return [
      { mode: "off" as const, label: "Desligado", enabled: true, reason: null, effect: "O app mantém somente Abrir no GPS.", usage: "Sem consultas de mapa ou rota pelo ERP." },
      { mode: "open" as const, label: "Mapa aberto (com rota aberta)", enabled: openReady, reason: openReady ? null : !validOpenUrl(this.config.openRoutingBaseUrl) ? "Servidor aberto ainda não configurado." : "Configure os tetos de uso no servidor.", effect: "No Android, mapa e rota usam dados abertos.", usage: "Cada uso consome processamento, disco e tráfego do servidor próprio." },
      { mode: "aws" as const, label: "Tudo AWS", enabled: awsReady, reason: awsReady ? null : !quotasReady ? "Configure os tetos de uso no servidor." : "Configure o serviço de rotas e uma chave exclusiva de mapa do app.", effect: "No Android, mapa e rota usam a AWS juntos.", usage: "Consultas de mapa e cálculos de rota geram custo por uso, dentro dos tetos do servidor." },
    ];
  }
  effectiveMode(mode: NavigationMode): NavigationMode { return this.options().find(option => option.mode === mode)?.enabled ? mode : "off"; }
  async bootstrap(tenantId: string): Promise<{ mode: NavigationMode; map_style_url: string | null }> {
    let selected: NavigationMode;
    try { selected = await this.store.forTenant(tenantId); } catch { selected = "off"; }
    const mode = this.effectiveMode(selected);
    return { mode, map_style_url: mode === "aws" ? `https://maps.geo.${this.config.awsRegion}.amazonaws.com/v2/styles/Standard/descriptor?key=${encodeURIComponent(this.config.awsMobileMapKey)}&color-scheme=Light&political-view=BRA` : null };
  }
  async list(actor: NavigationActor) {
    assertNavigationPlatformAdmin(actor);
    return { groups: (await this.store.list()).map(group => ({ ...group, effective_mode: this.effectiveMode(group.mode) })), options: this.options() };
  }
  async change(actor: NavigationActor, groupId: string, raw: unknown) {
    assertNavigationPlatformAdmin(actor);
    const input = parseNavigationChange(raw);
    if (!this.options().find(option => option.mode === input.mode)?.enabled) throw new NavigationError(409, "navigation_not_configured", "A opção ainda não está configurada no servidor.");
    const group = await this.store.put(groupId, { ...input, actorId: actor.userId });
    return { ...group, effective_mode: this.effectiveMode(group.mode) };
  }
}
export function parseNavigationChange(raw: unknown): Omit<NavigationChange, "actorId"> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NavigationError(400, "invalid_navigation_setting");
  const b = raw as Record<string, unknown>;
  if (Object.keys(b).some(key => !["mode", "version", "reason"].includes(key)) || !["off", "open", "aws"].includes(String(b.mode)) || !Number.isSafeInteger(b.version) || (b.version as number) < 0 || typeof b.reason !== "string" || b.reason.trim().length < 5 || b.reason.trim().length > 300) throw new NavigationError(400, "invalid_navigation_setting", "Escolha o modo e informe a versão e um motivo entre 5 e 300 caracteres.");
  return { mode: b.mode as NavigationMode, version: b.version as number, reason: b.reason.trim() };
}
export class MemoryNavigationSettingsStore implements NavigationSettingsStore {
  private readonly groups = new Map<string, NavigationSetting>();
  readonly audit: { groupId: string; actorId: string; reason: string; mode: NavigationMode; previousMode: NavigationMode; version: number; severity: "critical"; at: string }[] = [];
  constructor(groups: readonly { id: string; name: string }[] = [], private readonly memberships: Readonly<Record<string, string>> = {}) {
    for (const group of groups) this.groups.set(group.id, { ...group, mode: "off", version: 0, updated_at: null, updated_by: null, reason: null });
  }
  async list() { return [...this.groups.values()].map(group => ({ ...group })); }
  async forTenant(tenantId: string): Promise<NavigationMode> { return this.groups.get(this.memberships[tenantId] ?? "")?.mode ?? "off"; }
  async put(groupId: string, input: NavigationChange) {
    const current = this.groups.get(groupId);
    if (!current) throw new NavigationError(404, "economic_group_not_found");
    if (current.version !== input.version) throw new NavigationError(409, "navigation_version_conflict", "A configuração mudou. Recarregue antes de salvar.");
    const updated = { ...current, mode: input.mode, version: current.version + 1, reason: input.reason, updated_by: input.actorId, updated_at: new Date().toISOString() };
    this.audit.push({ groupId, actorId: input.actorId, reason: input.reason, mode: input.mode, previousMode: current.mode, version: updated.version, severity: "critical", at: updated.updated_at });
    this.groups.set(groupId, updated);
    return { ...updated };
  }
}
let defaultStore: Promise<NavigationSettingsStore> | undefined;
export async function createDefaultNavigationSettings(): Promise<NavigationSettingsService> {
  defaultStore ??= env.CORE_SAAS_PERSISTENCE === "prisma" ? Promise.all([import("../../database/prisma.js"), import("./navigation-settings.prisma.js")]).then(([{ prisma }, { PrismaNavigationSettingsStore }]) => new PrismaNavigationSettingsStore(prisma)) : Promise.resolve(new MemoryNavigationSettingsStore());
  return new NavigationSettingsService(await defaultStore, {
    openRoutingBaseUrl: env.OPEN_ROUTING_BASE_URL, awsServerKey: env.AWS_LOCATION_SERVER_KEY, awsMobileMapKey: env.AWS_LOCATION_MOBILE_MAP_KEY,
    awsRegion: env.AWS_LOCATION_REGION, awsRoutesEnabled: env.AWS_LOCATION_ROUTES_ENABLED,
    dailyTenantCap: env.MOBILE_NAVIGATION_CAP_PER_TENANT_DAY, dailyGlobalCap: env.MOBILE_NAVIGATION_CAP_GLOBAL_DAY, minIntervalSeconds: env.MOBILE_NAVIGATION_MIN_INTERVAL_SECONDS,
  });
}
