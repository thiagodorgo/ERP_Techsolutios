# Critérios de nascimento dos cadastros

O registro nasce completo ou é recusado, em toda porta que o cria.

- **Processo de custódia aberto à mão.** Só nasce com o tipo de veículo do cadastro da organização. Sem o tipo, o servidor recusa e nada é gravado.
- **Vistoria.** O modelo é publicado com pelo menos um componente e com a regra que diz onde ele vale: etapa, tipo de veículo na custódia e, se for o caso, pátio. Modelo e regra entram na mesma transação. A regra só aponta para modelo publicado, e um modelo publicado não fica sem regra ativa. Quem alcança só alguns pátios declara só para eles. Responde: a administração da organização ou do pátio.
- **Preenchimento da vistoria.** A vistoria nasce com modelo publicado, autor e, se tiver alvo, um alvo que existe e está no alcance de quem cria. A marcação nasce em vistoria existente e em andamento, num componente do modelo dela. Responde: quem abre a vistoria.

Edital de leilão: nasce com referência, rodada, classificação, data de publicação e prazo ≥ 15 dias úteis. Preparo do lote mostra 'Falta para publicar' (classificação, avaliação, lance mínimo) e completa no local; guardas de transição permanecem. Antigos: filtro 'Editais incompletos'; lotes antigos completam na tela. Responde: operação de leilão.

Serviço: nasce com nome, categoria, tipo, preço fixo OU 'sob orçamento' explícito e a declaração 'é de veículo?' (sim/não, sem padrão calado — é ela que decide a placa na OS); serviço de custódia: um ativo por organização com perfil. Tarifa: nasce com tabela, modalidade de cobrança, vigência e escopo de serviço explícito (ou 'todos' marcado). Antigos: filtro 'Falta completar' (backfill só do que é fato histórico: residencial=não, reboque/socorro=sim); cobrança antiga segue sem quebra. Responde: cadastro/financeiro.
