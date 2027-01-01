import { env } from "../../config/env.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { InMemoryVehicleAssignmentRepository, type VehicleAssignmentRepository } from "./vehicle-assignment.repository.js";
import { VehicleAssignmentService } from "./vehicle-assignment.service.js";

const memory = new InMemoryVehicleAssignmentRepository();
export async function getVehicleAssignmentRepository(): Promise<VehicleAssignmentRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return memory;
  const [{ prisma }, { PrismaVehicleAssignmentRepository }] = await Promise.all([
    import("../../database/prisma.js"), import("./vehicle-assignment-prisma.repository.js"),
  ]);
  return new PrismaVehicleAssignmentRepository(prisma);
}
export async function createDefaultVehicleAssignmentService(core: ICoreSaasService): Promise<VehicleAssignmentService> {
  return new VehicleAssignmentService(await getVehicleAssignmentRepository(), core);
}
export { createVehicleAssignmentRouter } from "./vehicle-assignment.routes.js";
