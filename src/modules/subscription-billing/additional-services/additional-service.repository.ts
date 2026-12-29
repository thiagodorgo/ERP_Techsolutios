import { randomUUID } from "node:crypto";

import type {
  AdditionalServiceCatalogItem, AdditionalServicePatch, AdditionalServiceRequest,
  AdditionalServiceRequestInput, AdditionalServiceRequestResult,
} from "./additional-service.types.js";

export interface AdditionalServiceRepository {
  listAll(): Promise<readonly AdditionalServiceCatalogItem[]>;
  listActive(): Promise<readonly AdditionalServiceCatalogItem[]>;
  create(item: AdditionalServiceCatalogItem): Promise<AdditionalServiceCatalogItem | null>;
  update(code: string, patch: AdditionalServicePatch): Promise<AdditionalServiceCatalogItem | null>;
  submit(input: AdditionalServiceRequestInput): Promise<AdditionalServiceRequestResult>;
}

export class InMemoryAdditionalServiceRepository implements AdditionalServiceRepository {
  private readonly items = new Map<string, AdditionalServiceCatalogItem>();
  private readonly requests = new Map<string, AdditionalServiceRequest>();

  async submit(input: AdditionalServiceRequestInput): Promise<AdditionalServiceRequestResult> {
    const key = JSON.stringify([input.tenantId, input.userId, input.clientActionId]);
    const existing = this.requests.get(key);
    if (existing) {
      return existing.code === input.code ? { kind: "replayed", request: existing } : { kind: "conflict" };
    }
    const item = this.items.get(input.code);
    if (!item?.active) return { kind: "unavailable" };

    const { code, label, unitPrice } = item;
    const request = { id: randomUUID(), code, label, unitPrice, createdAt: new Date().toISOString() };
    this.requests.set(key, request);
    return { kind: "created", request };
  }

  async listAll(): Promise<readonly AdditionalServiceCatalogItem[]> {
    return [...this.items.values()].sort((left, right) => left.code.localeCompare(right.code));
  }

  async listActive(): Promise<readonly AdditionalServiceCatalogItem[]> {
    return (await this.listAll()).filter((item) => item.active);
  }

  async create(item: AdditionalServiceCatalogItem): Promise<AdditionalServiceCatalogItem | null> {
    if (this.items.has(item.code)) return null;
    this.items.set(item.code, item);
    return item;
  }

  async update(code: string, patch: AdditionalServicePatch): Promise<AdditionalServiceCatalogItem | null> {
    const existing = this.items.get(code);
    if (!existing) return null;
    const item = { ...existing, ...patch };
    this.items.set(code, item);
    return item;
  }
}
