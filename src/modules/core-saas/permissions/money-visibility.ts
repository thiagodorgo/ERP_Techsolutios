// Dinheiro que NÃO é débito do veículo: valor declarado e venda em leilão (lance, custo, divisão, saldo do antigo dono).
// Esta é a ÚNICA decisão desse tipo no servidor: quem a chama não compara permissão por conta própria.
// Quem só vê débito (`charging:read`, como o Operador de pátio) não vê isto: precisa também cuidar de dinheiro.
const MONEY_KEYS = ["charging:settle", "charging:create", "audit:read"] as const;

export function canReadNonDebtMoney(permissions: readonly string[]): boolean {
  return permissions.includes("charging:read") && MONEY_KEYS.some((key) => permissions.includes(key)); // NON_DEBT_MONEY
}
