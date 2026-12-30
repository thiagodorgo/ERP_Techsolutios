# Critérios de nascimento dos cadastros

O registro nasce completo ou é recusado, em toda porta que o cria.

## Dados pessoais de usuários

Usuário novo precisa de CPF válido e telefone no cadastro. A organização não pode repetir um CPF.

Para quem veio do sistema antigo com dados pessoais pendentes, o prazo de 48 horas começa no primeiro acesso. O aviso abre a cada entrada até a pessoa completar os dados. Após o prazo, o acesso fica restrito à completação. Ao concluir, o acesso volta na mesma operação. O aplicativo preserva a fila de trabalho durante esse período.

Quem tem acesso à lista de usuários vê as pendências somente das pessoas do seu alcance. O gestor pode completar os dados de um funcionário sem credencial de login quando também tiver autorização para gerir seu cadastro.

## Critérios por cadastro

Perfil normativo nasce com aplicação e serviço ativo com tarifa DAILY vigente em tabela publicada e alcançável pelo perfil. O servidor escolhe quando houver um único serviço elegível. Quando houver mais de um, o cadastro exige a escolha. As lacunas por filial e categoria aparecem na leitura de quem pode editar o perfil. Antes de desativar um serviço vinculado, troque o serviço em todos os perfis que o usam.

Cheque nasce com conta, banco, número único na conta e uma modalidade de liquidação, à vista ou bom para. A exclusão lógica preserva a reserva do número. A migração mantém os cheques antigos sem alterar números ou vencimentos. Se encontrar duplicatas históricas, o serviço continua recusando números repetidos.

Apólice de seguro nasce com cobertura informada e vigência válida; uma cobertura vazia é recusada. Editar dado de cadastro de apólice antiga sem cobertura exige informar a cobertura; cancelar ou desativar só muda a situação e não é recusado pela cobertura vazia.

**Cheques duplicados.** Consulta operacional para listar todos os documentos dos grupos repetidos na organização, inclusive os excluídos. Em `psql`, informe o ID da organização autorizada na variável `tenant_id`.

```sql
SELECT account_id, cheque_number, id, deleted_at
FROM (
  SELECT account_id, cheque_number, id, deleted_at,
         count(*) OVER (PARTITION BY account_id, cheque_number) AS total
  FROM cheques
  WHERE tenant_id = :'tenant_id'::uuid
) AS historico
WHERE total > 1
ORDER BY account_id, cheque_number, id;
```

- **Processo de custódia aberto à mão.** Só nasce com o tipo de veículo do cadastro da organização. Sem o tipo, o servidor recusa e nada é gravado.
- **Vistoria.** O modelo é publicado com pelo menos um componente e com a regra que diz onde ele vale: etapa, tipo de veículo na custódia e, se for o caso, pátio. Modelo e regra entram na mesma transação. A regra só aponta para modelo publicado, e um modelo publicado não fica sem regra ativa. Quem alcança só alguns pátios declara só para eles. Responde: a administração da organização ou do pátio.
- **Preenchimento da vistoria.** A vistoria nasce com modelo publicado, autor e, se tiver alvo, um alvo que existe e está no alcance de quem cria. A marcação nasce em vistoria existente e em andamento, num componente do modelo dela. Responde: quem abre a vistoria.

Liberação padrão: nasce com nome, telefone, rua, número, cidade e UF de quem retira. Com uma pessoa escolhida, o nome vem do cadastro na organização e os contatos válidos e atuais podem completar o retrato. O contato informado no pedido prevalece campo a campo. A abertura devolve 422 se faltar um dos seis campos. Na edição, o servidor impede apagar um campo obrigatório ou trocar por pessoa que faria sumir um contato obrigatório já preenchido. Liberações antigas podem ser completadas campo a campo. A preparação do dossiê de saída para reparo segue critérios próprios e pode gravar esses dados quando informados. Responsável: operação de liberação.

Edital de leilão: nasce com referência, rodada, classificação, data de publicação e prazo ≥ 15 dias úteis. Preparo do lote mostra 'Falta para publicar' (classificação, avaliação, lance mínimo) e completa no local; guardas de transição permanecem. Antigos: filtro 'Editais incompletos'; lotes antigos completam na tela. Responde: operação de leilão.

Serviço: nasce com nome, categoria, tipo, preço fixo OU 'sob orçamento' explícito e a declaração 'é de veículo?' (sim/não, sem padrão calado — é ela que decide a placa na OS); serviço de custódia: um ativo por organização com perfil. Tarifa: nasce com tabela, modalidade de cobrança, vigência e escopo de serviço explícito (ou 'todos' marcado). Antigos: filtro 'Falta completar' (backfill só do que é fato histórico: residencial=não, reboque/socorro=sim); cobrança antiga segue sem quebra. Responde: cadastro/financeiro.

Selo de autoridade: nasce com papel/função escrita, filial e unidade; papel único por filial e unidade entre selos ativos. Selos antigos sem papel permanecem disponíveis para operação e devem ser completados na edição. Responsável: administrador do órgão.

