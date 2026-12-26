import { randomUUID } from "node:crypto";

import type { CreateFaqInput, FaqItem, ListFaqInput, ListFaqResult, UpdateFaqInput } from "./faq.types.js";

export interface FaqRepository {
  create(input: CreateFaqInput): Promise<FaqItem>;
  list(input: ListFaqInput): Promise<ListFaqResult>;
  findVisible(tenantId: string, faqId: string): Promise<FaqItem | undefined>;
  update(input: UpdateFaqInput): Promise<FaqItem | undefined>;
  withTopicWrite<T>(tenantId: string, owner: string | null, write: (repository: FaqTopicRepository) => Promise<T>): Promise<T>;
  reset?(): void;
}

export interface FaqTopicRepository extends Pick<FaqRepository, "create" | "findVisible" | "update"> {
  hasActiveTopic(owner: string | null, topic: string, exceptId?: string): Promise<boolean>;
}

type StoredFaq = {
  id: string;
  tenantId: string | null;
  topic: string;
  subject: string;
  answer: string;
  isActive: boolean;
  createdBy?: string;
  updatedBy?: string;
  createdAt: Date;
  updatedAt: Date;
};

export class InMemoryFaqRepository implements FaqRepository {
  private readonly items = new Map<string, StoredFaq>();
  private writes: Promise<unknown> = Promise.resolve();

  withTopicWrite<T>(_tenantId: string, _owner: string | null, write: (repository: FaqTopicRepository) => Promise<T>): Promise<T> {
    const operation = this.writes.then(() => write(this));
    this.writes = operation.catch(() => undefined);
    return operation;
  }

  async create(input: CreateFaqInput): Promise<FaqItem> {
    const now = new Date();
    const stored: StoredFaq = {
      id: randomUUID(),
      tenantId: input.tenantId,
      topic: input.topic,
      subject: input.subject,
      answer: input.answer,
      isActive: input.isActive ?? true,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(stored.id, stored);
    return this.toFaq(stored);
  }

  async hasActiveTopic(owner: string | null, topic: string, exceptId?: string): Promise<boolean> {
    return [...this.items.values()].some((item) =>
      item.tenantId === owner && item.isActive && item.topic === topic && item.id !== exceptId,
    );
  }

  async list(input: ListFaqInput): Promise<ListFaqResult> {
    const filtered = [...this.items.values()]
      .filter((item) => item.tenantId === null || item.tenantId === input.tenantId)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => input.topic === undefined || item.topic === input.topic)
      .filter((item) => matchesSearch(item, input.search))
      .sort((a, b) => a.topic.localeCompare(b.topic));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit).map((item) => this.toFaq(item)),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findVisible(tenantId: string, faqId: string): Promise<FaqItem | undefined> {
    const stored = this.items.get(faqId);
    if (!stored) return undefined;
    if (stored.tenantId !== null && stored.tenantId !== tenantId) return undefined;
    return this.toFaq(stored);
  }

  async update(input: UpdateFaqInput): Promise<FaqItem | undefined> {
    const current = this.items.get(input.faqId);
    if (!current) return undefined;
    if (current.tenantId !== null && current.tenantId !== input.tenantId) return undefined;

    const updated: StoredFaq = {
      ...current,
      topic: input.topic ?? current.topic,
      subject: input.subject ?? current.subject,
      answer: input.answer ?? current.answer,
      isActive: input.isActive ?? current.isActive,
      updatedBy: input.updatedBy,
      updatedAt: new Date(),
    };
    this.items.set(updated.id, updated);
    return this.toFaq(updated);
  }

  reset(): void {
    this.items.clear();
  }

  private toFaq(stored: StoredFaq): FaqItem {
    return {
      id: stored.id,
      tenantId: stored.tenantId,
      topic: stored.topic,
      subject: stored.subject,
      answer: stored.answer,
      isActive: stored.isActive,
      createdBy: stored.createdBy,
      updatedBy: stored.updatedBy,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }
}

function matchesSearch(item: StoredFaq, search: string | undefined): boolean {
  if (!search) return true;
  const needle = search.toLowerCase();
  return (
    item.topic.toLowerCase().includes(needle) ||
    item.subject.toLowerCase().includes(needle) ||
    item.answer.toLowerCase().includes(needle)
  );
}
