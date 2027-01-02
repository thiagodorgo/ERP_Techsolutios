import { z } from "zod";
import { getRedisClient } from "../../infra/redis/redis.client.js";
import { isValidPermission, isValidRole } from "../core-saas/permissions/catalog.js";
import { capForActiveYards } from "../geo-routing/active-yard-cap.js";
import { env } from "../../config/env.js";
import { createDefaultWorkOrderService, type WorkOrderService } from "../work-orders/work-order.service.js";
import { createDefaultNavigationSettings, type NavigationConfig, type NavigationSettingsService } from "./navigation-settings.js";
import { consumeNavigationAllowance, type NavigationAllowance } from "./navigation-limits.js";
import { createNavigationProvider } from "./navigation-providers.js";
import { NavigationError, point, type NavigationActor, type NavigationRoute, type NavPoint } from "./navigation.types.js";

const requestSchema = z.object({
  leg: z.enum(["pickup", "dropoff"]),
  position: z.object({ latitude: z.number().finite().min(-90).max(90), longitude: z.number().finite().min(-180).max(180) }).strict(),
  reason: z.enum(["start", "off_route"]),
}).strict();
export function parseNavigationRequest(raw: unknown) {
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) throw new NavigationError(400, "invalid_navigation_request", "Informe etapa, posição e motivo válidos.");
  return parsed.data;
}
type NavigationDeps = {
  authorize(actor: NavigationActor, id: string): Promise<unknown>;
  loadDestination(actor: NavigationActor, id: string, leg: "pickup" | "dropoff"): Promise<NavPoint>;
  consume(tenantId: string, userId: string, workOrderId: string, limits: NavigationConfig): Promise<NavigationAllowance>;
  calculate(mode: "open" | "aws", origin: NavPoint, destination: NavPoint): Promise<NavigationRoute>;
};
export class NavigationService {
  constructor(readonly settings: NavigationSettingsService, private readonly deps: NavigationDeps) {}
  async route(actor: NavigationActor, workOrderId: string, raw: unknown): Promise<NavigationRoute> {
    // A porta da OS verifica tenant, atribuição e pátio ANTES de validar o pedido, consultar modo, reservar cota ou
    // chamar provedor: quem não é o técnico da OS recebe a recusa dela, seja qual for o corpo.
    await this.deps.authorize(actor, workOrderId);
    const input = parseNavigationRequest(raw);
    const destination = point(await this.deps.loadDestination(actor, workOrderId, input.leg));
    const { mode } = await this.settings.bootstrap(actor.tenantId);
    if (mode === "off") throw new NavigationError(409, "navigation_disabled", "A navegação está desligada. Use Abrir no GPS.");
    // A reserva vem ANTES da chamada paga, e só `granted` passa. O app trata 429 como definitivo (para de recalcular) e
    // 503 como temporário: por isso só o teto do dia responde 429.
    const allowance = await this.deps.consume(actor.tenantId, actor.userId, workOrderId, this.settings.config);
    if (allowance === "daily_cap") throw new NavigationError(429, "navigation_limit_reached", "Limite de navegação atingido. Use Abrir no GPS.");
    if (allowance === "interval") throw new NavigationError(503, "navigation_retry_later", "Aguarde alguns segundos para pedir a rota de novo.");
    if (allowance !== "granted") throw new NavigationError(503, "navigation_unavailable", "A navegação está indisponível. Use Abrir no GPS.");
    try { return await this.deps.calculate(mode, [input.position.longitude, input.position.latitude], destination); }
    catch { throw new NavigationError(503, "navigation_unavailable", "A navegação está indisponível. Use Abrir no GPS."); }
  }
}
export async function loadNavigationWorkOrder(
  workOrders: Pick<WorkOrderService, "getForMutation" | "getForAssignedRead">,
  actor: NavigationActor, workOrderId: string,
) {
  const context = { ...actor, roles: actor.roles.filter(isValidRole), permissions: actor.permissions.filter(isValidPermission) };
  await workOrders.getForMutation(context, workOrderId);
  // A leitura atribuída também vale para papel misto com alcance amplo. Reutiliza o vínculo técnico/operador canônico.
  const workOrder = await workOrders.getForAssignedRead(context, workOrderId);
  if (workOrder.tenantId !== actor.tenantId) throw new NavigationError(404, "work_order_not_found");
  return workOrder;
}
export async function loadNavigationDestination(
  workOrders: Pick<WorkOrderService, "getForMutation" | "getForAssignedRead">,
  actor: NavigationActor, workOrderId: string, leg: "pickup" | "dropoff",
): Promise<NavPoint> {
  const workOrder = await loadNavigationWorkOrder(workOrders, actor, workOrderId);
  return leg === "pickup" ? point([workOrder.serviceLongitude, workOrder.serviceLatitude]) : point([workOrder.destinationLongitude, workOrder.destinationLatitude]);
}
export async function createDefaultNavigationService(): Promise<NavigationService> {
  const settings = await createDefaultNavigationSettings();
  return new NavigationService(settings, {
    authorize: async (actor, id) => loadNavigationWorkOrder(await createDefaultWorkOrderService(), actor, id),
    loadDestination: async (actor, id, leg) => loadNavigationDestination(await createDefaultWorkOrderService(), actor, id, leg),
    consume: async (tenantId, userId, workOrderId, limits) => {
      try {
        const yards = env.CORE_SAAS_PERSISTENCE === "prisma" ? await (await import("../yard/yard-prisma.repository.js")).createPrismaYardRepository() : (await import("../yard/yard.service.js")).getMemoryYardRepositoryForTests();
        const dailyTenantCap = await capForActiveYards(yards, tenantId, limits.dailyTenantCap);
        return await consumeNavigationAllowance(getRedisClient(), tenantId, userId, workOrderId, { ...limits, dailyTenantCap });
      } catch { return "unavailable"; }
    },
    calculate: createNavigationProvider(settings.config),
  });
}
