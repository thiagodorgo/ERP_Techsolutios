import type { Branch, ListBranchResult } from "./branch.types.js";

export function toBranchDto(branch: Branch) {
  return {
    id: branch.id,
    name: branch.name,
    code: branch.code,
    kind: branch.kind,
    parentBranchId: branch.parentBranchId ?? null,
    yardId: branch.yardId ?? null,
    status: branch.status,
    tradeName: branch.tradeName,
    stateRegistration: branch.stateRegistration,
    phone: branch.phone,
    postalCode: branch.postalCode,
    street: branch.street,
    number: branch.number,
    complement: branch.complement,
    district: branch.district,
    city: branch.city,
    cityIbge: branch.cityIbge,
    state: branch.state,
    contactName: branch.contactName,
    contactEmail: branch.contactEmail,
    contactPhone: branch.contactPhone,
    accountantName: branch.accountantName,
    accountantEmail: branch.accountantEmail,
    accountantPhone: branch.accountantPhone,
    createdAt: branch.createdAt.toISOString(),
    updatedAt: branch.updatedAt.toISOString(),
  };
}

export function toBranchListDto(result: ListBranchResult) {
  return {
    items: result.items.map((branch) => ({
      id: branch.id,
      name: branch.name,
      code: branch.code,
      kind: branch.kind,
      parentBranchId: branch.parentBranchId ?? null,
      yardId: branch.yardId ?? null,
      status: branch.status,
      tradeName: branch.tradeName,
      stateRegistration: branch.stateRegistration,
      phone: branch.phone,
      postalCode: branch.postalCode,
      street: branch.street,
      number: branch.number,
      complement: branch.complement,
      district: branch.district,
      city: branch.city,
      cityIbge: branch.cityIbge,
      state: branch.state,
      contactName: branch.contactName,
      contactEmail: branch.contactEmail,
      contactPhone: branch.contactPhone,
      accountantName: branch.accountantName,
      accountantEmail: branch.accountantEmail,
      accountantPhone: branch.accountantPhone,
      createdAt: branch.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}
