// F20 (gestor do grupo) — a frase de cada recusa do servidor ao criar um grupo, trocar o gestor ou abrir organização com
// grupo novo. Um lugar só, para as três janelas dizerem a mesma coisa. Motivo fora da lista → `null`, e a janela usa a
// própria frase geral (nunca o código técnico).

const SENTENCES: Readonly<Record<string, string>> = {
  first_organization_required: "Escolha a primeira organização do grupo.",
  invalid_tenant_ids: "Escolha a primeira organização do grupo.",
  first_account_required: "Informe o nome e o e-mail do primeiro administrador da organização.",
  group_without_account: "A primeira organização ainda não tem nenhuma conta. Crie o administrador dela primeiro.",
  first_account_inactive: "A primeira conta desta organização está inativa. Reative a conta ou escolha outra organização.",
  first_account_not_admin: "A primeira conta desta organização não é de administrador. Escolha outra organização.",
  platform_organization: "A organização da plataforma não entra em grupo.",
  tenant_in_another_group: "Esta organização já está em outro grupo. Uma organização fica em um grupo só.",
  tenant_not_found: "Esta organização não existe mais. Escolha outra.",
  too_many_members: "O grupo passaria de 500 organizações.",
  name_invalid: "Digite um nome de 1 a 120 caracteres.",
  group_name_exists: "Já existe um grupo com esse nome.",
  group_not_found: "O grupo não existe mais.",
  membership_conflict: "Outra pessoa mudou o grupo desta organização agora. Confira e tente de novo.",
  platform_permission_required: "Seu perfil não pode criar grupo nem escolher o gestor dele.",
  sem_permissao: "Seu perfil não pode criar grupo nem escolher o gestor dele.",
  platform_actor_required: "Sua sessão não foi reconhecida. Entre de novo e repita.",
  platform_organization_missing: "O cadastro da plataforma está incompleto, e por isso o gestor não pôde ser definido. Avise o suporte.",
  invalid_group_manager_body: "Confira a organização, a pessoa e o motivo.",
  already_group_manager: "Esta pessoa já é quem gere o grupo. Escolha outra.",
  group_manager_origin_invalid: "Esta pessoa não pode gerir o grupo: precisa ser administradora da organização inteira, com a conta ativa e a organização no grupo hoje.",
  group_manager_origin_ambiguous: "O grupo está com mais de um gestor registrado. Avise o suporte antes de trocar.",
};

export function groupRefusal(reason: string | undefined): string | null {
  return reason !== undefined && Object.hasOwn(SENTENCES, reason) ? SENTENCES[reason]! : null;
}
