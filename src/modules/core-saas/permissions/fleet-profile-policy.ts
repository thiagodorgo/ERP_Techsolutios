// D-DONO-0101-FROTA-TABELA-APROVADA. Lista fechada: permissão nova não nasce por prefixo.
type FleetScreen = {
  readonly screen: string;
  readonly path: string;
  readonly read: string;
  readonly write: readonly string[];
  readonly organizationOnly: boolean;
  readonly vehicleOptions: boolean;
};

export const FLEET_PROFILE_SCREENS = {
  vehicles: { screen: "screen:registry.vehicles", path: "/cadastros/viaturas", read: "vehicles:read", write: ["vehicles:create", "vehicles:update"], organizationOnly: false, vehicleOptions: true },
  trailers: { screen: "screen:registry.providerVehicles", path: "/cadastros/reboques", read: "provider_vehicles:read", write: ["provider_vehicles:create", "provider_vehicles:update"], organizationOnly: false, vehicleOptions: false },
  drivers: { screen: "screen:registry.guincheiros", path: "/cadastros/guincheiros", read: "tow_drivers:read", write: ["tow_drivers:create", "tow_drivers:update"], organizationOnly: false, vehicleOptions: false },
  fuel: { screen: "screen:fleet.fuel", path: "/fleet/fuel", read: "fuel_logs:read", write: ["fuel_logs:create", "fuel_logs:update"], organizationOnly: false, vehicleOptions: true },
  maintenance: { screen: "screen:fleet.maintenance", path: "/fleet/maintenance", read: "maintenance_orders:read", write: ["maintenance_orders:create", "maintenance_orders:update", "maintenance_orders:workshop"], organizationOnly: false, vehicleOptions: true },
  orders: { screen: "screen:fleet.purchase-orders", path: "/fleet/purchase-orders", read: "purchase_orders:read", write: ["purchase_orders:create", "purchase_orders:update", "purchase_orders:receive", "purchase_orders:approve"], organizationOnly: false, vehicleOptions: true },
  quotes: { screen: "screen:fleet.purchase-quotes", path: "/fleet/purchase-quotes", read: "purchase_quotes:read", write: ["purchase_quotes:create", "purchase_quotes:approve", "purchase_quotes:share"], organizationOnly: false, vehicleOptions: true },
  fines: { screen: "screen:fleet.fines", path: "/fleet/fines", read: "fines:read", write: ["fines:create", "fines:update"], organizationOnly: false, vehicleOptions: true },
  insurance: { screen: "screen:fleet.insurance", path: "/fleet/insurance", read: "insurance_policies:read", write: ["insurance_policies:create", "insurance_policies:update"], organizationOnly: false, vehicleOptions: true },
  damages: { screen: "screen:fleet.damages", path: "/fleet/damages", read: "damages:read", write: ["damages:create", "damages:update"], organizationOnly: false, vehicleOptions: true },
  statement: { screen: "screen:fleet.statement", path: "/fleet/statement", read: "professional_statements:read", write: ["professional_statements:create", "professional_statements:update"], organizationOnly: true, vehicleOptions: false },
  statementDetail: { screen: "screen:fleet.statementDetail", path: "/fleet/statement/:operatorProfileId", read: "professional_statements:read", write: ["professional_statements:create", "professional_statements:update"], organizationOnly: true, vehicleOptions: false },
  mileage: { screen: "screen:telemetry.quilometragem", path: "/telemetria/quilometragem", read: "telemetry:read", write: [], organizationOnly: false, vehicleOptions: false },
  tracking: { screen: "screen:telemetry.rastreamento", path: "/telemetria/rastreamento", read: "telemetry:read", write: [], organizationOnly: false, vehicleOptions: false },
} as const satisfies Readonly<Record<string, FleetScreen>>;

type FleetArea = keyof typeof FLEET_PROFILE_SCREENS;
type FleetProfile = { readonly mode: "read" | "operate"; readonly areas: readonly FleetArea[] };
const definitions: readonly FleetScreen[] = Object.values(FLEET_PROFILE_SCREENS);
const allAreas = Object.keys(FLEET_PROFILE_SCREENS) as FleetArea[];
const screens = new Set(definitions.map(entry => entry.screen));
const prefixes = [...new Set(definitions.filter(entry => entry.read !== "telemetry:read").map(entry => entry.read.split(":")[0] + ":"))];

