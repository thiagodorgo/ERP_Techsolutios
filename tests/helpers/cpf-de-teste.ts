// CPF válido (dígitos verificadores) e diferente a cada chamada. O CPF é único por organização
// (`users_tenant_id_document_key_key`): duas pessoas da mesma organização de teste não podem repetir o mesmo.
let sequencia = 0;

export function cpfDeTeste(): string {
  sequencia += 1;
  const base = String(200_000_000 + sequencia);
  const digito = (digitos: string): number => {
    const soma = [...digitos].reduce((total, valor, indice) => total + Number(valor) * (digitos.length + 1 - indice), 0);
    return ((soma * 10) % 11) % 10;
  };
  const primeiro = digito(base);
  return `${base}${primeiro}${digito(`${base}${primeiro}`)}`;
}
