import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { withUtcSessionTimezone } from "../../src/database/pg-connection.js";

/** Cliente preso a um schema descartável do teste, com a sessão em UTC como em produção. */
export function createSchemaPrismaClient(connectionString: string, schema: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: withUtcSessionTimezone(connectionString) }, { schema }) });
}
