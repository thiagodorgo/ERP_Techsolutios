import { runTrackingRetentionBatch } from "../src/modules/field-location/tracking-retention.js";

// An external authorized scheduler may invoke one organization/batch at a time.
// Do not load dotenv: deployment supplies the environment, and disabled means no DB access.
if (process.env.TRACCAR_RETENTION_ENABLED !== "true") {
  console.log(JSON.stringify({ status: "disabled" }));
} else {
  try {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("Database configuration required");
    const [{ PrismaClient }, { PrismaPg }] = await Promise.all([
      import("@prisma/client"), import("@prisma/adapter-pg"),
    ]);
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
    try {
      const result = await runTrackingRetentionBatch(client, {
        tenantId: process.argv[2] ?? "",
        batchSize: Number(process.argv[3] ?? 100),
        enabled: true,
      });
      console.log(JSON.stringify(result));
    } finally {
      await client.$disconnect();
    }
  } catch {
    // Driver errors can include connection strings or parameters; never echo them.
    console.error("Falha no comando de retenção de rastreamento.");
    process.exitCode = 1;
  }
}
