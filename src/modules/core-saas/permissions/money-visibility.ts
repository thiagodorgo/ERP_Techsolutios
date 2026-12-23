// Dinheiro que NÃO é débito do veículo (valor declarado do veículo; depois, o dinheiro da venda em leilão).
// Esta é a ÚNICA decisão desse tipo no servidor: quem a chama não compara permissão por conta própria.
// Hoje devolve quem tem charging:read; o bloco B-OPERADOR-VE-DEBITOS-LIBERACAO muda a regra AQUI, sem mexer em quem chama.
export function canReadNonDebtMoney(permissions: readonly string[]): boolean {
  return permissions.includes("charging:read"); // NON_DEBT_MONEY
}