// Padrões aprovados. Complementos e concessões individuais continuam com sua própria fonte.
export const FLEET_PROFILE_PLANS: Readonly<Record<string, FleetProfile>> = {
  tenant_admin: { mode: "operate", areas: allAreas },
  manager: { mode: "operate", areas: ["vehicles", "trailers", "drivers", "fuel", "maintenance", "damages", "mileage", "tracking"] },
  operator: { mode: "read", areas: ["vehicles", "trailers", "drivers", "tracking"] },
  field_dispatcher: { mode: "read", areas: ["vehicles", "drivers", "tracking"] },
  finance: { mode: "operate", areas: ["fuel", "maintenance", "fines", "insurance", "statement", "statementDetail"] },
  inventory: { mode: "operate", areas: ["maintenance", "orders"] },
  auditor: { mode: "read", areas: allAreas },
  legacy_yard_operator: { mode: "read", areas: ["vehicles"] },
  field_technician: { mode: "read", areas: [] },
  technician: { mode: "read", areas: [] },
};

function permissionsFor(profile: FleetProfile, administrator: boolean, includePurchases = true): string[] {
  return [...new Set([
    ...profile.areas.filter(area => includePurchases || (area !== "orders" && area !== "quotes")).flatMap(area => {
      const entry: FleetScreen = FLEET_PROFILE_SCREENS[area];
      return [entry.screen, entry.read, ...(profile.mode === "operate" ? entry.write : [])];
    }),
    ...(administrator ? ["damages:approve_discount", "suppliers:workshop"] : []),
    ...(profile.mode === "read" && includePurchases ? ["suppliers:read"] : []),
  ])];
}

export const FLEET_ADMIN_PERMISSIONS = permissionsFor(FLEET_PROFILE_PLANS.tenant_admin!, true);
export const FLEET_PROFILE_DEFAULTS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.entries(FLEET_PROFILE_PLANS).map(([role, profile]) => [role, permissionsFor(profile, role === "tenant_admin", role === "tenant_admin" || role === "auditor")]),
);

export function isFleetPermission(permission: string): boolean {
  return screens.has(permission) || permission === "suppliers:workshop" || prefixes.some(prefix => permission.startsWith(prefix));
}

function isPurchasingPermission(key: string): boolean {
  return /^(purchase_orders:|purchase_quotes:|suppliers:)/.test(key)
    || key === "screen:fleet.purchase-orders" || key === "screen:fleet.purchase-quotes";
}

/** Aplica-se por fonte de papel, preservando complementos e concessões individuais. */
export function applyFleetProfileDefaults(permissions: readonly string[], roles: readonly string[]): string[] {
  const covered = roles.filter(role => Object.hasOwn(FLEET_PROFILE_PLANS, role));
  if (covered.length === 0) return [...permissions];
  // Os perfis de aplicativo perdem as telas web, sem reescrever as ações do aplicativo.
  const appOnly = covered.every(role => role === "field_technician" || role === "technician");
  return [...new Set([
    ...permissions.filter(key => {
      if (appOnly) return !screens.has(key);
      // Compras mantém o catálogo e a migração próprios; Auditor continua só consulta.
      if (isPurchasingPermission(key)) return covered.some(role => role !== "auditor");
      return !isFleetPermission(key);
    }),
    ...covered.flatMap(role => FLEET_PROFILE_DEFAULTS[role] ?? []),
  ])];
}

/** Uma tela nominal preserva somente as ações que já estavam concedidas na fonte antiga. */
export function existingFleetActionsForScreen(screen: string, recorded: readonly string[], roles: readonly string[]): string[] {
  const selected = definitions.filter(entry => entry.screen === screen);
  const operate = roles.some(role => Object.hasOwn(FLEET_PROFILE_PLANS, role) && FLEET_PROFILE_PLANS[role]?.mode === "operate");
  return recorded.filter(key => selected.some(entry => key === entry.read
    || (operate && key.startsWith(entry.read.split(":")[0] + ":"))));
}

/** Fecha somente áreas cuja leitura não resolve um pátio confiável. */
export function restrictFleetToReach(permissions: readonly string[], organizationWide: boolean): string[] {
  if (organizationWide) return [...permissions];
  const unavailable = definitions.filter(entry => entry.organizationOnly);
  return permissions.filter(key => !unavailable.some(entry =>
    key === entry.screen || (entry.read !== "telemetry:read" && key.startsWith(entry.read.split(":")[0] + ":")),
  ));
}

export function canReadFleetVehicleOptions(permissions: readonly string[], denied: readonly string[] = []): boolean {
  const held = new Set(permissions.filter(key => !denied.includes(key)));
  return definitions.some(entry => entry.vehicleOptions && held.has(entry.screen) && held.has(entry.read));
}
