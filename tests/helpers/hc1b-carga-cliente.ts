import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { withUtcSessionTimezone } from "../../src/database/pg-connection.js";

// Cliente do arnês do HC1b sob carga (B-ARNES-HC1B-CARGA, Emendas 3/4; movido para tests/helpers/ pela Errata 4.5-G3):
// pool que não destrói conexão ociosa entre as medidas, para a parede maxWait do Prisma não disparar sob carga.
// Só o teste usa; o pool de produção segue o padrão de createPgAdapter.
export function criarClienteParaCarga(url: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: withUtcSessionTimezone(url),
      max: 10,
      idleTimeoutMillis: 0,
      connectionTimeoutMillis: 30_000,
    }),
  });
}
