import { z } from "zod";

import { env } from "../../../config/env.js";
import { createLogger } from "../../../infra/logging/logger.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";
import { InMemoryAdditionalServiceRepository, type AdditionalServiceRepository } from "./additional-service.repository.js";
import type { AdditionalServiceCatalogItem, AdditionalServiceDto } from "./additional-service.types.js";

const logger = createLogger();

const codeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);

// Validate the precision and scale before Postgres can round the input.
const priceSchema = z.string().regex(/^[0-9]{1,10}(?:\.[0-9]{1,2})?$/).transform((value) => {
  const [whole, fraction = ""] = value.split(".");
  return whole.replace(/^0+(?=[0-9])/, "") + "." + fraction.padEnd(2, "0");
});

const configurationSchema = z.object({
  label: z.string().trim().min(1),
  description: z.string().trim().min(1),
  active: z.boolean(),
  unitPrice: priceSchema,
}).strict();

const createSchema = configurationSchema.extend({ code: codeSchema });
const patchSchema = configurationSchema.partial().refine((patch) => Object.values(patch).some((value) => value !== undefined));
const requestSchema = z.object({ code: codeSchema, client_action_id: z.string().min(1).max(128) }).strict();

export class AdditionalServiceService {
  constructor(private readonly repository: AdditionalServiceRepository) {}

  listForPlatform(): Promise<readonly AdditionalServiceCatalogItem[]> {
    return this.repository.listAll();
  }

  async listForTenant(): Promise<readonly AdditionalServiceDto[]> {
    const items = await this.repository.listActive();
    return items.map(({ code, label, description, unitPrice }) => ({ code, label, description, unitPrice }));
  }

  async createRequest(actor: { readonly tenantId: string; readonly userId: string }, body: unknown) {
    const { code, client_action_id } = parse(requestSchema, body);
    const result = await this.repository.submit({
      tenantId: actor.tenantId,
      userId: actor.userId,
      code,
      clientActionId: client_action_id,
    }).catch((error: unknown) => {
      logger.error({ err: error }, "additional service request persistence failed");
      throw new CoreSaasError(500, "INTERNAL_SERVER_ERROR", "unknown_error", "Unexpected error.");
    });
    switch (result.kind) {
      case "created":
      case "replayed":
        return result;
      case "unavailable":
        throw new CoreSaasError(404, "NOT_FOUND", "additional_service_not_found", "Additional service not found.");
      case "conflict":
        throw new CoreSaasError(409, "CONFLICT", "additional_service_request_conflict", "This request key was already used for another service.");
    }
  }

  async create(input: unknown): Promise<AdditionalServiceCatalogItem> {
    const item = await this.repository.create(parse(createSchema, input));
    if (!item) {
      throw new CoreSaasError(409, "CONFLICT", "additional_service_already_exists", "An additional service with this code already exists.");
    }
    return item;
  }

  async update(code: string, input: unknown): Promise<AdditionalServiceCatalogItem> {
    const item = await this.repository.update(parse(codeSchema, code), parse(patchSchema, input));
    if (!item) {
      throw new CoreSaasError(404, "NOT_FOUND", "additional_service_not_found", "Additional service not found.");
    }
    return item;
  }
}

function parse<Output, Input>(schema: z.ZodType<Output, z.ZodTypeDef, Input>, input: unknown): Output {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new CoreSaasError(400, "BAD_REQUEST", "invalid_additional_service", "Invalid additional service data.");
  }
  return result.data;
}

const memoryService = new AdditionalServiceService(new InMemoryAdditionalServiceRepository());

export async function createDefaultAdditionalServiceService(): Promise<AdditionalServiceService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return memoryService;
  const [{ prisma }, { PrismaAdditionalServiceRepository }] = await Promise.all([
    import("../../../database/prisma.js"),
    import("./additional-service-prisma.repository.js"),
  ]);
  return new AdditionalServiceService(new PrismaAdditionalServiceRepository(prisma, prisma));
}
