import assert from "node:assert/strict";
import test from "node:test";
import { serviceDetailsInputFor } from "../src/modules/work-orders/components/WorkOrderForm";

test("remoção envia placa, modelo e cor", () => {
  const fields = { detailPlate: "ABC1234", detailVehicle: "Modelo", detailColor: "Azul", detailAccessCode: "", detailObject: "", detailDescription: "" };
  assert.deepEqual(serviceDetailsInputFor("reboque", fields), { plate: "ABC1234", vehicle: "Modelo", color: "Azul" });
});
