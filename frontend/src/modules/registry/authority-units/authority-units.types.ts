export type AuthorityUnitKind = "ORGAO" | "DELEGACIA" | "UOP" | "SETOR";

export type AuthorityUnitItem = {
  readonly id: string;
  readonly kind: AuthorityUnitKind;
  readonly name: string;
  readonly parentUnitId: string | null;
  readonly defaultYardId: string | null;
  readonly isActive: boolean;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
};

/** A unidade com o lugar dela na árvore: `depth` 0 é o topo; `path` vai do topo até a unidade superior. */
export type AuthorityUnitNode = AuthorityUnitItem & {
  readonly depth: number;
  readonly order: number;
  readonly path: readonly string[];
  readonly childIds: readonly string[];
};

/** Pátio da organização visto da unidade: `selected` diz se está vinculado a ela. */
export type UnitYardItem = {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly selected: boolean;
};

export type UnitYards = {
  readonly defaultYardId: string | null;
  readonly items: readonly UnitYardItem[];
};

export type AuthorityUnitDraft = {
  readonly kind: AuthorityUnitKind;
  readonly name: string;
  readonly parentUnitId: string | null;
  readonly defaultYardId: string;
};

export type RegistryApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};
