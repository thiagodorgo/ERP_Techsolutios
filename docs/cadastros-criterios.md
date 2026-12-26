# Critérios de cadastros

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
