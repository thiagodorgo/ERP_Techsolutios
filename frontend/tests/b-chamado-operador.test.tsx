import assert from "node:assert/strict";
import test from "node:test";
import { serviceDetailsInputFor } from "../src/modules/work-orders/components/WorkOrderForm";

test("remoção envia placa, modelo e cor", () => {
  const fields = { detailPlate: "ABC1234", detailVehicle: "Modelo", detailColor: "Azul", detailAccessCode: "", detailObject: "", detailDescription: "" };
  assert.deepEqual(serviceDetailsInputFor("reboque", fields), { plate: "ABC1234", vehicle: "Modelo", color: "Azul" });
  assert.deepEqual(serviceDetailsInputFor("residencial", fields, true), { plate: "ABC1234", vehicle: "Modelo", color: "Azul", access_code: "", object: "", description: "" });
});
