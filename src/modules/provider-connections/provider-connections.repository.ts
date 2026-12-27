export interface ProviderConnection {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: "payment" | "invoice";
  readonly provider: string;
  readonly environment: "sandbox" | "production";
  readonly label: string;
  readonly status: "draft" | "active" | "retired";
}

export interface ProviderConnectionRepository {
  create(connection: ProviderConnection): Promise<void>;
  find(tenantId: string, id: string): Promise<ProviderConnection | null>;
  list(tenantId: string): Promise<ProviderConnection[]>;
}

export class MemoryProviderConnectionRepository implements ProviderConnectionRepository {
  private readonly rows: ProviderConnection[] = [];
  async create(connection: ProviderConnection): Promise<void> {
    if (this.rows.some((row) => row.id === connection.id)) throw new Error("duplicate_connection");
    this.rows.push({ ...connection });
  }
  async find(tenantId: string, id: string): Promise<ProviderConnection | null> {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.id === id);
    return row ? { ...row } : null;
  }
  async list(tenantId: string): Promise<ProviderConnection[]> {
    return this.rows.filter((row) => row.tenantId === tenantId).map((row) => ({ ...row }));
  }
}
