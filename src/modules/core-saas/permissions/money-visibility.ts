// Dinheiro que NÃO é débito do veículo: valor declarado e venda em leilão (lance, custo, divisão, saldo do antigo dono).
// Esta é a ÚNICA decisão desse tipo no servidor: quem a chama não compara permissão por conta própria.
// Quem só vê débito (`charging:read`, como o Operador de pátio) não vê isto: precisa também cuidar de dinheiro.
// Receber no balcão (`charging:settle`) sozinho não basta: o Operador do escritório e o Financeiro recebem o débito, e o
// caixa não abre a eles o valor declarado nem a venda. Junto de quem conduz o processo (`impound:transition`), continua.
const MONEY_KEYS = ["charging:create", "audit:read"] as const;
const SALE_RECEIVER_KEYS = ["charging:settle", "impound:transition"] as const;

export function canReadNonDebtMoney(permissions: readonly string[]): boolean {
  return permissions.includes("charging:read") && (MONEY_KEYS.some((key) => permissions.includes(key))
    || SALE_RECEIVER_KEYS.every((key) => permissions.includes(key))); // NON_DEBT_MONEY
}

// O dinheiro na gaveta é de quem recebe: quem opera o caixa precisa do esperado para fechar.
export function canReadCashDrawer(permissions: readonly string[]): boolean {
  return canReadNonDebtMoney(permissions) || (permissions.includes("charging:read") && permissions.includes("charging:settle"));
}
