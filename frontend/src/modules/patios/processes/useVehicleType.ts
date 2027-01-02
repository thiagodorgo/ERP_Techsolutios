import { useEffect, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { listVehicleTypesFromApi } from "../../registry/vehicle-types/vehicle-types.service";
import { usePermissions } from "../../../providers/PermissionProvider";
import type { ProcessDetail, ProcessesApiContext } from "./processes.types";

type VehicleTypeOfProcess = { readonly name: string; readonly category: string };

/**
 * O tipo do veículo da ficha: do cadastro da organização ou, para quem não lê o cadastro, o nome que vem no próprio
 * processo. `undefined` lendo, `null` sem tipo.
 */
export function useVehicleType(context: ProcessesApiContext, process: Pick<ProcessDetail, "vehicleTypeId" | "vehicleTypeName"> | null): VehicleTypeOfProcess | null | undefined {
  const { can } = usePermissions();
  const readsRegister = can("vehicle_types:read");
  const vehicleTypeId = process?.vehicleTypeId;
  const named = process?.vehicleTypeName ? { name: process.vehicleTypeName, category: "" } : null;
  const [found, setFound] = useState<{ readonly id: string; readonly type: VehicleTypeOfProcess | null } | null>(null);
  useEffect(() => {
    if (!vehicleTypeId || !readsRegister) return;
    let active = true;
    void readAllPages((page) => listVehicleTypesFromApi(context, page)).then((data) => {
      if (active) setFound({ id: vehicleTypeId, type: data.items.find((item) => item.id === vehicleTypeId) ?? null });
    });
    return () => { active = false; };
  }, [context, readsRegister, vehicleTypeId]);
  if (!vehicleTypeId) return null;
  if (!readsRegister) return named;
  return found?.id === vehicleTypeId ? found.type ?? named : undefined;
}
