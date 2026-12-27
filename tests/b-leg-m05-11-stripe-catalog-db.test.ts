import assert from "node:assert/strict";
import test from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { ProviderConfigService } from "../src/modules/subscription-billing/providers/provider-config.service.js";
import { PrismaProviderConfigRepository } from "../src/modules/subscription-billing/vault/vault.prisma-runtime.js";

test("T-CAT-DB-01 · catálogo Stripe na visão do serviço com configurações do banco", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const service = new ProviderConfigService(new PrismaProviderConfigRepository(client), { async list() { return []; } });
    const stripe = (await service.list()).find((entry) => entry.provider === "stripe");
    assert.ok(stripe);
    assert.equal(stripe.pendingHomologation.includes("balance_transaction_refetch_for_fee"), false);
    assert.ok(stripe.pendingHomologation.includes("confirmation_event_delay"));
  } finally {
    await client.$disconnect();
  }
});
