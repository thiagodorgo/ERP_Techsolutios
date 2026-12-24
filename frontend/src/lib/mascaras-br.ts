// Escrita de leitura do CPF, do CNPJ e do telefone. Funções puras: não buscam dado nenhum.

export function normalizeDigits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

export function formatDocumentBr(value: string | null | undefined): string {
  const digits = normalizeDigits(value);
  if (digits.length === 14) return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  if (digits.length === 11) return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  return value ?? "";
}

export function formatPhoneBr(value: string | null | undefined): string {
  const digits = normalizeDigits(value);
  if (digits.length === 10) return digits.replace(/^(\d{2})(\d{4})(\d{4})$/, "($1) $2-$3");
  if (digits.length === 11) return digits.replace(/^(\d{2})(\d{5})(\d{4})$/, "($1) $2-$3");
  return value ?? "";
}
