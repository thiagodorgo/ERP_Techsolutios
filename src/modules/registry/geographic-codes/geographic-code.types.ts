import type { Permission, Role } from "../../core-saas/permissions/catalog.js";

export type GeographicCodeActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export const GEOGRAPHIC_KINDS = ["MUNICIPIO", "UF"] as const;
export type GeographicKind = (typeof GEOGRAPHIC_KINDS)[number];

// B-LEG-M12-01 — catálogo geográfico. Linha global (tenantId null) = catálogo IBGE (leitura ampla,
// escrita só platform_admin); linha com tenantId = cidade atendida da organização (isAttended=true).
// `code` é o código IBGE (7 dígitos para município, 2 para UF); `version` é a versão do catálogo.
export type GeographicCode = {
  readonly id: string;
  readonly tenantId: string | null;
  readonly kind: GeographicKind;
  readonly code: string;
  readonly name: string;
  readonly uf?: string;
  readonly version: string;
  readonly isAttended: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListGeographicCodeInput = {
  readonly tenantId: string;
  readonly kind?: GeographicKind;
  readonly uf?: string;
  readonly attendedOnly?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListGeographicCodeResult = {
  readonly items: readonly GeographicCode[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateGeographicCodeInput = {
  readonly rlsTenantId: string;
  readonly tenantId: string | null;
  readonly kind: GeographicKind;
  readonly code: string;
  readonly name: string;
  readonly uf?: string;
  readonly version: string;
  readonly isAttended?: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateGeographicCodeInput = {
  readonly tenantId: string;
  readonly codeId: string;
  readonly name?: string;
  readonly uf?: string | null;
  readonly isAttended?: boolean;
  readonly updatedBy?: string;
};

export class GeographicCodeError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "GeographicCodeError";
  }
}