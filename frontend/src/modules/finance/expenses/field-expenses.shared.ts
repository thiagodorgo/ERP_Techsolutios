import type { FieldExpenseCategory } from "./field-expenses.service";

export const expenseTypeLabel: Record<FieldExpenseCategory, string> = {
  fuel: "Abastecimento", maintenance: "Manutenção", damage: "Dano", other: "Outros",
};

export const expenseTypeOf = (key: string): FieldExpenseCategory =>
  key === "fuel" || key === "maintenance" || key === "damage" ? key : "other";

export const formatExpenseMoney = (amount: number, currency: string) => new Intl.NumberFormat("pt-BR",
  /^[A-Z]{3}$/i.test(currency) ? { style: "currency", currency } : { minimumFractionDigits: 2 },
).format(amount);