Tipo de veículo: nome e categoria são obrigatórios; o nome é único entre ativos e a desativação libera o nome. Responsável: gestão do cadastro.

FAQ: tópico, assunto e resposta são obrigatórios; o autor é o usuário autenticado. A criação e a edição recusam tópico repetido entre ativos da mesma organização; tópicos de inativos podem ser reutilizados. `duplicate_topics=true` lista tópicos ativos repetidos para tratamento. Responsável: suporte.

Feriado: nome, mês e dia são obrigatórios; a abrangência municipal é o padrão. A combinação organização, abrangência, mês e dia é única entre ativos. Responsável: administração.

Os registros internos de perfil, documento de referência, conexão de pagamento, categoria financeira global, rastreador e organização têm critérios declarados no registro único. Sua criação interna não abre novas rotas de cadastro.

Política de despesa exige nome e uma regra de categoria, um limite não negativo ou a declaração explícita Sem limites. A edição cria uma versão com início de vigência próprio e encerra a anterior. A política padrão permanece disponível como fallback. A gestão é do financeiro e da administração.

Relatório de despesa exige período, origem, empregado resolvido pelo servidor e centro de custo ou a declaração explícita Não se aplica. Relatórios anteriores sem centro aparecem no filtro Relatórios sem centro de custo e seguem disponíveis para submissão.

Aviso agendado exige título, mensagem, data e hora, e visibilidade. A visibilidade personalizada exige destinatários. Se a origem não for avulsa, o registro de origem deve existir na mesma organização. O filtro Avisos com fonte inválida permite localizar problemas anteriores.

A carta ao proprietário usa o selo vigente da filial e da unidade para o papel informado. Se houver mais de um selo vigente e o papel não estiver definido, a emissão pede a escolha do selo.

POI já nasce com nome único e coordenadas obrigatórias. O critério de recibo pertence à entrega de recibos.

O índice abaixo fica condicionado à contagem de duplicatas ativas em base sombra (P-CADF24-C65-UNICIDADE). O servidor usa uma trava por organização de origem durante a checagem e a gravação do FAQ. Registros antigos repetidos ficam na lista de duplicatas.

```sql
CREATE UNIQUE INDEX "faq_items_tenant_topic_active_key"
  ON "faq_items" ("tenant_id", "topic") NULLS NOT DISTINCT WHERE "is_active";
```

Tabela de preços nasce com início de vigência e escopo explícito de convênio público ou contrato privado. As datas informadas devem existir no calendário e o fim pode ficar em aberto. Os registros anteriores são preservados.

Abastecimento direto da Frota exige o operador informado no novo lançamento. Um reenvio que corresponde ao pedido gravado conserva o lançamento anterior, inclusive se ele foi criado sem operador.

Ordem de manutenção nasce com oficina ou prestador e um custo informado ou prazo para orçamento. Quem cadastra a manutenção informa uma das duas opções. As ordens anteriores são preservadas.

## Comissão e repasse

| Entidade | Obrigatório no cadastro | Responsável | Registros antigos |
| --- | --- | --- | --- |
| Política de comissão | Nome único entre políticas não arquivadas, escopo explícito de empresa ou pátio, vertical e início de vigência. O pátio deve estar no alcance efetivo e o vínculo inclui a organização. | Financeiro | Políticas antigas de empresa seguem em operação. As incompletas aparecem no filtro de cadastro. |
| Recebedor de repasse | Pátio, nome único entre recebedores não inativos no pátio e início de vigência. A confirmação exige conta. | Financeiro | Continuam em operação. Os sem vigência devem ser completados na próxima confirmação. |
| Regra de repasse | Início de vigência desde o rascunho. A ativação exige vigência iniciada e recebedor com conta confirmada. | Financeiro | As regras já ativas seguem em operação. A carga M05 produz rascunhos sem vigência que exigem completação manual para ativar. |
| Perfil de repasse | Cada cota aponta para recebedor ativo, com conta confirmada, no mesmo pátio. As cotas do perfil de plataforma precisam totalizar 100%. | Financeiro | A validação é aplicada ao publicar uma nova versão do perfil. |

## Fiscal

| Entidade | Critério | Responsável | Dados antigos |
| --- | --- | --- | --- |
| Configuração fiscal | Classificação: código, descrição, filial ou toda a organização e início de vigência; regra: código, escopo, alíquota, regime, fonte e início de vigência; emissor: escopo, identificação, município, referência de credencial e início de vigência. Códigos não retirados devem ser únicos por organização e, para regras, também por escopo. | Financeiro | Configurações antigas incompletas seguem preservadas. |
| Documento fiscal | Emissão com vínculo de serviço fiscal do pátio, kind e item canônico, regra e emissor aplicáveis, valor do ledger, tomador e identidade da tentativa. | Financeiro | A prévia avisa se o vínculo está pendente. A reserva revalida a vigência e guarda os códigos interno e municipal, além do município de prestação. A recuperação devolve o retrato original. |
| Lançamento profissional | Direção, descrição, competência e valor em BRL. | Financeiro | Lançamentos existentes são preservados. |
