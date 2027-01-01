import { Router, type Response } from "express";

import { sessionLiveness } from "../auth/services/session-liveness.service.js";
import type { AuthenticatedActor } from "../auth/types/auth.types.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { fieldOpsRealtimeBroker, type FieldOpsRealtimeEvent } from "./field-ops-realtime.broker.js";
import { readerSeesEveryPerson } from "./field-ops-realtime.subscriber-filter.js";
import { organizationShowsVehicles, vehicleTrackingReleased } from "../field-location/vehicle-position-access.js";

const keepAliveIntervalMs = 25_000;
// B-USERS-SEG-DESATIVADO (Emenda 1, A1) — falhas SEGUIDAS da conferência da sessão que encerram o stream (50 s).
const SSE_LIVENESS_MAX_FAILURES = 2;

type EventGate = (actor: ReturnType<typeof requireTenantContext>, event: FieldOpsRealtimeEvent) => Promise<boolean>;

export class VehicleStreamGate {
  private visible = false;
  private generation = 0;
  constructor(private readonly tenantId: string, private readonly read: (tenantId: string) => Promise<boolean> = organizationShowsVehicles) {}
  async refresh(): Promise<void> {
    const generation = ++this.generation;
    this.visible = false;
    const visible = vehicleTrackingReleased() && await this.read(this.tenantId).catch(() => false);
    if (generation === this.generation) this.visible = visible === true;
  }
  deliver(event: Pick<FieldOpsRealtimeEvent, "payload">, deliver: () => void): void {
    const showsVehicles = this.visible;
    if (event.payload.source === "traccar" && !showsVehicles) return;
    deliver();
  }
  allows(event: Pick<FieldOpsRealtimeEvent, "payload">): boolean {
    let allowed = false;
    this.deliver(event, () => { allowed = true; });
    return allowed;
  }
}

export function createFieldOpsRealtimeRouter(mayReceive: EventGate = canReceiveEvent): Router {
  const router = Router();

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/operations/field-events/health",
    requirePermission("field_location:read"),
    handleAsyncRoute(async (request, response) => {
      const tenantContext = requireTenantContext(request);

      response.status(200).json({
        data: {
          status: "ok",
          transport: "sse",
          tenantScoped: true,
          activeSubscribers: fieldOpsRealtimeBroker.subscriberCount(tenantContext.tenantId),
          keepAliveIntervalMs,
          timestamp: new Date().toISOString(),
        },
      });
    }),
  );

  router.get(
    "/operations/field-events/stream",
    requirePermission("field_location:read"),
    handleAsyncRoute(async (request, response) => {
      const tenantContext = requireTenantContext(request);
      const vehicleGate = new VehicleStreamGate(tenantContext.tenantId);
      await vehicleGate.refresh();
      configureSseResponse(response);
      writeSseEvent(response, "ready", {
        tenantId: tenantContext.tenantId,
        connectedAt: new Date().toISOString(),
      });

      // B-SEG-OS-PATIO — cada evento é conferido para esta pessoa, na ordem de chegada (uma fila por conexão). O alcance é
      // lido a cada evento: perder o pátio vale no seguinte, sem reconectar. Falha na conferência descarta o evento.
      const actor = request.actor;
      const sessionAllowsDelivery = async (): Promise<boolean> => {
        if (!actor) return true;
        const verdict = await checkActorSession(actor);
        if (verdict === "inactive") endSseStream(response, "session_inactive");
        return verdict !== "inactive";
      };
      let deliveries: Promise<void> = Promise.resolve();
      const unsubscribe = fieldOpsRealtimeBroker.subscribe(tenantContext.tenantId, (event) => {
        deliveries = deliveries.then(async () => { // usuario-alvo=sse-fila-ordem
          if (response.writableEnded || !(await mayReceive(tenantContext, event))) return; // OS-PATIO:tempo-real
          if (!(await sessionAllowsDelivery())) return;
          if (response.writableEnded) return;
          if (!vehicleGate.allows(event)) return;
          writeSseEvent(response, "field_ops_event", event);
        }).catch(() => undefined); // usuario-alvo=sse-fila-catch
      });
      // B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA; Emenda 1, A1) — o portão confere a sessão só na abertura; a cada
      // tique do keep-alive o stream a confere de novo. Sessão encerrada ou usuário desativado: `event:
      // session_inactive` e fim. Falha da conferência: 1 falha mantém o stream; 2 seguidas (50 s) encerram com
      // `event: session_check_unavailable`. Nenhuma falha escapa como rejeição sem tratamento (o processo da API não
      // cai), e com uma conferência pendente o tique não chama outra. O ator de cabeçalho legado (só dev e teste) não
      // é conferido. O vencimento do token NÃO encerra o stream (R7 do plano).
      let livenessInFlight = false;
      let livenessFailures = 0;
      const runLivenessTick = async (current: AuthenticatedActor): Promise<void> => {
        try {
          const verdict = await checkActorSession(current);
          livenessFailures = 0;
          if (verdict === "inactive") {
            endSseStream(response, "session_inactive");
          }
        } catch {
          livenessFailures += 1;
          if (livenessFailures >= SSE_LIVENESS_MAX_FAILURES) {
            endSseStream(response, "session_check_unavailable");
          }
        } finally {
          livenessInFlight = false;
        }
      };
      const keepAlive = setInterval(() => {
        if (!response.writableEnded) {
          response.write(": keep-alive\n\n");
          void vehicleGate.refresh();
        }
        if (!actor || livenessInFlight || response.writableEnded) {
          return;
        }
        livenessInFlight = true;
        void runLivenessTick(actor);
      }, keepAliveIntervalMs);

      request.on("close", () => {
        clearInterval(keepAlive);
        unsubscribe();
      });
    }),
  );

  return router;
}

