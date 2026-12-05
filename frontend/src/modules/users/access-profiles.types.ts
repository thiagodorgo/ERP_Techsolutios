// B-LEG-M11-06b — tipos da tela Perfis de acesso (catálogo fixo, só leitura).

import type { RoleDefinition } from "./users.types";

export type ProfileKind = "principal" | "complement" | "standard" | "platform";

export type EnrichedRole = {
  readonly role: string;
  readonly label: string;
  readonly kind: ProfileKind;
  readonly permissions: readonly string[];
};

export type ProfilesTab = "todos" | "principais" | "complementos" | "gerais";

export type ProfileFilter = "todos" | "em-uso" | "sem-ninguem" | "amplo" | "ajuste" | "pend";

export type ProfilesView = "painel" | "matriz" | "comparar" | "antigo";

export type ProfilesData = {
  readonly roles: readonly EnrichedRole[];
  readonly source: "api" | "mock" | "fallback" | "forbidden";
  readonly forbidden?: boolean;
};

// Matriz: tela → ação → perfis que podem
export type ScreenMatrix = {
  readonly screen: string;
  readonly label: string;
  readonly actions: readonly string[];
  readonly roleMap: Record<string, readonly string[]>;
};

export type ProfilesState = "dados" | "carregando" | "vazio" | "erro" | "sem-permissao" | "desatualizado";
