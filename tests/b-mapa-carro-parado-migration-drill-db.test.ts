import test from "node:test";
import { mapaMigrationDrill } from "./helpers/b-mapa-migration-drill.js";
test("F6 drill aditivo: migração 36/02, campos mínimos e transação", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async () => {
  await mapaMigrationDrill("20270120360200_vehicle_last_positions", "vehicle_last_positions");
});
