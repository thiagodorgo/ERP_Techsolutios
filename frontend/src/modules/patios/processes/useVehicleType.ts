import { useEffect, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { listVehicleTypesFromApi } from "../../registry/vehicle-types/vehicle-types.service";
import type { VehicleTypeItem } from "../../registry/vehicle-types/vehicle-types.types";
import type { ProcessesApiContext } from "./processes.types";

/** O tipo do veículo da ficha, do cadastro da organização: `undefined` lendo, `null` sem tipo (ou sem acesso ao cadastro). */
export function useVehicleType(context: ProcessesApiContext, vehicleTypeId: string | null | undefined): VehicleTypeItem | null | undefined {
  const [found, setFound] = useState<{ readonly id: string; readonly type: VehicleTypeItem | null } | null>(null);
  useEffect(() => {
    if (!vehicleTypeId) return;
    let active = true;
    void readAllPages((page) => listVehicleTypesFromApi(context, page)).then((data) => {
      if (active) setFound({ id: vehicleTypeId, type: data.items.find((item) => item.id === vehicleTypeId) ?? null });
    });
    return () => { active = false; };
  }, [context, vehicleTypeId]);
  if (!vehicleTypeId) return null;
  return found?.id === vehicleTypeId ? found.type : undefined;
}
