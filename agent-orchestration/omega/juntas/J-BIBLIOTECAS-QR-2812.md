# J-BIBLIOTECAS-QR-2812 · bibliotecas de QR (dependência nova)

- **Data:** 28/12/2026.
- **Objeto:** `qrcode.react` 4.2.0 (tela do segundo fator, web) e `mobile_scanner` 7.5.1 (leitura da etiqueta no app de campo, Android e iOS).
- **Composição:** 3 cadeiras independentes, por decisão do dono para as juntas do projeto. Nenhuma escreveu nem planejou as telas.
- **Resultado:** 3 a 3 a favor das duas.

| Cadeira | qrcode.react 4.2.0 | mobile_scanner 7.5.1 |
|---|---|---|
| 1 · segurança e origem | APROVA | APROVA |
| 2 | APROVA | APROVA |
| 3 | APROVA | APROVA |

## Condições
1. Versão exata, sem faixa, com o pacote vindo do registro oficial.
2. `qrcode.react`: nenhuma imagem externa dentro do código; o segredo do segundo fator é desenhado no próprio navegador e não vai a serviço externo.
3. `mobile_scanner`: só Android e iOS. No navegador a biblioteca busca código de terceiros, então ela não entra no app da autoridade para navegador. A leitura fica embarcada no aparelho e não devolve imagem.
4. Manter os avisos de licença das duas.

## Não medido
Leitura por aparelho real, no segundo fator e na etiqueta, e a árvore completa de dependências nativas do leitor.
