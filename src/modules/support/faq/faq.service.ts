import { assertCreationRequirements } from "../../creation-requirements/creation-requirements.js";
import { env } from "../../../config/env.js";
import { isPlatformRole } from "../../core-saas/permissions/catalog.js";
import { InMemoryFaqRepository, type FaqRepository } from "./faq.repository.js";
import type {
  CreateFaqInput,
  FaqActorContext,
  FaqItem,
  ListFaqInput,
  ListFaqResult,
  UpdateFaqInput,
} from "./faq.types.js";
import { FaqError } from "./faq.types.js";
import {
  parseAnswer,
  parseLimit,
  parseOffset,
  parseOptionalAnswer,
  parseOptionalSearch,
  parseOptionalSubject,
  parseOptionalTopic,
  parseRequiredUuid,
  parseSubject,
  parseTopic,
  readIsGlobal,
  readOptionalBoolean,
} from "./faq.validators.js";

type RawRecord = Record<string, unknown>;

export class FaqService {
  constructor(private readonly repository: FaqRepository) {}

  async list(actor: FaqActorContext, query: RawRecord): Promise<ListFaqResult> {
    const input: ListFaqInput = {
      tenantId: actor.tenantId,
      search: parseOptionalSearch(query.search),
      topic: parseOptionalTopic(query.topic),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    if (readOptionalBoolean(query.duplicate_topics ?? query.duplicateTopics)) {
      const all: FaqItem[] = [];
      let offset = 0;
      for (;;) {
        const page = await this.repository.list({ tenantId: actor.tenantId, isActive: true, limit: 100, offset });
        all.push(...page.items);
        offset += page.items.length;
        if (!page.items.length || offset >= page.total) break;
      }
      const counts = new Map<string, number>();
      const key = (item: FaqItem) => JSON.stringify([item.tenantId, item.topic]);
      for (const item of all) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
      const search = input.search?.toLocaleLowerCase();
      const duplicates = all.filter(item => (counts.get(key(item)) ?? 0) > 1)
        .filter(item => input.topic === undefined || item.topic === input.topic)
        .filter(item => !search || [item.topic, item.subject, item.answer].some(value => value.toLocaleLowerCase().includes(search)));
      return { items: duplicates.slice(input.offset, input.offset + input.limit), total: duplicates.length, limit: input.limit, offset: input.offset };
    }
    return this.repository.list(input);
  }

  async create(actor: FaqActorContext, body: RawRecord): Promise<FaqItem> {
    const isGlobal = readIsGlobal(body.is_global ?? body.isGlobal);
    if (isGlobal && !actor.roles.some((role) => isPlatformRole(role))) {
      throw new FaqError(403, "FAQ_FORBIDDEN", "global_requires_platform", "Only platform administrators can create global FAQ items.");
    }

    const input: CreateFaqInput = {
      tenantId: isGlobal ? null : actor.tenantId,
      topic: parseTopic(body.topic),
      subject: parseSubject(body.subject),
      answer: parseAnswer(body.answer),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    assertCreationRequirements("faqItem", input);
    return this.writeTopic(actor.tenantId, input.tenantId, async (repository) => {
      if (input.isActive) await this.assertTopicAvailable(repository, actor.tenantId, input.tenantId, input.topic);
      return repository.create(input);
    });
  }

  async get(actor: FaqActorContext, faqId: string): Promise<FaqItem> {
    const item = await this.repository.findVisible(actor.tenantId, parseRequiredUuid(faqId, "faqId"));
    if (!item) {
      throw new FaqError(404, "FAQ_NOT_FOUND", "not_found", "FAQ item was not found.");
    }
    return item;
  }

  async update(actor: FaqActorContext, faqId: string, body: RawRecord): Promise<FaqItem> {
    const item = await this.get(actor, faqId);
    if (item.tenantId === null && !actor.roles.some((role) => isPlatformRole(role))) {
      throw new FaqError(403, "FAQ_FORBIDDEN", "global_requires_platform", "Only platform administrators can update global FAQ items.");
    }

    const input: UpdateFaqInput = {
      faqId: item.id,
      tenantId: actor.tenantId,
      topic: parseOptionalTopic(body.topic),
      subject: parseOptionalSubject(body.subject),
      answer: parseOptionalAnswer(body.answer),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    return this.writeTopic(actor.tenantId, item.tenantId, async (repository) => {
      const current = await repository.findVisible(actor.tenantId, item.id);
      if (!current) throw new FaqError(404, "FAQ_NOT_FOUND", "not_found", "FAQ item was not found.");
      const topic = input.topic ?? current.topic;
      if ((input.isActive ?? current.isActive) && (!current.isActive || topic !== current.topic)) {
        await this.assertTopicAvailable(repository, actor.tenantId, current.tenantId, topic, current.id);
      }
      const updated = await repository.update(input);
      if (!updated) throw new FaqError(404, "FAQ_NOT_FOUND", "not_found", "FAQ item was not found.");
      return updated;
    });
  }

  private async writeTopic<T>(tenantId: string, owner: string | null, write: (repository: FaqRepository) => Promise<T>): Promise<T> {
    try {
      return await (this.repository.withTopicWrite?.(tenantId, owner, write) ?? write(this.repository));
    } catch (error) {
      this.mapTopicConflict(error);
    }
  }

  private async assertTopicAvailable(repository: FaqRepository, visibleTenant: string, owner: string | null, topic: string, exceptId?: string): Promise<void> {
    let offset = 0;
    for (;;) {
      const page = await repository.list({ tenantId: visibleTenant, topic, isActive: true, limit: 100, offset });
      if (page.items.some(item => item.tenantId === owner && item.topic === topic && item.id !== exceptId)) {
        throw new FaqError(409, "FAQ_CONFLICT", "faq_topic_exists", "Já existe FAQ ativo com este tópico.");
      }
      offset += page.items.length;
      if (!page.items.length || offset >= page.total) return;
    }
  }
  private mapTopicConflict(error: unknown): never {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") throw new FaqError(409, "FAQ_CONFLICT", "faq_topic_exists", "Já existe FAQ ativo com este tópico.");
    throw error;
  }
}

const memoryRepository = new InMemoryFaqRepository();
let defaultServicePromise: Promise<FaqService> | undefined;

export function createMemoryFaqService(): FaqService {
  return new FaqService(memoryRepository);
}

export function getMemoryFaqRepositoryForTests(): InMemoryFaqRepository {
  return memoryRepository;
}

export async function createDefaultFaqService(): Promise<FaqService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFaqService();
  }
  defaultServicePromise ??= createPrismaFaqService();
  return defaultServicePromise;
}

export function resetFaqRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFaqService(): Promise<FaqService> {
  const { createPrismaFaqRepository } = await import("./faq-prisma.repository.js");
  const repository = await createPrismaFaqRepository();
  return new FaqService(repository);
}
