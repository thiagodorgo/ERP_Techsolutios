// Pessoa nova só nasce com documento (ou o motivo da falta) e um contato; quem é notificado leva endereço.
// Dados sintéticos para os arranjos de teste; e-mail único para não criar sinal de duplicidade.
let n = 0;

export function contatoEmail() {
  n += 1;
  return { kind: "EMAIL", source: "operator", email: `pessoa-${n}@example.invalid` };
}

export function contatosDoProprietario() {
  return [
    contatoEmail(),
    { kind: "ADDRESS", source: "operator", street: "Rua Sintética", number: "1", city: "Cidade", state: "SP", postal_code: "01001000", ibge_code: "3550308" },
  ];
}
