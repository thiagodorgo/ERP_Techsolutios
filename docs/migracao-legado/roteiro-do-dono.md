# Roteiro do dono para a virada

Este roteiro diz, em ordem, o que a equipe roda, quanto demora e o que só você decide.
Nada daqui toca a produção: tudo roda numa cópia, em banco desta máquina, e o ensaio seco é o padrão.
Os tempos marcados com "medir" só existem depois do primeiro ensaio com os dados reais. Até lá, ninguém tem esse número.

## O que você decide

| Momento | Decisão sua | Sem ela |
|---|---|---|
| Antes do ensaio 1 | Liberar a cópia dos dados reais para a máquina do ensaio | O ensaio só roda com dado fictício |
| Depois da conferência | Aceitar ou não cada diferença de dinheiro, com motivo e prazo | A abertura fica bloqueada |
| Depois do ensaio 2 | Marcar o dia e a hora da virada | Nada é preparado |
| No dia, antes de parar o sistema antigo | Dar o "pode" para congelar | O sistema antigo continua valendo |
| No dia, depois do voto da junta | Dar a ordem de abertura | O ERP continua fechado para escrita |
| Nos cinco dias úteis seguintes | Dizer quem responde por cada pendência, e até quando | O dia fica sem recibo |
| No fim da semana | Confirmar por escrito o encerramento | O lote continua em acompanhamento |

## Passo a passo

| # | O que a equipe roda | Para que serve | Quanto demora |
|---|---|---|---|
| 1 | Preparar e congelar, primeiro a seco | Mostra se a organização pode entrar na virada | Minutos, mais a espera do trabalho em andamento |
| 2 | Ensaio integral 1 | Carrega, repete a carga, confere, restaura e testa as voltas | Medir no primeiro ensaio |
| 3 | Conferência financeira | Mostra cada diferença numa linha, com motivo | Minutos, depois que a evidência estiver pronta |
| 4 | Ensaio integral 2 e comparação | Prova que o primeiro não foi sorte | Parecido com o ensaio 1 |
| 5 | Ensaio seco da abertura | Confere todos os portões sem abrir | Minutos |
| 6 | Virada, no dia marcado | Congela, carrega, confere e abre | O tempo do ensaio 2, com folga |
| 7 | Medida diária por cinco dias úteis | Pagamentos, repasses, notas, fotos e filas | Minutos por dia |
| 8 | Conferência da semana | Diz o que ainda falta para encerrar | Segundos |

## Como ler os resultados

- **Aviso `return` na conferência.** Diz que parte a volta depois de abrir não consegue conferir de novo. Se o portão
  recusar por isso, a evidência precisa ser refeita no formato indicado. Se for só aviso, a carga foi
  feita sem guardar o resumo daquela parte (fotos, por exemplo): a abertura é possível, mas a volta depois dela não se
  conclui sozinha. O caminho seguro é refazer a carga desde o começo, antes de abrir.
- **Conferência financeira.** `ready` quer dizer que o portão não achou impedimento. `unexplained` é a quantidade de
  diferenças sem resposta. O relatório completo tem uma linha por diferença: o valor no sistema antigo, o valor no ERP
  e o motivo. Diferença aceita continua na lista, com a justificativa.
- **Carga repetida.** A mesma carga roda duas vezes. Se a segunda criar, apagar ou alterar um centavo, o ensaio reprova
  e diz em qual tabela.
- **Medida diária.** Cada pendência aparece com quantidade e motivo. Se crescer além do que alguém assumiu, o dia volta
  a ficar sem recibo.

## Quando parar

Pare e chame a equipe se aparecer diferença de dinheiro sem motivo, se a carga repetida mudar qualquer valor, se o sistema
antigo ainda estiver gravando depois do congelamento ou se faltar uma das duas provas de volta atrás.

## O que ainda depende de você ou do dia

- Os dados reais, o extrato real e os exemplares aprovados dos impressos.
- Os dois ensaios com esses dados. Nenhum foi feito ainda.
- Quem é o responsável técnico que confirma a reabertura do sistema antigo. Na volta de verdade, sem esse
  registro, o ato é recusado.
- A volta depois de abrir já confere o dinheiro com dados de mentira. Com os dados reais, quem prova é o ensaio.
- A virada em si e os cinco dias úteis de acompanhamento.
- A aplicação na produção. As ferramentas deste roteiro recusam produção e banco de outra máquina.

## Proposta: como executar a virada na produção

Nada disto está ligado. É uma proposta e espera o seu aceite.

1. **Onde roda.** Numa tarefa avulsa dentro da rede fechada da produção, com a mesma versão aprovada nos ensaios. O banco não ganha acesso de fora.
2. **O que muda no sistema.** Um bloco próprio, com junta de segurança, libera só preparar, congelar e abrir, para uma organização e com prazo. Até lá, as ferramentas recusam produção.
3. **Quem participa.** Uma pessoa conduz e outra confere. Quem conduz precisa do papel de Plataforma, lido do banco na hora.
4. **Véspera.** Cópia de segurança restaurada e conferida, e os três passos rodados a seco na produção, sem gravar nada.
5. **Seu primeiro "pode".** O sistema antigo para, a equipe prova que ele parou e tira o retrato final dos dados.
6. **Carga.** Entra pela importação que já existe, com o ERP fechado para escrita e nenhum envio para fora.
7. **Conferência.** Quantidades e dinheiro lado a lado. Diferença sem o seu aceite por escrito segura a abertura.
8. **Seu segundo "pode".** Depois do voto da junta, a equipe abre no horário marcado e testa o básico com você.
9. **Se algo der errado.** Antes de abrir, volta-se ao sistema antigo. Depois de abrir, a volta exige os carimbos da Plataforma, do gestor do grupo e, com dinheiro, do Financeiro. Se essa segunda volta não chegar ao fim no ensaio com os dados reais, não se abre.
10. **Depois.** A liberação é retirada no mesmo dia, e os cinco dias de acompanhamento são medidos numa cópia, nunca na produção.

Os comandos exatos estão em [README.md](../../scripts/legacy-import/README.md), na parte "Ferramentas do ensaio, da conferência e do acompanhamento".
