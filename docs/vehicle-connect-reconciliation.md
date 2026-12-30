# Conciliação da cobrança direta de veículos

A entrada recebe bytes e assinatura. A porta de verificação retorna a conta observada e o destino, a partir dos quais a caixa de entrada resolve o vínculo histórico. O aviso só recebe confirmação depois da gravação. O roteador recebe a porta por injeção e deve ser montado antes do parser JSON quando houver autorização de ativação.

O reprocessamento relê a cobrança na conta histórica, confere tentativa, moeda, bruto e referências e delega a quitação à unidade financeira existente. O lançamento de margem usa o recibo e o percentual da guia nessa mesma unidade. A taxa de processamento pertence à cobrança inteira. Em aplicação parcial ela fica na evidência da cobrança, sem rateio presumido.

A taxa de aplicação é observada à parte. O relatório só apresenta margem recebida quando a taxa líquida é comprovada pelo saldo disponível e confere com o livro. A recuperação usa cursor por empresa, ambiente e conta, atualizado na transação que guarda a página de avisos.

A reversão usa a proporção da guia congelada, deduz o que já foi devolvido e registra a identidade econômica. Valores somente retidos entram no histórico da devolução sem gerar margem. A contestação aberta reserva o saldo. A vitória solta a reserva e a perda registra a tarifa da empresa separadamente. Uma devolução de taxa pendente fica vinculada ao movimento e usa consulta de recuperação após resposta incerta.

## Lista de fechamento

- Etapa 9. Entrada persistente, reconsulta histórica, baixa e livro atômicos, evidência de taxa separada e recuperação paginada.
- Etapa 10. Estorno, reserva e encerramento de contestação, comprovação e fila de devolução da taxa e custo da empresa.
- Etapa 11. Relatório da plataforma e da empresa com margem Stripe separada dos pagamentos por fora.
- Provas sem banco pela fila e testes de integração PostgreSQL no GitHub.
