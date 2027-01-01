# Retenção de posições e recibos de rastreamento

B-TRC-GUARDA-90. A rotina nasce **desligada** e não tem rota HTTP nem agendamento automático.
É executada por um operador do backend autorizado, para uma organização por chamada.

Depois da aplicação da migração e da aprovação operacional/jurídica, o executor pode chamar:

```sh
TRACCAR_RETENTION_ENABLED=true node --import tsx scripts/tracking-retention.ts <organization-uuid> 100
```

Sem o valor literal `true`, o comando termina sem conectar ao banco. O tamanho do lote
é inteiro entre 1 e 500 (padrão 100). Uma execução remove no máximo esse número de recibos
e esse número de posições. O executor deve repetir chamadas para drenar o passivo; não
há laço ilimitado dentro do processo.

O relógio é o do PostgreSQL. O corte é o início da transação menos 2.160 horas (90 dias
de 24 horas). Tanto a data do fato quanto a de recebimento precisam ser estritamente
anteriores ao corte. Dados exatamente no corte, recentes ou recebidos com atraso ficam.

Eventos de telemetria são preservados integralmente, inclusive o vínculo original com
o recibo. Recibos com telemetria nunca são candidatos. Posições ainda referenciadas por
qualquer recibo também ficam. Recibos elegíveis são removidos antes das posições;
posições antigas sem recibo são elegíveis em lotes próprios.

Cada chamada habilitada registra em `tracking_retention_runs` o corte, o limite, os UUIDs
efetivamente eliminados e as quantidades de recibos e posições antigos retidos pela
telemetria naquele instante. Os retidos são contados por organização, não acumulados
entre chamadas. O registro não guarda coordenadas, payload, dispositivo ou dados pessoais.
Mesmo um lote vazio gera registro. Contagem, exclusões e registro pertencem à mesma
transação: falha de auditoria ou de FK desfaz todas as exclusões.

As FKs existentes continuam intactas. As seleções usam `FOR UPDATE SKIP LOCKED`, e as
exclusões repetem os predicados de organização, prazo e dependência. Conflitos com
ingestão podem cancelar a transação; o executor deve registrar a falha e reagendar uma
nova chamada, sem considerar o lote concluído. Os orçamentos de conexão, transação e
instrução limitam a duração; não existe retry automático.

Validação de banco: `node --test --import tsx tests/traccar-retention-db.test.ts`, em
base descartável migrada na janela de testes. A ativação depende dessa validação,
dos controles de acesso/censo do trem e da autorização operacional. A entrega não
ativa nenhuma organização nem altera a retenção da telemetria.
