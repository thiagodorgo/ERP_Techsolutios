import { randomUUID } from "node:crypto";

import type {
  Customer,
  CustomerListSummary,
  CreateCustomerInput,
  ListCustomersInput,
  ListCustomersResult,
  UpdateCustomerInput,
} from "./customer.types.js";
import { CustomerError } from "./customer.types.js";
import { documentForms } from "./customer.validators.js";

export interface CustomerRepository {
  create(input: CreateCustomerInput): Promise<Customer>;
  list(input: ListCustomersInput): Promise<ListCustomersResult>;
  findById(tenantId: string, customerId: string): Promise<Customer | undefined>;
  // B-LEG-M04-01 — lookup DETERMINÍSTICO por documento no tenant, nas duas formas (só dígitos e pontuada).
  // Cadastro antigo pode ter as duas: a forma só com dígitos vem primeiro.
  findByDocument(tenantId: string, document: string): Promise<Customer[]>;
  update(input: UpdateCustomerInput): Promise<Customer | undefined>;
  reset?(): void;
}

export class InMemoryCustomerRepository implements CustomerRepository {
  private readonly customers = new Map<string, Customer>();

  async create(input: CreateCustomerInput): Promise<Customer> {
    if (input.document && this.hasDocument(input.tenantId, input.document)) {
      throw new CustomerError(409, "CUSTOMER_CONFLICT", "duplicate_document", "A customer with this document already exists.");
    }

    const now = new Date();
    const customer: Customer = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.customers.set(customer.id, customer);

    return customer;
  }

  async list(input: ListCustomersInput): Promise<ListCustomersResult> {
    const filtered = this.sortedCustomers()
      .filter((customer) => customer.tenantId === input.tenantId)
      .filter((customer) => !input.customerId || customer.id === input.customerId)
      .filter((customer) => input.isActive === undefined || customer.isActive === input.isActive)
      .filter((customer) => input.city === undefined || (customer.city || null) === input.city)
      .filter((customer) => input.state === undefined || (customer.state || null) === input.state)
      .filter((customer) => !input.withoutDocument || !customer.document)
      .filter((customer) => !input.withoutPhone || !customer.phone)
      .filter((customer) => matchesSearch(customer, input.search));

    if (input.sort) filtered.sort((left, right) => compareCustomers(left, right, input));
    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      ...(input.includeSummary ? { summary: summarizeCustomers(filtered) } : {}),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, customerId: string): Promise<Customer | undefined> {
    const customer = this.customers.get(customerId);
    return customer?.tenantId === tenantId ? customer : undefined;
  }

  async findByDocument(tenantId: string, document: string): Promise<Customer[]> {
    const forms = documentForms(document);
    return canonicalFirst(
      [...this.customers.values()].filter(
        (customer) => customer.tenantId === tenantId && customer.document !== undefined && forms.includes(customer.document),
      ),
      forms,
    );
  }

  async update(input: UpdateCustomerInput): Promise<Customer | undefined> {
    const current = await this.findById(input.tenantId, input.customerId);
    if (!current) return undefined;

    const updated: Customer = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.customers.set(updated.id, updated);

    return updated;
  }

  // B-LEG-M04-01 (A-02) — portas de journal da unidade de trabalho (mesmo contrato dos repositórios InMemory
  // do financeiro): snapshot/restore por tenant para o rollback desfazer SOMENTE o que a unidade escreveu.
  snapshotTenantForUow(tenantId: string): Customer[] {
    return [...this.customers.values()].filter((customer) => customer.tenantId === tenantId).map((customer) => ({ ...customer }));
  }

  restoreTenantForUow(tenantId: string, rows: readonly Customer[]): void {
    for (const [id, customer] of [...this.customers]) {
      if (customer.tenantId === tenantId) this.customers.delete(id);
    }
    for (const row of rows) this.customers.set(row.id, { ...row });
  }

  reset(): void {
    this.customers.clear();
  }

  private hasDocument(tenantId: string, document: string): boolean {
    return [...this.customers.values()].some(
      (customer) => customer.tenantId === tenantId && customer.document === document,
    );
  }

  private sortedCustomers(): Customer[] {
    return [...this.customers.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || left.id.localeCompare(right.id));
  }
}

export function canonicalFirst(customers: Customer[], forms: readonly string[]): Customer[] {
  return customers.sort((left, right) => Number(right.document === forms[0]) - Number(left.document === forms[0]));
}

function compareCustomers(left: Customer, right: Customer, input: ListCustomersInput): number {
  const dir = input.direction === "desc" ? -1 : 1;
  if (input.sort === "status") return dir * (Number(right.isActive) - Number(left.isActive));
  if (input.sort === "location") {
    return dir * ((left.city ?? "").localeCompare(right.city ?? "", "pt-BR") ||
      (left.state ?? "").localeCompare(right.state ?? "", "pt-BR"));
  }
  return dir * left.name.localeCompare(right.name, "pt-BR");
}

function summarizeCustomers(rows: readonly Customer[]): CustomerListSummary {
  let active = 0;
  let noDocument = 0;
  let noPhone = 0;
  const locations = new Map<string, CustomerListSummary["locations"][number]>();
  for (const row of rows) {
    active += Number(row.isActive);
    noDocument += Number(!row.document);
    noPhone += Number(!row.phone);
    const city = row.city || null;
    const state = row.state || null;
    if (!city && !state) continue;
    const key = JSON.stringify([city, state]);
    locations.set(key, { city, state, count: (locations.get(key)?.count ?? 0) + 1 });
  }
  return { active, inactive: rows.length - active, noDocument, noPhone, locations: [...locations.values()] };
}

function matchesSearch(customer: Customer, search: string | undefined): boolean {
  if (!search) return true;
  if (punctuationOnlySearch(search)) return false;
  const normalized = search.toLowerCase();
  if (customer.document && documentSearchDigits(search).some((digits) => customer.document?.includes(digits))) return true;

  return [customer.name, customer.document, customer.phone, customer.email, customer.city, customer.state]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

export function punctuationOnlySearch(search: string): boolean {
  return /^[./-]+$/.test(search);
}

// Busca digitada com pontuação também acha o documento gravado só com dígitos.
export function documentSearchDigits(search: string): string[] {
  if (!/^[0-9./-]+$/.test(search)) return [];
  const digits = search.replace(/\D/g, "");
  return digits && digits !== search ? [digits] : [];
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
