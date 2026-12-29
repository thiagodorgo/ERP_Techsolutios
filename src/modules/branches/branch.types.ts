import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type BranchActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export const BRANCH_KINDS = ["FILIAL", "SETOR", "UOP"] as const;
export type BranchKind = (typeof BRANCH_KINDS)[number];
export const LETTERHEAD_GEOMETRIES = ["letterhead_70x70_120x70", "letterhead_270x99"] as const;
export type LetterheadGeometry = (typeof LETTERHEAD_GEOMETRIES)[number];
// B-LEG-IMPRESSOS-F2d (P-F2-1 = A) — modelo do termo de liberação por emitente. Fonte única da lista: o pátio, o
// termo e o importador do legado importam daqui; o banco repete a lista no CHECK de `branches` e de `yards`.
export const TERM_TEMPLATES = ["DEFAULT", "PRF"] as const;
export type TermTemplate = (typeof TERM_TEMPLATES)[number];

// Ω2-b — Filial (cadastro). O model Branch pré-existe (migration 20260608000000) e NÃO tem
// is_active/created_by/updated_by: desativação lógica = status "inactive" (sem delete físico).
// B-LEG-M12-11 — dados cadastrais da empresa legada (= filial, D-M02-7). Todos opcionais/nulos;
// nenhum segredo ou referência de storage em coluna de acesso público.
// B-LEG-M12-11b — entram CNPJ (14 dígitos, DV validado no servidor) e o e-mail da empresa; o logo
// vive no storage único de anexos (entity_type 'branch') e a filial guarda só `logoAttachmentId`.
export type BranchCompanyFields = {
  readonly cnpj: string | null;
  readonly tradeName: string | null;
  readonly stateRegistration: string | null;
  readonly phone: string | null;
  readonly companyEmail: string | null;
  readonly postalCode: string | null;
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly cityIbge: string | null;
  readonly state: string | null;
  readonly contactName: string | null;
  readonly contactEmail: string | null;
  readonly contactPhone: string | null;
  readonly accountantName: string | null;
  readonly accountantEmail: string | null;
  readonly accountantPhone: string | null;
};

export type BranchCompanyInput = { [K in keyof BranchCompanyFields]?: string | null };

export type Branch = {
  readonly receitaStatus?: string | null;
  readonly receitaStatusDate?: Date | null;
  readonly receitaCheckedAt?: Date | null;
  readonly id: string;
  readonly tenantId: string;
  readonly parentBranchId?: string;
  readonly yardId?: string;
  readonly name: string;
  readonly code: string;
  readonly kind: BranchKind;
  readonly status: string;
  readonly letterheadGeometry: LetterheadGeometry | null;
  readonly termTemplate: TermTemplate;
  /** B-LEG-M12-11b — id do anexo (entity_type 'branch') com o logo; gerenciado SÓ pelas rotas de logo. */
  readonly logoAttachmentId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
} & BranchCompanyFields;

export type ListBranchInput = {
  readonly tenantId: string;
  readonly status?: string;
  readonly search?: string;
  readonly kind?: BranchKind;
  readonly parentBranchId?: string;
  readonly yardId?: string;
  /** Recorte de leitura (PP-SEG-FILIAL-RECURSO): só filiais alcançadas + o que pende delas. Ausente/org-wide = sem recorte. */
  readonly scope?: { readonly organizationWide: boolean; readonly branchIds: readonly string[] };
  readonly limit: number;
  readonly offset: number;
};

export type ListBranchResult = {
  readonly items: readonly Branch[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

// O logo nunca nasce com a filial: `logoAttachmentId` fica fora da criação (as rotas de logo o gerenciam).
export type CreateBranchInput = Omit<Branch, "id" | "createdAt" | "updatedAt" | "logoAttachmentId" | "letterheadGeometry" | "termTemplate"> & {
  readonly letterheadGeometry?: LetterheadGeometry | null;
  readonly termTemplate?: TermTemplate;
  readonly receitaLookupId?: string;
};

export type UpdateBranchInput = Partial<Pick<Branch, "name" | "code" | "kind" | "status">> & BranchCompanyInput & {
  readonly tenantId: string;
  readonly branchId: string;
  readonly parentBranchId?: string | null;
  readonly yardId?: string | null;
  readonly letterheadGeometry?: LetterheadGeometry | null;
  readonly termTemplate?: TermTemplate;
  readonly receitaLookupId?: string;
  /** INTERNO (rotas de logo): o PATCH público não aceita este campo — ele não vem do body. */
  readonly logoAttachmentId?: string | null;
};

export class BranchError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "BranchError";
  }
}
