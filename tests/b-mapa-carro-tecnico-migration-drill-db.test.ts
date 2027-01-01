import test from "node:test";
import { mapaMigrationDrill } from "./helpers/b-mapa-migration-drill.js";
test("F2 drill aditivo: migração 36/01, índices por nome e texto inteiro", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async () => {
  await mapaMigrationDrill("20270120360100_vehicle_operator_assignments", "vehicle_operator_assignments");
});
