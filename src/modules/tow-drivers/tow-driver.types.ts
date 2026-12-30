import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { ReadableBranchResourceScope } from "../core-saas/access-scope/branch-resource-scope.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

export type TowDriverActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type TowDriver = {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId?: string;
  readonly supplierId?: string;
  readonly fullName?: string;
  readonly userId?: string;
  readonly usualVehicleId?: string;
  readonly yardId?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListTowDriverInput = {
  readonly tenantId: string;
  // B-LEG-M09-03a-v: ator da sessão; a lista aplica a visibilidade do prestador pai (462 §3).
  readonly actorUserId: string;
  readonly supplierId?: string;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
  // B-SEG-RECORTE-PATIO F10b — alcance efetivo e conjunto legível resolvidos no SERVIÇO (leitor injetado),
  // que o repositório aplica junto com a visibilidade do prestador e do pátio.
  readonly actorReach: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
};

export type ListTowDriverResult = {
  readonly items: readonly TowDriver[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateTowDriverInput = Omit<
  TowDriver,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
  // B-SEG-RECORTE-PATIO F10b — alcance efetivo do autor (portão de filial da escrita) e o conjunto legível
  // (a mutação M10b-create troca a escrita pelo conjunto legível; o portão usa o alcance de ESCRITA).
  readonly actorReach: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
};

export type UpdateTowDriverInput = Partial<
  Pick<
    TowDriver,
    | "fullName"
    | "supplierId"
    | "branchId"
    | "yardId"
    | "isActive"
    | "updatedBy"
  >
> & {
  // null = retirar o equipamento usual; ausente = não mexer (salvo troca de fornecedor, que solta o antigo).
  readonly usualVehicleId?: string | null;
  readonly tenantId: string;
  readonly driverId: string;
  // B-SEG-RECORTE-PATIO F10b — alcance efetivo do autor (portão de filial da escrita) e o conjunto legível
  // (a mutação M10b-update troca a escrita pelo conjunto legível; o portão usa o alcance de ESCRITA).
  readonly actorReach: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
};

export type LinkUserToTowDriverInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly supplierId: string;
  readonly fullName: string;
  readonly yardId: string;
  readonly usualVehicleId?: string;
  readonly createdBy: string;
  // B-SEG-RECORTE-PATIO F10b — alcance efetivo do autor (from-user nasce sem filial: só ORGANIZATION) e o conjunto
  // legível (a mutação M10b-from-user troca a escrita pelo conjunto legível; o portão usa o alcance de ESCRITA).
  readonly actorReach: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
};

export type TowDriverMeInfo = {
  readonly id: string;
  readonly supplierId?: string;
  readonly fullName?: string;
  readonly usualVehicleId?: string;
};

export class TowDriverError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "TowDriverError";
  }
}
