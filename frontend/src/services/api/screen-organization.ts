// A organização que ESTA tela mostra, para o cliente comum mandar em cada pedido (`X-Screen-Organization`). Não é a guardada no
// navegador: aquela é comum a todas as abas. Quem atualiza é o `TenantProvider`. O servidor só a usa para RECUSAR gravação
// de tela de outra organização; quem escolhe a organização continua sendo a sessão.
let current: string | null = null;

export function setScreenOrganization(organizationId: string | null): void {
  current = organizationId;
}

export function screenOrganization(): string | null {
  return current;
}
