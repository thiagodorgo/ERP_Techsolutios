import { env } from "../../config/env.js";
import { handleAsyncRoute, readString } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { deriveImpoundQrKey, verifyImpoundQrCode } from "../impound/impound.qr-code.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { toAttendedVehicleDto } from "./work-order.attended-vehicle.js";
import type { WorkOrderServiceResolver } from "./work-order.controller.js";
import { WorkOrderError, type WorkOrderActorContext } from "./work-order.types.js";

export function canReadAssignedFieldOrder(
  actor: WorkOrderActorContext | undefined,
  readPermission: "work_orders:read",
): actor is WorkOrderActorContext {
  return !!actor
    && actor.roles.some((role) => role === "technician" || role === "field_technician")
    && actor.permissions.includes(readPermission)
    && actor.permissions.includes("mobile:tow:access");
}

async function resolveProcessRepository(): Promise<Pick<ImpoundRepository, "serviceOrderOf">> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaImpoundRepository } = await import("../impound/impound-prisma.repository.js");
    return createPrismaImpoundRepository();
  }
  const { getMemoryImpoundRepositoryForTests } = await import("../impound/impound.service.js");
  return getMemoryImpoundRepositoryForTests();
}

export function createFieldVehicleQrHandler(resolveService: WorkOrderServiceResolver, readPermission: "work_orders:read") {
  return handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (!request.actor) {
      throw new CoreSaasError(401, "UNAUTHORIZED", "authentication_required", "Authentication required.");
    }

    const fieldVehicleNotFound = () => {
      response.status(404).json({
        error: { code: "FIELD_VEHICLE_NOT_FOUND", message: "Este veículo não está em nenhuma OS sua." },
      });
    };
    const actor = request.tenantContext;
    if (!canReadAssignedFieldOrder(actor, readPermission)) return fieldVehicleNotFound();

    const processId = verifyImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), readString(request.body?.code));
    if (!processId) return fieldVehicleNotFound();

    try {
      const processes = await resolveProcessRepository();
      const workOrderId = await processes.serviceOrderOf({ tenantId: actor.tenantId, processId });
      if (!workOrderId) return fieldVehicleNotFound();

      const service = await resolveService();
      const order = await service.getForAssignedRead(actor, workOrderId);
      response.json({ data: { attendedVehicle: toAttendedVehicleDto(order.serviceDetails) } });
    } catch (error) {
      if (error instanceof WorkOrderError && error.code === "WORK_ORDER_NOT_FOUND") return fieldVehicleNotFound();
      request.log?.error({ err: error }, "assigned vehicle lookup failed");
      throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "field_vehicle_unavailable", "Não foi possível consultar o veículo agora. Tente novamente.");
    }
  });
}
