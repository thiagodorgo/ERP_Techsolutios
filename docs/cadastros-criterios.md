# Critérios de cadastros

Selo de autoridade: nasce com papel/função escrita, filial e unidade; papel único por filial e unidade entre selos ativos. Selos antigos sem papel permanecem disponíveis para operação e devem ser completados na edição. Responsável: administrador do órgão.

Tipo de veículo: nome e categoria são obrigatórios; o nome é único entre ativos e a desativação libera o nome. Responsável: gestão do cadastro.

FAQ: tópico, assunto e resposta são obrigatórios; o autor é o usuário autenticado. A criação e a edição recusam tópico repetido entre ativos da mesma organização; tópicos de inativos podem ser reutilizados. `duplicate_topics=true` lista tópicos ativos repetidos para tratamento. Responsável: suporte.

Feriado: nome, mês e dia são obrigatórios; a abrangência municipal é o padrão. A combinação organização, abrangência, mês e dia é única entre ativos. Responsável: administração.

Os registros internos de perfil, documento de referência, conexão de pagamento, categoria financeira global, rastreador e organização têm critérios declarados no registro único. Sua criação interna não abre novas rotas de cadastro.

O índice para FAQ abaixo depende de a contagem de duplicatas ativas na base sombra ser zero. Até essa medição, a entrega usa validação de serviço e a lista de duplicatas; criações simultâneas não estão protegidas por índice.

```sql
CREATE UNIQUE INDEX "faq_items_tenant_topic_active_key"
  ON "faq_items" ("tenant_id", "topic") WHERE "is_active";
```
