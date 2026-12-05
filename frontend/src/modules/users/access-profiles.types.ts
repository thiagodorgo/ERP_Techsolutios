// B-LEG-M11-06b — tipos da tela Perfis de acesso (catálogo fixo, só leitura).

export type ProfileKind = "principal" | "complement" | "standard" | "platform";

export type EnrichedRole = {
  readonly role: string;
  readonly label: string;
  readonly kind: ProfileKind;
  readonly permissions: readonly string[];
};

export type ProfilesTab = "todos" | "principais" | "complementos" | "gerais";

// Só os filtros que a tela cumpre com o dado que o servidor devolve. "Em uso", "sem ninguém", "com ajuste individual"
// e "do sistema antigo sem par" dependem de leituras que ainda não existem (pendências do bloco).
export type ProfileFilter = "todos" | "amplo";

export type ProfilesView = "painel" | "matriz" | "comparar" | "antigo";

export type ProfilesData = {
  readonly roles: readonly EnrichedRole[];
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