function checkActorSession(actor: AuthenticatedActor) {
  return sessionLiveness.check({
    userId: actor.userId,
    tenantId: actor.tenantId,
    ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
  });
}

// Todo evento só vai a quem alcança as pessoas que ele cita. O de OS e o de despacho, além disso, só a quem lê a OS
// deles; sem o identificador da OS, não vão a quem tem recorte por pátio.
async function canReceiveEvent(actor: ReturnType<typeof requireTenantContext>, event: FieldOpsRealtimeEvent): Promise<boolean> {
  if (!(await readerSeesEveryPerson(actor, event))) return false;
  if (event.name === "field_location.updated") return true;
  const { createDefaultWorkOrderService } = await import("../work-orders/work-order.service.js");
  const workOrderId = workOrderIdOfEvent(event);
  const readable = await (await createDefaultWorkOrderService()).readableWorkOrderIds(actor, workOrderId ? [workOrderId] : []);
  return !readable || (workOrderId !== undefined && readable.has(workOrderId));
}

function workOrderIdOfEvent(event: FieldOpsRealtimeEvent): string | undefined {
  const id = event.name.startsWith("work_order.") ? event.payload.entity_id : event.payload.work_order_id;
  return typeof id === "string" ? id : undefined;
}

function configureSseResponse(response: Response): void {
  response.status(200);
  response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.setHeader("X-Accel-Buffering", "no");
  response.flushHeaders?.();
}

// Último evento do stream, com corpo vazio, e o fim da resposta (o `close` da requisição limpa o intervalo e a
// assinatura).
function endSseStream(response: Response, eventName: "session_inactive" | "session_check_unavailable"): void {
  if (response.writableEnded) return;

  writeSseEvent(response, eventName, {});
  response.end();
}

function writeSseEvent(response: Response, eventName: string, data: FieldOpsRealtimeEvent | Record<string, unknown>): void {
  if (response.writableEnded) return;

  response.write(`event: ${eventName}\n`);
  response.write(`data: ${JSON.stringify(data)}\n\n`);
}
