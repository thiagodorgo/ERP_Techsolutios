import type { AdditionalServiceCatalogItem, AdditionalServicePatch } from "./additional-service.types.js";

export interface AdditionalServiceRepository {
  listAll(): Promise<readonly AdditionalServiceCatalogItem[]>;
  listActive(): Promise<readonly AdditionalServiceCatalogItem[]>;
  create(item: AdditionalServiceCatalogItem): Promise<AdditionalServiceCatalogItem | null>;
  update(code: string, patch: AdditionalServicePatch): Promise<AdditionalServiceCatalogItem | null>;
}

export class InMemoryAdditionalServiceRepository implements AdditionalServiceRepository {
  private readonly items = new Map<string, AdditionalServiceCatalogItem>();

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
