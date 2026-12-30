// B-LEG-M11-06b — tipos da tela Perfis de acesso (catálogo fixo, só leitura).

import type { RoleUsage } from "./users.types";

export type ProfileKind = "principal" | "complement" | "standard" | "platform";

export type EnrichedRole = {
  readonly role: string;
  readonly label: string;
  readonly kind: ProfileKind;
  readonly permissions: readonly string[];
  readonly userCount?: number;
  readonly adjustedUserCount?: number;
};

export type ProfilesTab = "todos" | "principais" | "complementos" | "gerais";

export type ProfileFilter = "todos" | "amplo" | "em-uso" | "sem-ninguem" | "ajustes" | "legado-sem-par";

export type ProfilesView = "painel" | "matriz" | "comparar" | "antigo";

export type ProfilesData = {
  readonly roles: readonly EnrichedRole[];
  readonly usage?: RoleUsage;
  readonly source: "api" | "mock" | "fallback" | "forbidden";
  readonly forbidden?: boolean;
};

// Matriz: tela → perfis que têm ao menos uma das ações daquela tela.
export type ScreenMatrix = {
  readonly screen: string;
  readonly label: string;
  readonly actions: readonly string[];
  readonly roleMap: Record<string, readonly string[]>;
};

// Uma área de negócio com as ações do perfil: as que têm nome em português aparecem; as outras viram contagem.
export type PermissionArea = {
  readonly area: string;
  readonly labeled: readonly string[];
  readonly unlabeledCount: number;
  readonly total: number;
};
