# Deployment e Infraestrutura Local

## Visao geral dos ambientes

### Local

Ambiente de desenvolvimento na maquina do dev. Usa Docker Compose para subir PostgreSQL 16 e Redis 7 com credenciais locais de exemplo.

### Staging (config-as-code — Ω-INFRA-2)

Ambiente de validacao integrada antes de producao, no **Fly.io / regiao `gru`** (D-INFRA-PROVIDER). Config-as-code
JA no repo (o provisionamento vivo e hand-off — ver "Fronteira de provisionamento"):

- **`fly.staging.toml`** (backend) e **`frontend/fly.staging.toml`** (web/nginx) — apps `erp-techsolutions-api-staging`
  e `erp-techsolutions-web-staging`, `primary_region = gru`, healthchecks liveness (`/health`) + readiness
  (`/health/ready`), `min_machines_running = 0` (staging pode escalar a zero). O web faz proxy same-origin de
  `/api` pela rede privada do Fly (`API_UPSTREAM = http://erp-techsolutions-api-staging.flycast`), via **template
  nginx** (`frontend/nginx.conf.template` + envsubst nativo do entrypoint) — validado local: envsubst renderiza o
  upstream e o nginx serve a SPA. (No Fly, `.flycast` resolve pela DNS interna mesmo com 0 maquinas ativas.)
- **CD `.github/workflows/deploy-staging.yml`**: push na `main` → `prisma migrate deploy` → `db:seed:demo` (SO
  staging) → `flyctl deploy` (api + web) → **smoke** (`scripts/smoke-staging.mjs`: `/health/ready` 200 +
  **`/health/worker` com `up` lido no corpo** + login demo + `GET /me`). **Smoke vermelho = deploy invalido.**
  O job e **GATED**: so roda com a repo variable `STAGING_DEPLOY_ENABLED == 'true'` — ate o humano
  provisionar, e SKIPPED e a `main` fica verde.

**Ativacao (hand-off humano — dossie):** criar conta Fly + `fly apps create` dos 2 apps + Postgres/Redis
gerenciados + preencher o **GitHub Environment `staging`** com os secrets `FLY_API_TOKEN`, `STAGING_DATABASE_URL`,
`STAGING_DEMO_ADMIN_PASSWORD`, `STAGING_API_URL` + `STAGING_DEPLOY_ENABLED=true`. **Secrets do app de staging**
(via `fly secrets set -a erp-techsolutions-api-staging`): `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`,
`JWT_REFRESH_SECRET` **e `CORS_ORIGIN`** (allowlist https:// da origem web de staging). **Atencao:** o staging roda
`NODE_ENV=production`, entao o gate do `env.ts` EXIGE `CORS_ORIGIN` sem `*` — **sem ela o boot falha de proposito**
(fail-closed) e o healthcheck nunca fica verde. **Regra geral: todo ambiente com `NODE_ENV=production` (staging e
producao) exige `CORS_ORIGIN`.** URL do staging entra aqui e em `docs/demo-credentials.md` apos o primeiro deploy verde.

### Production (config-as-code — Ω-INFRA-3)

App e banco **distintos** do staging, no **Fly.io/gru**. Config-as-code JA no repo; o go-live e hand-off humano.

- **`fly.production.toml`** (backend `erp-techsolutions-api-production`) e **`frontend/fly.production.toml`** (web) —
  `min_machines_running >= 1` e `auto_stop_machines = "off"` (produção NAO escala a zero), `force_https = true`,
  os mesmos dois healthchecks liveness/readiness. **`NODE_ENV = production`** com os gates do `env.ts` ativos
  (JWT_SECRET/JWT_REFRESH_SECRET reais; Nominatim publico bloqueado; **CORS allowlist obrigatoria** — o gate
  rejeita vazio/`*`). `CORS_ORIGIN` NAO e versionado no toml (**fail-closed**): sem allowlist https real o boot
  em produção falha de propósito, em vez de degradar para `*`. Nenhum segredo nos tomls.
- **CD `.github/workflows/deploy-production.yml`** — `workflow_dispatch` (nao dispara sozinho), GATED por
  `vars.PROD_DEPLOY_ENABLED == 'true'`, `environment: production`, `concurrency: deploy-production`. **Promocao por
  IMAGEM** (`flyctl deploy --image ghcr.io/<owner>/erp-backend:<promote_sha>` — o MESMO artefato validado em
  staging pelo SHA; nao rebuilda). Migrate `deploy` forward-only da pipeline; **sem `db:seed`**; em seguida
  **provisionamento de RBAC** (`npm run db:provision-rbac` — aditivo e idempotente, sem dado de demonstração, e
  **aplicando as revogações NOMEADAS** da lista `DELIBERATE_REVOCATIONS` do catálogo (hoje 2); `--dry-run` só
  relata, sem escrever; ver secao dedicada abaixo). Smoke de produção
  (`scripts/smoke-production.mjs`): readiness + **worker de jobs `up`** (polling do corpo de `/health/worker`)
  + prova de CORS restritivo + login opcional (usuario de smoke real).
- **Trava dupla** (nao usa required-reviewers humano; tres selos maquinaveis no CD): **(a)** ata de go-live
  junta-5 unanime **por SHA** (`agent-orchestration/omega/juntas/J-SAN-PROD-GOLIVE-<sha>.md`, nomeando o
  `promote_sha`) registrada ANTES; **(b)** smoke de staging **verde no mesmo SHA** (o CD checa a EXECUCAO real do
  job `deploy` + step `Smoke staging`, rejeitando run `skipped=success` — enquanto staging estiver desativado este
  selo e VACUO, entao ativar staging e pre-requisito); **(c)** rollback ensaiado (atestacao `rollback_rehearsed`
  amarrada a evidencia cronometrada na ata + imagem anterior presente no GHCR). **O merge do PR NAO e go-live** —
  entrega config inerte; a junta-5 por SHA + a ativacao viva sao hand-off humano irredutivel.

**Secrets** via **GitHub Environment `production`** (`FLY_API_TOKEN`, `PROD_DATABASE_URL`, `PROD_API_URL`,
opcional `PROD_SMOKE_EMAIL`/`PROD_SMOKE_PASSWORD`) + **Fly secrets do app** (`DATABASE_URL`, `REDIS_URL`,
`JWT_SECRET`, `JWT_REFRESH_SECRET`, `CORS_ORIGIN`, e os 5 `PORTAL_*`: `PORTAL_SESSION_SECRET`,
`PORTAL_LOG_SECRET`, `PORTAL_AUTHORITY_SESSION_SECRET`, `PORTAL_AUTHORITY_MOBILE_SESSION_SECRET`,
`PORTAL_TENANT_ID`, `PORTAL_CORS_ORIGIN`).
Nenhum versionado — os cabecalhos dos `fly.*.toml` trazem so os **nomes**.

### IP e capacidade de senha do portal

`PORTAL_TRUSTED_PROXY_HOPS` aceita inteiro de **0 a 3**, padrão **0**. Zero usa o socket;
em produção gera aviso sem impedir o boot do ERP enquanto o portal estiver fechado.
Todas as rotas montadas no app do portal usam o leitor de IP compartilhado com a autenticação
do ERP, inclusive proprietário, pagamento, leiloeiro, documentos, fotos e consulta externa.
Não habilitar `trust proxy=true` nem escolher saltos por cabeçalho ou hostname recebido.

| Entrada | Cadeia imposta na infraestrutura | Saltos |
| --- | --- | --- |
| Listener do portal | CloudFront → ALB → portal | `PORTAL_TRUSTED_PROXY_HOPS=2` |
| Login do app e da página de campo em `/api/v1/auth/login` | ALB → API | `BILLING_WEBHOOK_TRUSTED_PROXY_HOPS=1` (leitor existente) |
| Login do ERP web em `/api/v1/auth/login` | CloudFront → ALB → API | 1 + 1, só com `EDGE_ORIGIN_SECRET` (abaixo) |
| Portal servido exclusivamente via ALB | ALB → portal | `PORTAL_TRUSTED_PROXY_HOPS=1` |

Um único número não serve para caminhos de comprimentos diferentes no mesmo listener.
O portal tem entrada própria e recebe apenas a cadeia de dois proxies. A API recebe as duas: o
CloudFront do ERP web deve acrescentar à origem o cabeçalho `x-erp-origem` com o valor de
`EDGE_ORIGIN_SECRET` (32 caracteres ou mais, no cofre). Só com a chave certa a API conta o salto a
mais; quem entra direto no balanceador não a conhece e segue lido com um salto. Sem a chave, todos os
usuários do ERP web que passam pela mesma borda dividem o limite de login por IP. Ordem para ligar:
primeiro a variável na tarefa, depois o cabeçalho na origem.

Em IPv6 os limites por IP contam o bloco `/64`, porque uma linha de internet recebe o bloco inteiro.

**Trava do roteiro de abertura:** manter a entrada pública do portal fechada até configurar
os saltos e confirmar a cadeia única. No ALB, encaminhar ao listener do portal somente quando
coincidirem host de origem, caminho autorizado e segredo de origem definido pelo CloudFront;
a regra restante deve recusar. O CloudFront deve sobrescrever esse segredo, e a rede deve
permitir acesso à porta do portal somente a partir do ALB. O header sozinho não autentica o
cliente; sua verificação é obrigatória na regra do ALB. Não encaminhar a entrada direta da
API para o listener do portal. Se qualquer uma dessas condições não estiver comprovada,
não abrir o portal. Esta configuração externa não é aplicada pelo código da aplicação.

A derivação de senhas tem dois orçamentos por processo, para que gastar o do portal não feche o login
do ERP: autoridade (web, app, link e verificações dummy; ~128 MiB por cálculo) com **2 ativos**,
**6 esperas** e **6 segundos** para começar; ERP (login, recuperação, convite, troca; ~16 MiB) com
**2 ativos**, **60 esperas** e **3 segundos**. Excesso ou expiração retorna **503** com
`reason=password_processing_busy` e `Retry-After: 2`. A espera expirada nunca inicia trabalho;
o cálculo nativo já iniciado mantém sua vaga até terminar.
Os formatos e parâmetros das senhas permanecem iguais. O teto de trabalho não é garantia
de RSS: bibliotecas, banco, buffers e memória retida pelo alocador também contam.

O resgate consulta a validade do link antes de derivar e a transação revalida antes de gravar.
Links inválidos mantêm corpo e status uniformes, mas encerram antes do cálculo: há diferença
residual de tempo entre links vivos e inválidos. Não há garantia de tempo constante nesse
endpoint. Não equalizar com derivação dummy, pois isso removeria a proteção de capacidade.
O aceite operacional deve considerar essa diferença; a CPU continua compartilhada entre ERP e portal.

**O que o boot passa a EXIGIR em producao (B-O6R-05 — gates fail-closed do `env.ts`).** Alem do
`CORS_ORIGIN` sem curinga que ja existia:

| Gate | Exigencia em `NODE_ENV=production` | Achado que fecha |
|---|---|---|
| G1 | `CORE_SAAS_PERSISTENCE=prisma` | `Ω6R-DAT-001` — organizacoes, usuarios, papeis/vinculos e a auditoria desse agregado viviam na RAM |
| G2 | `DATABASE_URL` presente e nao-vazia | `Ω6R-DAT-001` — o caminho prisma sem banco so quebrava no 1o acesso |
| G3 | `JOBS_WORKER_ENABLED=true` | `Ω6R-DIN-006` — o worker de jobs nunca subia |
| G5 | `REDIS_URL` presente e **fora** de localhost/127.0.0.1 | fila e sinal de vida presos dentro do contêiner |
| G-DB-ROLE | `DATABASE_RUNTIME_ROLE_GUARD` ausente (default `enforce`) ou `enforce` — `skip` é recusado | `P-INFRA-RLS` (B-SAN3-05) — um `DATABASE_URL` de superusuário/BYPASSRLS anulava toda política FORCE RLS em silêncio |
| G-DB-TZ | Sessão do Postgres em `UTC`/`Etc/UTC` — a fábrica fixa `-c TimeZone=UTC` na URL e a trava `session-timezone.bootstrap.ts` recusa subir fora de UTC (sempre ligada, sem chave de desligar) | `P-DB-FUSO-DA-CONEXAO` (B-DB-FUSO-UTC) — sessão em SP deslocava escrita/leitura de `timestamptz` (+3 h) |

**Consequencia operacional, sem eufemismo:** configuracao incompleta **nao degrada — ela reprova o boot**,
com mensagem nomeando o achado, **antes do `listen`**. Um deploy assim nao fica "meio de pe": a maquina nao
passa no healthcheck. E o inverso do que existia antes deste bloco, em que o processo subia feliz e perdia
dado em silencio.

#### Papel de banco de runtime (B-SAN3-05 — itens 9 e 10 do gate vendável)

**O que a API exige do papel com que fala ao banco.** Em `NODE_ENV=production` (staging incluso) a primeira
instrução de `main()` (`src/server.ts`) é a **trava de boot** (`src/database/runtime-role.bootstrap.ts`, gate
**G-DB-ROLE**): ela sonda o catálogo com `RUNTIME_ROLE_GUARD_SQL` (`src/database/runtime-role.ts`) para o
`session_user` **e** o `current_user` da conexão e **recusa subir** se a identidade escapar de
`FORCE ROW LEVEL SECURITY` por qualquer das **três vias**:

- **atributo** — `SUPERUSER`, `BYPASSRLS`, `REPLICATION`, ou pertença (direta ou por cadeia, com ou sem
  `INHERIT`) a papel assim ou a `pg_execute_server_program`/`pg_read_server_files`/`pg_write_server_files`;
- **posse** — dono, ou membro do dono, de tabela `FORCE RLS` (o dono desliga o `FORCE` com um `ALTER TABLE`);
- **view** — existe no banco **qualquer** view ou matview, de qualquer esquema e de qualquer dono, cuja árvore
  alcança tabela `FORCE RLS` — sem olhar dono nem privilégio (de tabela ou de coluna); a via é do banco, não do
  papel. **Regra operacional (`D-405-PROIBIR-VIEWS`): nenhuma view nem matview sobre tabela protegida (FORCE
  RLS), em nenhum esquema, de nenhum dono** (inclui `security_invoker` e matview vazia).

Recusa ⇒ log `error` com `session_user`, `current_user` e as `escapes` (`via`, `rolname`, `rolsuper`,
`rolbypassrls`, `is_self`, `objetos`) — **nunca** URL, host nem credencial —, `$disconnect` e `Failed to start`
com `code: RUNTIME_ROLE_CAN_BYPASS_RLS`; o processo sai com código 1 em segundos (a máquina anterior continua
servindo). Banco inalcançável no boot ⇒ 5 sondas com espera dobrando (2, 4, 8, 16 s) e recusa
(`RUNTIME_ROLE_PROBE_FAILED`). Papel limpo ⇒ `runtime database role verified` com `escapes: 0`. `/health/*` não
muda. Em dev/test o default é `skip` (o `postgres` local é superusuário), com uma linha `info` no boot.

**O procedimento: `scripts/db-runtime-role.sh`** (idempotente; versionado com modo `100755` e `eol=lf` pelo
`.gitattributes`). Cria/converge o papel `LOGIN NOSUPERUSER NOBYPASSRLS NOREPLICATION`, sem posse de tabela
`FORCE`, revoga o **primeiro salto** de toda cadeia de pertença que leve a papel que escapa, concede **só DML +
`USAGE`/`SELECT` em sequências** e `ALTER DEFAULT PRIVILEGES` do migrador para as tabelas futuras, e termina com a
**mesma propriedade da trava** avaliada para o papel. A credencial nova é lida duas vezes pelo stdin de
`psql \password` sob `setsid` (nunca em argv nem em `/dev/tty`); o `psql` 16 calcula o verificador no cliente e
o servidor recebe somente `SCRAM-SHA-256$…`, com `password_encryption=scram-sha-256` forçado na sessão mesmo se
um `PGOPTIONS` externo pedir `md5`. O verificador pode aparecer no log integral do servidor e permite ataque de
dicionário offline: use senha **aleatória, longa e de alta entropia**. A senha em claro permanece durante a
execução no ambiente do processo (`/proc/<pid>/environ`, mesma classe de `PGPASSWORD`, legível pelo mesmo
usuário/root), mas nenhum modo de logging do PostgreSQL a recebe. Linha final (`-At`):
`rolname|rolsuper|rolbypassrls|rolreplication|escapa|posse|views|dml` — ex.:
`erp_runtime|f|f|f|f|0|0|115`. Qualquer via de escape ⇒ `ec=3` e **nada persiste**.

**Os modos de falha, todos nomeados na mensagem (nenhum com a credencial):**

- **MODO 1** — `permission denied to create role`: o migrador não tem `CREATEROLE` → decisão de provedor; pare e registre.
- **MODO 2** — o papel já tem `SUPERUSER|BYPASSRLS|REPLICATION|CREATEDB|CREATEROLE` e o executor não pode remover: outro nome (`DB_RUNTIME_ROLE`) ou corrija com a credencial administrativa e rode de novo.
- **MODO 3** — tabela/sequência de `public` de outro dono, ou o papel é dono (ou membro do dono) de tabela FORCE: `ALTER TABLE public.<t> OWNER TO <migrador>` e rode de novo.
- **MODO 4** — o papel já existe e o executor não tem `ADMIN OPTION` sobre ele: outro nome, ou `GRANT <papel> TO <migrador> WITH ADMIN OPTION` pela credencial que o criou; rode de novo.
- **MODO 5** — pertença que leva a papel que escapa e que o executor não pode revogar: `REVOKE <papel> FROM erp_runtime` com credencial que tenha `ADMIN OPTION` sobre ele; rode de novo.
- **MODO 6** — existe view/matview (qualquer esquema, qualquer dono, qualquer privilégio) cuja árvore alcança
  tabela FORCE; a mensagem lista cada uma (`view:<objeto>`): `DROP VIEW`/`DROP MATERIALIZED VIEW` de cada uma —
  nenhuma view nem matview sobre tabela protegida —; rode de novo.

**Compose local-prod (`docker-compose.prod.yml`).** O serviço `postgres` executa o script no
`/docker-entrypoint-initdb.d/` **no banco da aplicação** na 1ª subida do volume (papel `erp_runtime`, migrador
`postgres`); o `migrate` continua como `postgres`; a `api` conecta como `erp_runtime` com a trava ativa. Volume
já iniciado sem o papel ⇒ `docker compose -f docker-compose.prod.yml down -v`. Regra operacional: nenhuma view
nem matview sobre tabela protegida (FORCE RLS), em nenhum esquema, de nenhum dono. Uma migração que crie uma
deixa o T5/T15 da suíte `-db` vermelhos na CI antes do deploy; se chegar ao banco, a trava recusa o boot da `api`
pela via `view` e o MODO 6 do script lista cada view — não é defeito do smoke.

**Suíte `-db` — pré-requisito declarado:** o cliente **`psql` 16 no `PATH`** de quem roda
`tests/san3-05-runtime-role-guard-db.test.ts` com `DATABASE_URL` (o T14b executa o script real por `bash` + `psql`).
Sem `psql` o teste **falha** nomeando o pré-requisito — nunca pula (o teto `SKIP_BUDGET_DB = 2` do runner é
desenho). A imagem `ubuntu-24.04` do runner traz o PostgreSQL 16.

**Atos do dono — nada disto é feito pelo PR (o repositório não pratica por você):**

0. **Não ligue o CD de staging antes dos Atos 1–2 de staging.** `deploy-staging.yml` roda a cada push na `main`
   quando `STAGING_DEPLOY_ENABLED == 'true'`, e `fly.staging.toml` sobe com `NODE_ENV=production` ⇒ trava ativa.
   Mantenha `STAGING_DEPLOY_ENABLED` desligada até o papel de staging existir e o secret estar trocado (a amarração
   é procedimental — `P-SAN3-05-STAGING-CD-AMARRACAO`).
1. **Criar o papel no banco gerenciado** (produção e staging), conectado ao banco **da aplicação** com a credencial
   **do migrador** (`PROD_DATABASE_URL`/`STAGING_DATABASE_URL` — ela fica como migrador), na raiz do repo no SHA
   mergeado, com uma credencial nova, aleatória, longa, de alta entropia e sem quebra de linha, que não vai ao
   repositório nem ao chat. O host precisa ter `psql` 16 e `setsid`; sem `setsid` o procedimento falha antes de
   pedir a senha, em vez de abrir `/dev/tty`:
   ```bash
   PGHOST=<host> PGPORT=5432 PGUSER=<migrador> PGPASSWORD=<senha do migrador> PGDATABASE=<banco da app> \
   DB_RUNTIME_ROLE=erp_runtime DB_RUNTIME_PASSWORD='<senha nova>' \
   bash scripts/db-runtime-role.sh
   ```
   Saída esperada: **uma** linha `erp_runtime|f|f|f|f|0|0|<n>`. Qualquer modo acima ⇒ não siga ao Ato 2.
2. **Trocar o secret do app (e só ele):** `fly secrets set DATABASE_URL='postgresql://erp_runtime:<senha nova>@<host>:5432/<banco>?schema=public' -c fly.production.toml`
   (staging: `-c fly.staging.toml`). **Não** troque `PROD_DATABASE_URL`/`STAGING_DATABASE_URL`; **não** use
   `options=-c role=…` (a trava julga o login). Deploy pela pipeline: o app sobe ⇒ a trava passou — confira
   `runtime database role verified` com `escapes: 0`. Não subiu e o log diz `RUNTIME_ROLE_CAN_BYPASS_RLS` ⇒ as
   `escapes` dizem a porta (`via`, `rolname`, `is_self`, `objetos`); volte ao Ato 1 ou 2. Depois,
   `GET /api/v1/platform/cloud-usage/summary` continua somando as organizações (item 10).

`P-INFRA-RLS` e `P-O6R-B06-LEITURA-PLATAFORMA-SOB-FORCE-RLS` só fecham com a trava **verde no ambiente** (a linha
do log como evidência). Até lá: código pronto, ato pendente.

#### Fuso da sessão do banco — conferência pré-deploy (B-DB-FUSO-UTC)

**A correção fixa o fuso da sessão em `UTC` NO CÓDIGO.** Toda conexão Prisma nasce pela fábrica
`src/database/pg-connection.ts`, que acrescenta `-c TimeZone=UTC` na URL (nunca só no objeto de config), e a
**trava de boot** (`src/database/session-timezone.bootstrap.ts`, gate **G-DB-TZ**) sonda
`current_setting('TimeZone')` depois do `G-DB-ROLE` e recusa subir se a sessão não for `UTC`/`Etc/UTC` — sempre
ligada, sem chave de desligar. Nunca loga URL, host, porta, usuário nem senha.

**Antes do deploy de qualquer ambiente com dado real, confira o fuso do banco** (a trava mede a SESSÃO, não o
histórico: um banco que já rodou fora de UTC fica com o dado antigo deslocado e a trava passa):

```bash
psql "$DATABASE_URL" -Atc "show timezone"
```

- `UTC`/`Etc/UTC` → nada a fazer (o esperado para o compose e, por padrão, para RDS).
- Outro valor → **parar o deploy** e levar ao dono (pergunta Q1 do plano B-DB-FUSO-UTC). Se houver banco com
  dado real fora de UTC, a correção NÃO é neutra para o dado legado (lê +3 h em SP) e o deploy daquele banco
  espera um bloco próprio de migração de legado.

**Se houver pooler na frente (PgBouncer/RDS Proxy):** o parâmetro `options` de início pode ser recusado ou
ignorado. No staging, antes da produção, rode também:

```bash
psql "postgresql://<usuario>:<senha>@<host>:5432/<banco>?options=-c%20TimeZone%3DUTC" -Atc "show timezone"
```

Use sempre `%20` (nunca `+`): a libpq não decodifica `+` como espaço. Recusado ⇒ `ALTER DATABASE <db> SET
timezone 'UTC'` pelo dono do banco, com a trava continuando a medir.


#### Provisionamento de RBAC — papéis, permissões e concessões (passo do CD)

**Por que existe.** O gate das rotas resolve permissão da tabela **`role_permissions`** (banco), não do catálogo em
código. Só que **nenhuma migração cria papel**: `roles` nasce vazia e só era povoada por `prisma/seed.ts` — que
produção **nunca** roda. As migrações de dados de RBAC (`20260861000000`, `20260862000000`) fazem
`INSERT ... SELECT FROM roles WHERE key IN (...)`: numa base **nova** elas casam **zero linhas**, "aplicam" com
sucesso, são gravadas em `_prisma_migrations` e **nunca mais rodam**. Quando os papéis finalmente nascessem,
`checklist_runs:reopen` continuaria sem concessão e o **técnico de campo** continuaria sem checklist nenhum — em
silêncio. (Achado B1/ALTA do `agente-dba-guardiao` na junta do CHECKLIST P1 PR-03.)

**Decisão (script convergente, não migração).** Duas opções foram avaliadas:

- **(i) script dedicado `npm run db:provision-rbac`, executado a cada deploy — ESCOLHIDA.** É **convergente**:
  reconcilia o banco com o catálogo em código toda vez que roda, então uma permissão/papel/concessão adicionada
  em qualquer PR futuro chega ao banco **sem depender de alguém lembrar de escrever a migração de dados**.
  Reusa a mesma fonte de verdade do seed (`src/modules/core-saas/permissions/catalog.ts`) **sem** reusar o seed:
  `prisma/seed.ts` cria a organização "demo", filial, admins com senha e trilha de auditoria — inaceitável em
  produção — e por isso o script **não o importa** (importar o seed o **executa**).
- **(ii) migração que também criasse os papéis do sistema.** Rejeitada: migração é **tiro único**. Resolveria a
  base nova de hoje e reabriria exatamente o mesmo buraco no próximo papel/permissão do catálogo; e a migração já
  aplicada numa base existente nunca corrigiria uma divergência posterior.

**Contrato do passo (é o que o torna seguro na fronteira de produção):**

- **Aditivo, com UMA remoção e ela é NOMEADA** — cria o que falta em `permissions`, `roles` (papéis de sistema,
  `tenant_id NULL`) e `role_permissions`. Concessão presente no banco que o catálogo não declara é **relatada**
  no log e **jamais removida** — revogar às cegas é efeito colateral de deploy, e isso continua proibido.
  **A exceção, desde o `B-SAN3-04a` (item 15):** o passo **3-bis** aplica a lista `DELIBERATE_REVOCATIONS` de
  `src/modules/core-saas/permissions/catalog.ts` — revogações **decididas, nomeadas, em código versionado junto
  com a decisão que as justifica**. Hoje são **2**, as duas do papel `manager`: `checklist_runs:update` e
  `checklist_runs:acknowledge` (`RBAC_MATRIX.md:44` diz "read/complete-by-scope" e não nomeia nenhuma das duas).
  A remoção atinge **só o papel GLOBAL** (`tenant_id IS NULL`); papel de organização não é tocado. É **idempotente**
  (a 2ª execução remove 0) e é **relatada** no log (`revogações deliberadas: N removida(s)`). Com `--dry-run` o passo
  **só relata o que removeria e não escreve nada** — é assim que se confere antes de um deploy.
  **Consequência a assumir:** tirar uma permissão de um papel no catálogo, **sozinho**, continua não a retirando do
  banco — quem quer que ela saia de uma base já provisionada acrescenta a linha em `DELIBERATE_REVOCATIONS` (ou
  entrega uma migração de revogação explícita, com o `DELETE` no runbook, como as migrações `20260861`/`20260862`
  já documentam o próprio rollback). Fora dessa lista, o provisionamento converge o que FALTA, não o que sobra.
  **Para quem audita um deploy:** o passo pode diminuir `role_permissions` — em exatamente as linhas da lista, e em
  nenhuma outra. `git log -p` de `DELIBERATE_REVOCATIONS` é o registro de toda revogação que o CD já aplicou.
- **Idempotente** — a 2ª execução não cria nada. Papel de sistema é diferenciado por leitura + `pg_advisory_xact_lock`
  (o `UNIQUE (key, tenant_id)` **não** protege papel global: no PostgreSQL dois `NULL` são distintos, então sem o
  lock duas execuções simultâneas criariam papéis duplicados).
- **Não semeia demonstração** — nenhuma organização, usuário ou credencial. A guarda `assertSeedAllowed` continua
  valendo para o seed.
- **Não falha por divergência esperada** — sai diferente de zero só em erro real (conexão/escrita) ou se, **depois
  de gravar**, a reconferência mostrar que o catálogo não convergiu (aí publicar seria entregar rota respondendo
  403 para todos os papéis).
- **Degradação declarada (D-007):** permissão criada por este script nasce com descrição genérica
  (`Permissão <chave>.`), porque o texto curado vive no mapa de `prisma/seed.ts` (não importável). Descrição é
  texto interno — nenhuma rota lê `permissions.description` — e o RBAC efetivo não degrada. Unificação pendente:
  **P-RBAC-PROVISION-DESCRICOES**.

**Como rodar (fora do CD):**

```bash
npm run db:provision-rbac -- --dry-run   # só relata o que faria; não escreve
npm run db:provision-rbac                # aplica (aditivo/idempotente)
npm run db:provision-default-cost-centers # cria/reconcilia o padrão protegido por organização (idempotente)
bash scripts/rbac-provision-drill.sh     # drill: banco DESCARTÁVEL erp_provision_drill, criado e apagado
```

O drill é a prova reexecutável: sobe um banco novo, roda **só** `prisma migrate deploy` (reproduzindo `roles`
vazia e as migrações de grant como no-op), provisiona, confere os grants que a junta cobrou
(`checklist_runs:reopen` e o checklist do `field_technician`), roda de novo para medir a idempotência e confirma
que **nenhuma** organização/usuário foi criada. Ele nunca escreve no banco de trabalho.

> **Staging** roda `db:seed:demo` (seed + `seed-users`), que já povoa papéis e concessões — por isso o passo não
> foi adicionado lá. Quando/se o seed demo sair do staging, o provisionamento passa a ser necessário lá também.

#### Migrações: transação explícita (D-MIGRACAO-COM-TRANSACAO-EXPLICITA)

O `prisma migrate deploy` 7.8 executa o `migration.sql` **sentença a sentença, em autocommit**: uma falha depois da
k-ésima sentença deixa 1..k aplicadas (P3018) e o redeploy quebra (42701). Por isso, decisão do dono (2026-10-21):

- **Regra:** toda migração NOVA com mais de uma sentença, só de DDL transacional, começa com `BEGIN;` e termina com
  `COMMIT;` no próprio arquivo (só essas duas formas; `START TRANSACTION`/`END` são recusadas), e tem um **drill por
  prefixo** em `tests/*-migration-drill-db.test.ts` que cita o nome da migração (falha injetada após cada sentença, pelo
  `prisma migrate deploy` real). Migração de uma sentença só é isenta.
- **Exceção (estrutural, a única):** DDL que o Postgres não executa em transação (`CREATE INDEX CONCURRENTLY`,
  `DROP INDEX CONCURRENTLY`, `REINDEX … CONCURRENTLY`, `ALTER TYPE … ADD VALUE`, `VACUUM`, `ALTER SYSTEM`,
  `CREATE/DROP DATABASE`, `CREATE/DROP TABLESPACE`, `DETACH PARTITION … CONCURRENTLY`, `CREATE/DROP SUBSCRIPTION`) fica
  **sozinha** no arquivo, **sem** `BEGIN`/`COMMIT`, e declara a não-atomicidade numa linha
  `-- NAO-ATOMICA: <motivo e plano de aplicação, com pelo menos 20 caracteres>`. A declaração não desliga regra nenhuma:
  numa migração sem DDL não transacional ela é recusada.
- **Histórico:** as 112 migrações anteriores a `20260878000000` estão congeladas numa lista (`ANTERIORES`) que só
  encolhe; seguem pela `P-MIGRACOES-ANTERIORES-SEM-TRANSACAO-EXPLICITA`. Migração nova com carimbo antigo é recusada.
- **Recuperação de deploy falho** numa migração com `BEGIN`/`COMMIT`: nada fica aplicado; o CLI mostra só "current
  transaction is aborted" (a causa está no log do servidor Postgres); `prisma migrate resolve --rolled-back <nome>` e
  `prisma migrate deploy` de novo (converge — é o passo provado pelos drills, não o `resolve` às cegas do Runbook A).
- **Guard:** `node scripts/migration-transaction-guard.mjs` (regras G0–G7; uma linha por violação; exit 1 se houver
  alguma). Roda dentro do `npm test` por `tests/migration-transaction-guard.test.ts`, logo no job `backend` da CI.
  Rodapé medido na base `8a7885f4` (2026-10-25): `migrações: 116 · anteriores: 112 · novas: 4 · violações: 0`.

#### Pré-condição do deploy: censo de duplicatas

Antes da migração `20260873000000_add_stock_movements_unique_backstops`, execute
`scripts/inventory-duplicates-census.sql` sob superusuário ou papel com `BYPASSRLS`. O arquivo recusa com SQLSTATE
42501 quando o papel não pode enxergar o conjunto completo. Com zero grupos, a migração pode seguir. Com um ou mais
grupos, a decisão é humana, grupo a grupo, por movimento compensatório; nunca apague linha para fazer o índice passar.

Se houver grupo duplicado, `prisma migrate deploy` aborta com SQLSTATE P0001 e a mensagem
`grupo(s) DUPLICADO(S) de legado`, antes de criar os índices. Nesse caso, confirme que o censo continua igual ao de
antes do aborto, execute `prisma migrate resolve --rolled-back 20260873000000_add_stock_movements_unique_backstops`,
reconcilie os grupos e rode `prisma migrate deploy` novamente. Confirme o fim com `prisma migrate status`. O ensaio e
as provas operacionais ficam em `docs/ROTEIRO-DEMO-E-OPERACAO.md`.

#### Runbook A — rollback ensaiavel (forward-only, P-007)

> **Restrição vigente — `P-O6R-B03-PUBLICACAO-SEM-WRITER-ANTIGO`:** rollback com duas versões escrevendo ao mesmo
> tempo é proibido. Para destino anterior ao 03a, entregue no PR #425, use somente fix-forward. Entre imagens que já
> contêm o 03a, pare a API durante a troca, garanta um único escritor e execute o smoke completo depois. Os comandos
> `fly` abaixo estão inertes desde `D-INFRA-PROVIDER-AWS`; não os use como runbook AWS.

O deploy e a promocao da imagem GHCR `:<sha>`; o rollback e a **redeploy da imagem `:<sha-anterior>`** — simetrico.

1. **Backend:** `fly deploy --config fly.production.toml --image ghcr.io/<owner>/erp-backend:<sha-anterior>`
   (o pull do GHCR **privado** exige registry auth no Fly — item do dossie de ativacao; alternativa nativa:
   `fly releases -c fly.production.toml` + `fly deploy --image <release anterior>`).
2. **Frontend:** o web **nao** tem imagem GHCR (gap **P-SAN-PROD-WEBIMG**) → rollback via `fly releases -c
   frontend/fly.production.toml` (release nativo anterior) ou rebuild do SHA anterior.
3. **Migrations sao forward-only (P-007):** rollback de codigo **nao** desfaz schema. Se o codigo anterior for
   incompativel com uma migration ja aplicada, o runbook exige um **fix-forward** (nova migration aditiva) — nunca
   `migrate resolve --rolled-back` as cegas em produção. Toda migration da rodada e aditiva justamente para isso.
4. **Ensaio (pre-go-live):** executar o ciclo `deploy N → deploy da imagem N-1 → smoke verde` **em staging**,
   cronometrar o RTO e anexar a evidencia (comando + saida + tempo) na ata `J-SAN-PROD-GOLIVE-<sha>`. O selo (c)
   do CD referencia essa evidencia; a parte cronometrada permanece atestacao humana registrada na junta-5.

#### Runbook B — provisionamento do 1o tenant real (sem seed demo)

Produção **nunca** roda `db:seed`/`db:seed:demo` (guarda `assertSeedAllowed` + ausencia do passo no CD). O
bootstrap do 1º administrador de plataforma é executado por `scripts/bootstrap-platform-admin.ts` — um ato de
**ativação one-shot**, idempotente, fora do CD. Exige que o banco já tenha o `super_admin` global provisionado
(passo "Provisionamento de RBAC" do CD). A senha vai por env ou `--password-stdin`, **nunca** por argv (`--password=`
→ `PRODUCTION_OPT_IN_MISSING` não é esse erro; `PASSWORD_IN_ARGV` é — e exit 2 em ambos os casos).

**Pré-condição:** verifique `SELECT count(*) FROM roles WHERE key='super_admin' AND tenant_id IS NULL` → `1`.

**Comandos (num checkout do SHA mergeado, após `npm ci && npx prisma generate`):**

```bash
read -rs -p "Senha do admin de plataforma: " SENHA; echo
# simulação primeiro — nada é gravado:
printf '%s\n' "$SENHA" | NODE_ENV=production ALLOW_PROD_BOOTSTRAP=1 \
  DATABASE_URL="$PROD_DATABASE_URL" PLATFORM_ADMIN_EMAIL='<e-mail>' \
  npx tsx scripts/bootstrap-platform-admin.ts --password-stdin --dry-run
# aplicação:
printf '%s\n' "$SENHA" | NODE_ENV=production ALLOW_PROD_BOOTSTRAP=1 \
  DATABASE_URL="$PROD_DATABASE_URL" PLATFORM_ADMIN_EMAIL='<e-mail>' \
  npx tsx scripts/bootstrap-platform-admin.ts --password-stdin
unset SENHA
```

Saída de sucesso: `CONVERGIDO — 1 organização de sistema, 1 administrador de plataforma.` (exit 0). Sem
`ALLOW_PROD_BOOTSTRAP=1` → `PRODUCTION_OPT_IN_MISSING` e exit 2 (nada gravado). Senha perdida: `--reset-password`.
`ALLOW_PROD_BOOTSTRAP` e `ALLOW_PROD_SEED` são variáveis **independentes** — uma não abre a outra.
Argumento não reconhecido → `UNKNOWN_ARGUMENT` e exit 2, sem ecoar o argumento e sem gravar nada. Códigos: exit 0 =
criado ou já convergido; exit 2 = recusa nomeada (trava, entrada, argumento ou estado), nada gravado; exit 1 =
`FALHOU` (por exemplo, banco inalcançável), nada confirmado e a transação não fecha.

Domínio + TLS pelo Fly (certs gerenciados) após o `fly apps create` e o apontamento de DNS.

**Ato 2 — login pela web:** requer o runbook B-O6R-01 ("Runbook de ativação do login sem organização") para que
o papel de runtime possa executar a função `auth_login_candidates`. Sem ele, a tela responde 401 para qualquer conta.

### Provedor (decidido na PD-INFRA-1 — `docs/omega-pd.md`)

**Fly.io (regiao `gru`/Sao Paulo)** — 1a escolha (regiao BR/LGPD + Postgres gerenciado + menor lock-in via imagem
OCI + `fly.toml`). **AWS (Lightsail -> RDS/ECS)** — fallback quando a recuperabilidade do dado financeiro (PITR
padrao-ouro) virar prioridade. A escolha vai a junta de 5 unanime; a config-as-code (fly.toml/render.yaml/IaC)
e escrita para o vencedor no PR 5.

## Containers e imagem (Ω-INFRA-1)

- **Backend** — `Dockerfile` multi-stage (build TS + `prisma generate` no `builder`; runtime `node:20-bookworm-slim`
  com so as deps de producao + client Prisma gerado; **usuario nao-root**; `HEALTHCHECK` na readiness). Metadados
  de build (`APP_VERSION`/`GIT_COMMIT`) injetados por `--build-arg` e expostos no `/health` (sem segredo).
- **Frontend** — `frontend/Dockerfile` (Vite build -> **nginx** servindo o estatico, com gzip, cache de assets
  e proxy same-origin de `/api/` para o backend). Justificativa: nginx da cache/gzip nativos e desacopla do backend.

#### CSP do mapa na Console (B-MAPA-AWS F4, 29/12/2026)
O Mapa Operacional / aba Mapa da OS / Rastreamento passam a renderizar o mapa base pela Amazon Location
(`VITE_AWS_LOCATION_MAP_KEY`, chave SO de mapa restrita ao dominio). Se a Console publicar uma CSP, ela precisa
liberar — alem das origens atuais — `connect-src` e `img-src` para `https://maps.geo.sa-east-1.amazonaws.com`
e `worker-src blob:` (o MapLibre usa worker em blob). Sem a chave configurada no build os mapas caem no
esquematico (nao ha falha de CSP). Nenhum segredo de servidor vive no navegador (a chave que GASTA fica so no
servidor; esta do navegador so desenha o mapa, com validade e alarme na AWS).
- **CI publica no GHCR** — o job `docker` do `ci.yml` builda a imagem do backend em TODO PR (valida o Dockerfile)
  e **publica no GHCR** (`ghcr.io/<owner>/erp-backend:<sha>` + `:latest`) **apenas em push na `main`**, via
  `GITHUB_TOKEN` (sem conta/segredo externo).
- **CI RODA a imagem (B-O6R-05, Q6)** — o mesmo job carrega o artefato recem-buildado no daemon local e executa
  `scripts/smoke-compose-persistence.mjs`. Buildar prova que o Dockerfile compila; **so subir prova que o processo
  BOOTA** — e e no boot que moravam os dois P0 deste bloco (agregado core-saas em memoria; worker de jobs que
  nunca subia). Ver "Smoke de contêiner" abaixo.
- **TLS do banco gerenciado (B-INFRA-RDS-CA, 23/11/2026)** — o driver `pg` trata `sslmode=require` como
  `verify-full`, e o Node nao conhece a autoridade certificadora do RDS: sem o pacote dela, a API recusa a
  conexao ao banco no boot ("self-signed certificate in certificate chain", medido contra o RDS de producao).
  O estagio `runtime` copia o pacote publico do RDS (`docker/certs/rds-global-bundle.pem`, todas as regioes,
  baixado de `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`) e define
  `NODE_EXTRA_CA_CERTS`, sem desligar a verificacao. A `DATABASE_URL` de producao usa `sslmode=verify-full` com o
  host real do RDS, e entao o certificado e o nome sao conferidos. Guarda: `tests/dockerfile-rds-ca.test.ts`.
  O pacote vence por certificado (o mais curto, ver o teste) e se troca baixando de novo o mesmo endereco.

#### Área Flutter da autoridade no navegador (FP-9)

**Publicação bloqueada por Q-P1.** O dono ainda precisa escolher entre subdomínio
próprio e caminho no endereço do app. Configure `AUTHORITY_WEB_URL` por ambiente
com a URL HTTPS aprovada, terminada em `/`. A origem usada para CORS é
`new URL(AUTHORITY_WEB_URL).origin` e pode incluir porta. O caminho faz parte da
URL pública e fica fora da lista de CORS.

Antes da preparação de produção, derive a origem e encerre com erro se faltar
a resposta de Q-P1 ou se a configuração estiver incompleta:

```bash
set -euo pipefail
: "${AUTHORITY_WEB_URL:?Q-P1 em aberto. Configure a URL HTTPS aprovada da área da autoridade.}"
: "${API_BASE_URL:?Configure a origem HTTPS da API.}"
: "${PORTAL_BASE_URL:?Configure a origem HTTPS do portal móvel da autoridade.}"
export AUTHORITY_WEB_URL API_BASE_URL PORTAL_BASE_URL
AUTHORITY_WEB_ORIGIN="$(node --input-type=module - <<'NODE'
function readHttpsUrl(key) {
  const value = process.env[key];
  const url = new URL(value ?? "");
  if (url.protocol !== "https:" || url.origin + url.pathname !== value ||
      url.username || url.password || url.search || url.hash) {
    throw new Error(`${key} exige uma URL HTTPS canônica, sem credenciais, consulta ou fragmento.`);
  }
  return url;
}

const authority = readHttpsUrl("AUTHORITY_WEB_URL");
if (!authority.pathname.endsWith("/")) {
  throw new Error("AUTHORITY_WEB_URL precisa terminar em / para resolver os arquivos relativos da casca.");
}
for (const key of ["API_BASE_URL", "PORTAL_BASE_URL"]) {
  const value = process.env[key];
  if (!value.startsWith("https://") || new URL(value).origin !== value) {
    throw new Error(`${key} exige uma origem HTTPS, sem barra final nem caminho.`);
  }
}
process.stdout.write(authority.origin);
NODE
)"
export AUTHORITY_WEB_ORIGIN
```

Use `API_BASE_URL` e `PORTAL_BASE_URL` como origens exatas, sem barra final
nem prefixo. O app já inclui `/api/v1` na rota de login e
`/portal/v1/authority-mobile` nas rotas do portal. Adicione
`AUTHORITY_WEB_ORIGIN` às listas CSV existentes de `CORS_ORIGIN` na API e
`PORTAL_CORS_ORIGIN` no portal, preservando cada origem já autorizada.
As duas listas exigem valores explícitos, sem curinga. O preflight do login
permite `content-type`. O portal permite também `x-authority-session`.
Ambos operam sem autorização de credenciais CORS.

**Passo de CI para montar a imagem.** Execute na raiz do repositório, em runner
Linux com Flutter 3.47.5 e Docker, após integrar as fatias de entrada e casca.
Para o ensaio, configure as três origens com valores exclusivos de teste,
sem depender de Q-P1 e sem publicar a imagem. Use as mesmas origens de API e
portal para montar o Flutter e renderizar a CSP do nginx.

```bash
set -euo pipefail
: "${AUTHORITY_WEB_ORIGIN:?Informe a origem HTTPS da página para este ambiente.}"
: "${API_BASE_URL:?Informe a origem HTTPS da API para este ambiente.}"
: "${PORTAL_BASE_URL:?Informe a origem HTTPS do portal para este ambiente.}"

(
  cd mobile/flutter_app
  flutter --version
  flutter pub get
  flutter build web --release -t lib/main_authority_web.dart --csp --no-web-resources-cdn \
    --dart-define=ERP_ENV=production --dart-define=ERP_AUTH_MODE=remote \
    --dart-define="API_BASE_URL=$API_BASE_URL" \
    --dart-define="PORTAL_BASE_URL=$PORTAL_BASE_URL"
)

context="$(mktemp -d)"
mkdir -p "$context/build"
cp mobile/flutter_app/web_server/{Dockerfile,nginx.conf.template,security-headers.conf.template} "$context/"
cp -R mobile/flutter_app/build/web "$context/build/web"
docker build --tag authority-web:ci \
  --build-arg "AUTHORITY_WEB_ORIGIN=$AUTHORITY_WEB_ORIGIN" \
  --build-arg "API_BASE_URL=$API_BASE_URL" \
  --build-arg "PORTAL_BASE_URL=$PORTAL_BASE_URL" \
  "$context"

docker run --rm -e API_BASE_URL -e PORTAL_BASE_URL authority-web:ci sh -ec '
  nginx
  index="$(wget -S -O /dev/null http://127.0.0.1:8080/ 2>&1)"
  printf "%s\n" "$index" | grep -F "HTTP/1.1 200"
  printf "%s\n" "$index" | grep -F "Cache-Control: no-store"
  self="$(printf "\047self\047")"
  printf "%s\n" "$index" | grep -F "connect-src $self $API_BASE_URL $PORTAL_BASE_URL;"
  if missing="$(wget -S -O /dev/null http://127.0.0.1:8080/ausente 2>&1)"; then
    exit 1
  fi
  printf "%s\n" "$missing" | grep -F "404 Not Found"
  printf "%s\n" "$missing" | grep -F "Content-Security-Policy:"
'
```

A imagem recusa origens ausentes, pacote incompleto e mapas de código. Ela serve
o pacote estático na porta 8080. Na futura publicação, após Q-P1 e com a F0
integrada e T-17 verde, confirme `Cache-Control: private, no-store` no login
e no portal móvel, inclusive nas respostas de erro. Configure o ingresso
HTTPS para encaminhar a URL aprovada. Se houver um caminho, redirecione a
entrada sem barra para a entrada com barra e retire o prefixo apenas no
encaminhamento ao nginx. A URL pública e o escopo do `sw.js` conservam o
prefixo. Em subdomínio, encaminhe a raiz.

Antes de liberar o acesso, confirme os preflights do login, da lista de
pedidos e do bootstrap com a origem aprovada e com uma origem fora das listas.
No endereço aprovado, verifique os cabeçalhos em 200 e 404 e a abertura da
casca já carregada sem rede. Confira que somente `sw.js` controla a página.
Para voltar, retire a nova rota do ingresso e remova somente a origem
incluída por esta publicação nas duas listas. Se a origem já estava
autorizada por outro consumidor, preserve-a.

### Validacao local-prod (nao e o deploy do provedor)

`docker-compose.prod.yml` sobe Postgres + Redis + `migrate` (one-shot `prisma migrate deploy`) + `api` (imagem de
runtime) + `web` (nginx). Valida o stack containerizado ponta a ponta:

```bash
# porta do host configuravel (evita conflito com um dev server em :3000)
API_PORT=3001 docker compose -f docker-compose.prod.yml up -d --build
curl -s http://localhost:3001/api/v1/health/ready      # 200 {"status":"ready", checks: pg/redis/worker}
curl -s http://localhost:3001/api/v1/health/worker     # 200 {"status":"up", "measures":"worker_loop_tick"}
curl -s http://localhost:8080/                          # SPA (nginx)
curl -s http://localhost:8080/api/v1/health             # proxy nginx -> backend
docker compose -f docker-compose.prod.yml down -v
```

Os `JWT_SECRET`/`JWT_REFRESH_SECRET`/`POSTGRES_PASSWORD`/`PORTAL_*` no compose.prod sao **placeholders de
validacao local**, NAO segredos de producao.

#### Smoke de contêiner — `write → restart → read` (B-O6R-05, §9)

`scripts/smoke-compose-persistence.mjs` automatiza a validação acima e vai **além dela**: em vez de perguntar
"o stack responde?", pergunta **"o que este processo grava sobrevive a ele?"** — que é o dano do `Ω6R-DAT-001`
(o agregado core-saas em memória perdia organizações, usuários, papéis e a auditoria desse agregado a cada
reinício) — e **"o worker de jobs realmente subiu?"** (`Ω6R-DIN-006`).

```bash
node scripts/smoke-compose-persistence.mjs          # builda, prova, e derruba com -v ao final
API_PORT=3111 node scripts/smoke-compose-persistence.mjs
API_IMAGE=erp-techsolutions-api:ci-smoke SMOKE_COMPOSE_BUILD=0 node scripts/smoke-compose-persistence.mjs
```

A sequência, e o defeito que cada passo mata:

| # | Passo | Mata |
|---|---|---|
| 1 | sobe `docker-compose.prod.yml` (projeto isolado `erp-o6r-smoke`, só `api` + dependências) | o arquivo que **não subia** (5 `PORTAL_*` faltando) |
| 2 | `/health/ready` 200 **com o bloco `checks.worker` no corpo** | remover o `checks.worker` do readiness |
| 3 | `/health/worker` com `status:"up"` **lido no corpo** | worker desligado; asserir só o status HTTP |
| 4 | grava uma organização pelo agregado core-saas, dentro do contêiner | — |
| 5 | `restart` da `api` + prova de que o contêiner é **outro** | pular o restart |
| 6 | relê a organização por HTTP e ela **ainda existe** | `CORE_SAAS_PERSISTENCE=memory` |
| 7 | `/health/worker` volta a `up` no processo **novo** | worker que só sobe "na primeira vez" |
| 8 | `down -v` **sempre**, inclusive em falha (§C5) | volume sujo sobrevivendo à rodada |

**Se este smoke passar com o worker desligado, ele não serve.** Por isso o passo 3 só aceita `up` lido no
corpo: `starting` e `not_expected` respondem **HTTP 200**, e `not_expected` é exatamente o processo que subiu
**sem** worker.

**Trava de segurança (veto secops #7).** O script assina o token de leitura com o `JWT_SECRET` do compose e
**recusa executar** se esse segredo não for o placeholder rotulado `local-prod-validation-…-not-a-secret`; o
alvo HTTP é sempre loopback e não vem de variável. As duas coisas juntas o tornam inutilizável contra um
ambiente real **por construção**. O token nunca é impresso, o id da organização de validação não vai para o
log, e toda saída de subprocesso passa por redação de URIs com credencial (uma falha do Prisma cita a
connection string inteira).

**Na CI:** roda no job `docker` do `ci.yml` (decisão Q6 da junta), contra a **imagem recém-buildada** deste
commit — carregada no daemon local com `cache-from: type=gha`, sem rebuild. O `web` não sobe: o smoke é do
backend, e buildar o frontend ali custaria minutos sem provar nada deste bloco.

#### Traccar em DEV — ingestão privada e o demo vertical (B-TRC-01)

O Traccar 6.16.0 entra só por **digest** (`traccar/traccar:6.16.0@sha256:03ebb7ed…1eda`, PD aprovada pelo dono em
`D-TRC-PD-APROVADA-2026-10-11`) e só em **dev**, pelo overlay `docker-compose.traccar.yml`, sempre junto do
`docker-compose.prod.yml` e sob projeto fixo. A ingestão é um **listener próprio** da `api` (não é rota de
`src/app.ts`), desligado por padrão:

| Variável | Default | Papel |
|---|---|---|
| `TRACCAR_INGEST_ENABLED` | `false` | liga o listener da ingestão |
| `TRACCAR_INGEST_HOST` / `TRACCAR_INGEST_PORT` | `127.0.0.1` / `3200` | endereço privado e porta própria (≠ `PORT`, ≠ `PORTAL_PORT`) |
| `TRACCAR_INSTANCE_KEY` | — | identifica a instância do Traccar (`^[a-z0-9-]{3,40}$`) |
| `TRACCAR_FORWARD_SECRET_CURRENT` | — | segredo do header `X-Traccar-Forward-Token` (32+ caracteres; nunca no repositório) |
| `TRACCAR_FORWARD_SECRET_PREVIOUS` / `…_PREVIOUS_UNTIL` | vazio | rotação: o anterior vale até o prazo (ISO 8601, no máximo 72 h adiante) |
| `TRACCAR_INGEST_RATE_PER_SECOND` / `_BURST` / `_MAX_CONCURRENCY` | 20 / 100 / 10 | limite de taxa e de concorrência (`429`) |
| `TRACCAR_DB_POOL_MAX` | 5 | pool PRÓPRIO da ingestão (`application_name=erp-traccar-ingest`); o app público fica com o dele |
| `TRACCAR_INGEST_TIMEOUT_MS` | 3000 | orçamento por requisição, abaixo dos 5 s de leitura do forward do Traccar |
| `TRACCAR_RESOLVE_MAX_TENANTS` / `_HINT_TTL_MS` / `_NEGATIVE_TTL_MS` / `_CACHE_MAX` | 500 / 600000 / 60000 / 10000 | descoberta do dispositivo: teto, dica deslizante, cache negativo |

**Eventos do Traccar (B-TRC-02).** O `event.forward` usa o MESMO segredo do forward de posição (um segredo, uma rotação).
No Traccar 6.16.0 as chaves entram por variável de ambiente (`CONFIG_USE_ENVIRONMENT_VARIABLES=true`; `.` vira `_` em
maiúsculas): `EVENT_FORWARD_URL` (dev: `http://api:3200/ingest/traccar/v1/events`) e `EVENT_FORWARD_HEADER` (só por
interpolação obrigatória de `TRC_FORWARD_HEADER`, nunca no `traccar.xml`). Os eventos de status (online/sem sinal) só saem
com `EVENT_STATUS_ENABLE=true`, e o "sem sinal" depois de `STATUS_TIMEOUT` segundos de silêncio: no overlay de DEV,
`true` e `60`; **produção = decisão do B-TRC-06** (`P-TRC02-STATUS-TIMEOUT-PROD`), nunca no `docker-compose.prod.yml`. A rota
de eventos tem bucket e concorrência PRÓPRIOS com os mesmos valores de `TRACCAR_INGEST_*` (nenhuma variável nova); os
valores de produção dos dois buckets ficam para o B-TRC-06 (`P-TRC02-LIMITES-POR-ROTA-PROD`).

**Migração `20260879000000_vehicle_telemetry_events` — janela de lock e deploy falho (B-TRC-02, emenda v2.3).** A migração é uma transação explícita (`BEGIN`/`COMMIT`): o `CREATE UNIQUE INDEX` de 4 colunas em `traccar_ingress_receipts` segura `ShareLock` na tabela **até o COMMIT** — escritas (ingestão de posição e de evento) esperam e, vencido o `lock_timeout` da ingestão (1 s), devolvem 503; leituras só param nos milissegundos finais (troca do CHECK). Medido (DBA, 2026-10-20): 1,6–3,7 s por 1 000 000 de recibos, linear no volume; a cauda depois do índice soma menos de 0,4 s. Com até ~100 mil recibos a janela fica abaixo do `lock_timeout` e não há 503. Com volume: aplicar com o `forward` do Traccar pausado ou em janela anunciada — eventos nessa janela se perdem (o forward de evento não re-tenta); posições re-tentam. Deploy falho em qualquer sentença: NADA fica aplicado; o CLI mostra só "current transaction is aborted" — a causa está no log do servidor Postgres; recuperação = `prisma migrate resolve --rolled-back 20260879000000_vehicle_telemetry_events` e `prisma migrate deploy` (converge; é o passo documentado, não o `resolve` às cegas que o Runbook A proíbe). O `down` do arquivo é manual, transação única e só sem dado real (`psql -v ON_ERROR_STOP=1 --single-transaction -f`).

Com a flag ligada, o boot recusa (em qualquer ambiente) instance key fora do formato, segredo curto ou de exemplo,
`previous` sem prazo ou com prazo acima de 72 h, e porta igual à da API ou do portal. A falha do `listen` da
ingestão (`EADDRNOTAVAIL`, `EADDRINUSE`, `EACCES`) **não derruba** a API pública: o bootstrap loga
`{ code, host, port }` e segue.

**Rede do overlay:** `traccar_private` e `traccar_devices` são `internal` (sem saída para a internet); a `api` escuta
a 3200 só no IP fixo dela na `traccar_private` (`172.31.250.10` por padrão); o Traccar, o simulador e o receptor de
captura não publicam porta nenhuma; a `api` publica só `127.0.0.1:${TRC_API_PORT:-3102}` e o `web`, se subir, só
`127.0.0.1:${TRC_WEB_PORT:-18080}`. A web/REST do Traccar fica presa ao `127.0.0.1` do próprio contêiner
(`web.address`). Do host Linux (ou da VM do Docker Desktop) o IP da rede interna é alcançável: ali a barreira é o
segredo, sorteado a cada rodada do demo.

```bash
node scripts/traccar-capture-fixture.mjs   # captura o corpo real do forward (projeto erp-trc01-capture) e derruba
node scripts/traccar-dev-demo.mjs          # o smoke vertical: OsmAnd → Traccar → ingestão → mapa; derruba no fim
node scripts/traccar-dev-demo.mjs --keep   # deixa de pé (o script imprime o comando de derrubar)
TRC_DEMO_PASSWORD=… node scripts/traccar-dev-demo.mjs --keep --with-web   # opcional: web em 127.0.0.1:18080
```

O demo confere o terreno (Docker, sub-rede livre, ≥ 10 GB), sobe `postgres redis migrate api traccar`, provisiona o
RBAC pelo script oficial, semeia uma organização com `field_operations`, `vehicles` e `telemetry` e com o rastreamento
contratado, um técnico e um operador de despacho, uma viatura com OS e despacho aceito e o vínculo `trcdemo01`, abre o
SSE do mapa, manda uma posição OsmAnd e só fica verde se a camada de carros (`GET /operations/vehicle-positions`)
devolver a viatura na coordenada enviada com o técnico do atendimento, a camada de técnicos (`GET
/field-locations/latest` e `/history`, só do celular) NÃO devolver esse ponto, o SSE receber
`field_location.updated` sem coordenada, o banco tiver 1 recibo, 1 localização e 0 quarentena, e o reenvio do mesmo
ponto não duplicar nada. Desde o B-TRC-02 ele também confere os eventos e a telemetria veicular (passos 13-19: 1
`device_online`, ignição off→on com 2 amostras, `alarm/sos`, reenvio sem duplicar, tipo forjado sem linha, dispositivo sem
vínculo em quarentena, `power=-1` sem amostra, rajada de posições sem calar o evento, log sem segredo/coordenada/tipo, OS
intacta) e, com `--with-web`, executa o passo nomeado `GRANT EXECUTE ON FUNCTION … auth_login_candidates` ao papel de runtime
**só na demonstração** (Q2 = SIM, `D-TRC02-RESPOSTAS`; produção continua sendo o passo 5 do runbook acima, ato do dono).
`TRC_DEMO_PROJECT`/`TRC_CAPTURE_PROJECT` trocam o nome do projeto compose; `--kind event` na captura grava as fixtures de evento.
`ERP_VEHICLE_TRACKING_ENABLED=true` vive só no `docker-compose.traccar.yml`, para validação local; o
`docker-compose.prod.yml` não a declara, e ligá-la em produção é ato do dono.
Imprime só nome de passo e estado. **Derrubar à mão** exige os perfis, senão o simulador e o
receptor de captura sobrevivem:

```bash
docker compose -p erp-trc01-demo -f docker-compose.prod.yml -f docker-compose.traccar.yml --profile tools --profile capture down -v --remove-orphans
```

Produção e staging do Traccar NÃO estão ligados aqui: dependem do Ato 2, dos gates de produção e dos blocos
B-TRC-06/07 (plano `docs/revisoes/TRACCAR/PLANO_TRACCAR.md`). Exigem OK do dono: recurso AWS pago; compra, pareamento
ou ligação do rastreador físico; e abertura de porta de protocolo — a porta também exige threat model e junta completa.
Nunca usar os servidores públicos de demonstração do
Traccar, em ambiente nenhum.

#### Antivírus de evidência — ClamAV em container: DEV, local-prod e desenho AWS (B-AV-REAL)

- DEV: `docker compose --profile av up -d --no-deps erp-clamav`; publica somente
  `127.0.0.1:3310`. O perfil `av-limits`/porta `127.0.0.1:3311` existe apenas para provar limites.
- ~~Local-prod: aplicar `docker-compose.clamav.yml` sobre `docker-compose.prod.yml`; o clamd fica na rede~~
  ~~interna `clamav_private`, sem `ports`, e a API usa `EVIDENCE_SCANNER=clamav`/`CLAMAV_HOST=clamav`.~~
  Local-prod (atualizado em B-AV-BASE-SUBIDA): aplicar `docker-compose.clamav.yml` sobre `docker-compose.prod.yml`; a API usa `EVIDENCE_SCANNER=clamav`/`CLAMAV_HOST=clamav`, e o overlay sobe **dois** containers da mesma imagem: `clamav` (só clamd, como usuário `clamav`, só na rede interna `clamav_private`, sem saída e sem `ports`) e `clamav-freshclam` (só freshclam, na rede `clamav_update`, com saída HTTPS para `database.clamav.net`, sem `ports`); compartilham o volume `clamav_db`. O atualizador faz uma rodada síncrona antes de ficar saudável, e só então o `clamav` começa. Depois, o clamd recarrega novas bases sozinho a cada `SelfCheck 120` s.
- **A base embarcada continua sendo o fallback seguro:** se a atualização inicial falhar por falta de rede, a subida prossegue com a base da imagem; a API mantém `CLAMAV_MAX_DB_AGE_HOURS=72` e responde 503 (`scanReason: signatures_stale`, nada gravado, blob preservado no app) se ela estiver velha. Não aumente o limite: restaure a saída do atualizador; o daemon do freshclam continua tentando e o `SelfCheck` recarrega quando houver base nova.
- Como ver: `docker compose -p erp-avreal -f docker-compose.prod.yml -f docker-compose.clamav.yml exec clamav sh -c 'echo VERSION | nc 127.0.0.1 3310'` (data da base) e `docker compose -p erp-avreal -f docker-compose.prod.yml -f docker-compose.clamav.yml logs clamav-freshclam` (`updated`/`up-to-date`; `Could not resolve hostname` = sem saída). Se `docker ps` mostrar `clamav` `Exited`: `docker compose -p erp-avreal -f docker-compose.prod.yml -f docker-compose.clamav.yml logs clamav` (`Failed to start clamd` = conf sem `LocalSocket`, regressão do E1) e `docker compose -p erp-avreal -f docker-compose.prod.yml -f docker-compose.clamav.yml up -d clamav`; o overlay, como o `docker-compose.prod.yml`, **não** declara `restart`.
- Nunca `CLAMAV_MAX_DB_AGE_HOURS=0` em produção (o boot recusa); a resposta certa a `signatures_stale` é restaurar a saída do atualizador, não afrouxar a idade. `AV_NO_FRESHCLAM` só vale para o compose de DEV.
- Os arquivos de `infra/clamav/` são LF por `.gitattributes`: com CRLF o `clamd` não aceita a configuração. Em checkout anterior a essa regra no Windows, apague os arquivos e rode `git checkout -- infra/clamav`.
- A imagem é `clamav/clamav:1.4.7@sha256:ac15046e610610347c459afabea6683a52cd041c7a10adf5f050ebb05525d62d` (índice publicado em 2026-11-23; `linux/amd64`).
  `AlertExceedsMax yes` é obrigatório. O job `antivirus` executa limpo, EICAR, limites e HTTP 201/422
  contra os dois serviços e falha com qualquer pulo.
- AWS: tarefa Fargate privada, SG TCP 3310 aceitando somente o SG da API, sem IP público nem LB;
  atualização de assinaturas por NAT ou espelho aprovado. Provisionar/ativar e fazer deploy de produção
  continuam atos do dono, sujeitos à junta-5/PD; este bloco não os executa.
- Rollback seguro: `EVIDENCE_SCANNER=unavailable` (503 e blob preservado), nunca `noop` em produção.

Remover somente os containers locais, preservando as bases: `docker compose --profile av --profile av-limits rm -s -f erp-clamav erp-clamav-limits`.

### Fronteira de provisionamento (hand-off humano — D-SAN-AUTONOMIA)

A `D-SAN-AUTONOMIA` pre-autoriza a **decisao**/gasto de provedor, mas nao fabrica credencial. O go-live real exige,
**do humano**: conta no provedor + cartao/billing + verificacao + dominio registrado & DNS + os valores dos secrets
nos GitHub Environments. O agente entrega toda a config-as-code (Dockerfile, `/health`, compose.prod, pipeline CD,
runbooks) aprovada em junta-de-codigo; a ativacao viva (smoke/restore reais) e um unico dossie de hand-off entre
o PR 4 e o PR 5.

## Infraestrutura local

Subir PostgreSQL e Redis:

```bash
docker compose up -d
```

Derrubar containers mantendo volumes:

```bash
docker compose down
```

Resetar volumes locais:

```bash
docker compose down -v
```

Alerta: `docker compose down -v` apaga os dados locais do PostgreSQL e do Redis.

## Configuracao do backend

Instalar dependencias:

```bash
npm install
```

Configurar variaveis locais:

```bash
cp .env.example .env
```

Storage de anexos de checklist:

- padrao local: `CHECKLIST_STORAGE_PROVIDER=local` e `CHECKLIST_STORAGE_LOCAL_DIR=storage/checklist-attachments`;
- S3-compatible: `CHECKLIST_STORAGE_PROVIDER=s3`, `CHECKLIST_STORAGE_S3_BUCKET`, `CHECKLIST_STORAGE_S3_REGION`, `CHECKLIST_STORAGE_S3_ENDPOINT` opcional, `CHECKLIST_STORAGE_S3_FORCE_PATH_STYLE` e `CHECKLIST_STORAGE_S3_PREFIX`;
- credenciais S3 devem vir de secrets do ambiente (`CHECKLIST_STORAGE_S3_ACCESS_KEY_ID` e `CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY`) ou cadeia padrao do provider, nunca de valores reais commitados;
- `.env.example` usa apenas placeholders vazios e exemplos locais.

Comprovante de despesa (B-RDV-COMPROVANTE, conserto c1 do PR #525) — usa o MESMO storage da D-014:

- em producao (AWS, `D-INFRA-PROVIDER-AWS`; o portao vale com `NODE_ENV=production`), o comprovante exige `CHECKLIST_STORAGE_PROVIDER=s3`, `CHECKLIST_STORAGE_S3_BUCKET`, `CHECKLIST_STORAGE_S3_REGION` e `CHECKLIST_STORAGE_S3_ENDPOINT=https://s3.<regiao>.amazonaws.com`, explicito (em Sao Paulo, `https://s3.sa-east-1.amazonaws.com`). Endpoint vazio, outro host, porta, caminho ou `http://` fazem o comprovante responder 503. Com o endpoint vazio, o SDK escolheria o destino por `AWS_ENDPOINT_URL_S3`, `AWS_ENDPOINT_URL` ou `~/.aws/config`, que o portao nao ve;
- a credencial vem por papel IAM ou segredo do ambiente, nunca do codigo;
- o bucket e privado (Block Public Access), com SSE e versionamento, e sem regra de ciclo de vida que expire ou apague objetos sob o prefixo `CHECKLIST_STORAGE_S3_PREFIX` (padrao `checklist-attachments/`): o comprovante divide bucket e prefixo com os anexos da D-014, na chave `<prefixo>/<org>/expense-receipt-<rep>/<uuid>-comprovante.<ext>`;
- sem isso, a rota responde 503 `receipt_storage_unavailable`, antes do antivirus e da gravacao, e o comprovante fica no aparelho;
- nenhuma variavel nova (a `CHECKLIST_STORAGE_S3_ENDPOINT` ja existe e o mesmo valor serve aos outros usuarios da D-014); `docker-compose.prod.yml`, `Dockerfile`, `fly.*.toml` e o job `docker` da CI nao mudam. O compose de validacao local-prod continua sem S3, e o comprovante responde 503 la, como ja responde pelo antivirus `unavailable`.

Trava de boot do armazenamento duravel e a foto do app de campo (B-EVIDENCIA-DURAVEL, fecha `P-UPLOAD-ARMAZENAMENTO-EFEMERO`):

- com `NODE_ENV=production` (staging incluso), o processo NAO sobe sem o armazenamento duravel da D-014 (gate `G-STORAGE-DURAVEL` do `src/config/env.ts`, sem valvula): `CHECKLIST_STORAGE_PROVIDER=s3` (o padrao `local` e o legado `CHECKLIST_ATTACHMENT_STORAGE_DRIVER` sao recusados, mesmo com diretorio declarado), `CHECKLIST_STORAGE_S3_BUCKET` preenchido, `CHECKLIST_STORAGE_S3_REGION` na forma de regiao da AWS, `CHECKLIST_STORAGE_S3_ENDPOINT=https://s3.<regiao>.amazonaws.com` exato, e `CHECKLIST_STORAGE_S3_ACCESS_KEY_ID`/`CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY` as duas ou nenhuma (nenhuma = papel da tarefa). E a mesma regra do portao do comprovante, num lugar so (`src/config/storage-durability.ts`), e vale para os 6 tipos de envio de arquivo;
- o log de boot da recusa cita a chave que falta, nunca o valor (o nome do bucket nao vai para o log);
- toda definicao de tarefa que roda codigo que alcanca `src/config/env.ts` precisa das 4 chaves: direto (ex.: `scripts/patio-fechar-diarias-congelados.ts`) ou por `src/modules/auth/index.js` (os seeds). `scripts/bootstrap-platform-admin.ts` nao alcanca o `env.ts`, de proposito. A conferencia le o bloco de variaveis E o de segredos da definicao efetiva;
- a foto que o app envia (`POST /api/v1/mobile/evidence-uploads`) deixou o diretorio temporario do servidor, que sumia no reinicio: grava pelo mesmo provedor, bucket e prefixo dos anexos, na chave `<prefixo>/<org>/mobile-evidence-wo-<OS>/<uuid>-u-<usuario>--<evidencia>.<ext>` (ou `mobile-evidence-field`, quando a evidencia nao e da OS), e a rota so responde `stored` depois de o S3 confirmar. A permissao do papel da tarefa que serve aos anexos (gravar e ler sob o prefixo) serve a evidencia, e a regra de "sem ciclo de vida que expire objeto sob o prefixo" vale para ela;
- sem armazenamento duravel em producao, ou com falha do provedor, a rota responde 503 `evidence_storage_unavailable` (mensagem fixa) e o app mantem a foto para reenviar;
- isto atualiza o ultimo item da lista do comprovante, acima: o `docker-compose.prod.yml` (validacao local-prod) passa a declarar as 4 chaves, com um bucket MARCADOR (`local-prod-validation-bucket-not-a-secret`) e sem credencial, porque sem elas o stack nao sobe. Com o antivirus ligado por cima, um envio de arquivo la responde 503 em vez de gravar em disco. Os `fly.*.toml` (inertes) nomeiam as 4 chaves no cabecalho.

Gerar Prisma Client:

```bash
npm run db:generate
```

Rodar migrations:

```bash
npm run db:migrate
```

Rodar seed:

```bash
npm run db:seed
```

O seed local/dev e idempotente e garante:

- tenant demo `demo`;
- Tenant Admin local `admin.demo@example.com`, senha local `DEMO_ADMIN_PASSWORD` ou fallback `ChangeMe123!`;
- Platform Admin local `platform.admin@erp.local`, senha local `E2E_PLATFORM_PASSWORD` ou fallback `platform-admin-dev-password`.

Essas credenciais sao apenas exemplos de desenvolvimento e E2E. Nunca use esses valores em producao.

Rodar backend:

```bash
npm run dev
```

## Validacao

```bash
npm run check
npm test
npm run build
```

Validacao E2E local:

```bash
docker compose up -d
npx playwright install chromium
npm run db:migrate
npm run test:e2e
```

O E2E usa Playwright, sobe backend local em modo Prisma e frontend Vite em modo real. O comando executa o seed demo idempotente antes da suite e cobre login tenant, bloqueio de Platform Console para Tenant Admin, login Platform Admin e acesso positivo a `/platform/tenants`. Artifacts pesados ficam ignorados por Git em `playwright-report/` e `test-results/`.

Validacao de mensageria/jobs Redis:

```bash
docker compose up -d
node --test --import tsx tests/job-queue.test.ts
node --test --import tsx tests/domain-events.test.ts
node --test --import tsx tests/notifications.test.ts
node --test --import tsx tests/notification-routes.test.ts
```

Esses testes usam o Redis local do Docker Compose e prefixes isolados por teste.

Notificacoes internas nao exigem variavel de ambiente propria nesta fase. Elas usam PostgreSQL para persistencia, RLS por tenant e Redis apenas para o job `notification-dispatch`.

Cloud usage metering nao exige credencial AWS nesta branch. O uso e registrado internamente em PostgreSQL e a agregacao diaria e acionada pelo job `cloud-usage.aggregate-daily`; scheduler/cron produtivo fica para etapa futura.

AWS CUR cost import nesta fase usa arquivo local/mock e nao exige credenciais AWS. As variaveis abaixo sao passivas para etapa futura com S3/Athena:

```env
AWS_CUR_IMPORT_ENABLED=false
AWS_CUR_S3_BUCKET=
AWS_CUR_S3_PREFIX=
AWS_CUR_S3_REGION=
AWS_CUR_ATHENA_DATABASE=
AWS_CUR_ATHENA_WORKGROUP=
AWS_CUR_ATHENA_OUTPUT_LOCATION=
```

Cloud cost allocation nao exige variavel de ambiente propria nesta branch. O engine consome PostgreSQL local com `cloud_usage_*` e `cloud_cost_*`, roda via API Platform ou job `cloud-cost-allocation.run` e nao depende de AWS real.

Cloud charge markup rules nao exige variavel de ambiente propria nesta branch. O engine consome `tenant_cloud_cost_allocations`, regras persistidas em PostgreSQL e roda via API Platform ou job `cloud-charges.calculate`. Nao integra gateway, checkout, fatura ou emissao fiscal.

## Seguranca

- Nunca commitar `.env`.
- Nunca commitar senhas, tokens, chaves privadas ou secrets reais.
- `DATABASE_URL`, `REDIS_URL` e `JWT_SECRET` em `.env.example` sao exemplos locais.
- Producao deve usar secrets do provedor/cloud/GitHub Actions.
- PostgreSQL e Redis locais nao representam ambiente produtivo.
- Cloud usage metering, AWS CUR cost import, Cloud cost allocation e Cloud charge markup rules nao devem receber secrets AWS reais nas foundations atuais.
- Este bloco nao configura deploy produtivo.

### Chave do cofre de credenciais dos provedores (B-ASS-05)

- `BILLING_VAULT_KEY` é base64 de 32 bytes e cifra (AES-256-GCM) as credenciais dos provedores de pagamento e nota.
  Ela vive **só** no gerenciador de segredos do provedor (GitHub Environments/Secrets hoje; Secrets Manager na AWS,
  quando o bloco de infra AWS nascer), nunca no git, no banco ou no log. Gere com
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
- `BILLING_VAULT_KEY_VERSION` (inteiro >= 1) é gravado em toda linha cifrada.
- **Boot:** produção com `BILLING_PROVIDERS_ENABLED=true` e chave ausente ou inválida não sobe (G-BILLING-VAULT).
  Uma chave declarada e inválida não sobe em ambiente nenhum. Produção sem canal e sem chave sobe: o cofre fica
  indisponível e só gravar credencial responde 503.
- **Rotação da chave:** ponha a chave nova em `BILLING_VAULT_KEY` com a versão seguinte, mova a antiga para
  `BILLING_VAULT_KEY_PREVIOUS` com a versão anterior, faça o deploy e chame `POST /api/v1/platform/billing/vault/rotate`.
  As credenciais vivas são recifradas em linhas novas; as que não decifram voltam em `unreadable[]` e não travam as
  outras. Depois, retire a `_PREVIOUS` (G-BILLING-VAULT-PREV recusa anterior igual à atual ou com versão >= atual).
- **Chave perdida:** as credenciais ficam ilegíveis e precisam ser cadastradas de novo na tela, pelo dono. Nada mais
  se perde: o demonstrativo e a baixa manual não dependem do cofre.

### E-mail transacional pelo Amazon SES (B-EMAIL-SES)

Convite de usuário e recuperação de senha saem por e-mail pelo Amazon SES v2. O código nasce **desligado**: sem
`EMAIL_DELIVERY_PROVIDER=ses` o convite responde `503 delivery_unavailable`, a recuperação responde `202` sem envio e
nenhuma chamada sai para a AWS. Não há variável de chave de acesso: o cliente usa a cadeia padrão do SDK (o papel da
tarefa, com permissão `ses:SendEmail` só na identidade do domínio).

| Variável | Padrão | Regra |
|---|---|---|
| `EMAIL_DELIVERY_PROVIDER` | `disabled` | `disabled` ou `ses` |
| `EMAIL_SES_REGION` | `sa-east-1` | com `ses`: forma de região AWS |
| `EMAIL_FROM_ADDRESS` | vazio | com `ses`: e-mail válido (ex.: `nao-responda@exemplo.com.br`) |
| `EMAIL_FROM_NAME` | vazio | opcional; sem `<`, `>`, aspas nem quebra de linha |
| `EMAIL_SES_CONFIGURATION_SET` | vazio | opcional; letras, números, `_` e `-`, até 64 |
| `EMAIL_LINK_BASE_URL` | vazio | com `ses`: exatamente `https://<host>` (ex.: `https://erp.exemplo.com.br`), sem porta, caminho, consulta, fragmento nem barra final |
| `EMAIL_SEND_TIMEOUT_MS` | `5000` | inteiro de 1000 a 15000 |
| `BILLING_WEBHOOK_TRUSTED_PROXY_HOPS` | `0` | com `ses` em produção: `1` (o boot recusa `0`) |
| `AUTHORITY_PORTAL_PUBLIC_URL` | vazio | endereço público do portal da autoridade, `https://<host>` (ex.: `https://portal.exemplo.com.br`) |

- `AUTHORITY_PORTAL_PUBLIC_URL` monta o link "criar senha" enviado ao agente da autoridade
  (`<endereço>/#criar-senha=…`), pelo mesmo remetente SES. Sem ela, ou sem `ses`, nenhum link é emitido: a credencial fica
  em Aguardando envio e o reenvio responde `503 delivery_unavailable`. O boot **não** recusa por falta dela. O reenvio tem
  o limite do convite (3 por hora por credencial, 30 por hora por organização; acima, `429 delivery_rate_limited`).

- Com `ses`, configuração incompleta recusa o boot em qualquer ambiente; a mensagem nomeia a variável e não ecoa o valor.
- **Por que `BILLING_WEBHOOK_TRUSTED_PROXY_HOPS=1` com `ses` em produção (B-SENHA-CONVITE, F2):** o login, o pedido de
  recuperação e a conclusão leem o IP de verdade pela mesma função do webhook de cobrança. Atrás do balanceador, só a
  ÚLTIMA entrada do `X-Forwarded-For` é escrita por ele (1 salto); com `0` o app leria o socket (o próprio balanceador) e
  o limite por IP misturaria todas as pessoas — por isso o boot recusa `0` quando o e-mail está ligado.
- O token vai no fragmento do link (`/accept-invitation#t=…`, `/reset-password#t=…`), que o navegador não envia ao servidor.
- Limite por usuário e por organização em memória, por processo (melhor esforço; com mais de uma instância o limite
  real multiplica até o store ir para o Redis).
- Falha de envio vira auditoria `auth.email.delivery_failed` `critical` com só `purpose`, `failureClass` e `provider`.
- **Ligar é ato do dono**, pelo runbook do SES (fora deste repositório, que é público), com o "pode" em cada passo. As
  páginas web que leem o link e o alcance do convite por pátio são pré-requisitos de ligar em produção.

### Webhook de cobrança dos provedores (B-ASS-08b)

- A URL pública registrada em cada provedor é `BILLING_WEBHOOK_PUBLIC_BASE_URL` + `/api/v1/webhooks/billing/<provedor>`
  (ex.: `https://api.exemplo.com.br/api/v1/webhooks/billing/asaas`). Produção com `BILLING_PROVIDERS_ENABLED=true` exige
  `BILLING_WEBHOOK_PUBLIC_BASE_URL` em `https://` (o boot recusa sem ela).
- Nenhuma porta nova: o webhook vive na API, antes do parser JSON e de qualquer autenticação nossa. Com o canal desligado a
  rota responde exatamente como rota inexistente; ligado, só o segredo/assinatura do provedor (lido do cofre) autentica.
- Os cabeçalhos de segredo dos provedores (`asaas-access-token`, `x-webhook-token`, `x-signature`, …) não vão ao log HTTP: o
  router os retira antes de passar o pedido adiante e o `pinoHttp` os redige.
- Os jobs do canal (`billing.*`) só correm no processo com `JOBS_WORKER_ENABLED=true` e canal ligado; desligado, nenhum tick
  é enfileirado.

## Operacao (Ω-INFRA-4) — observabilidade, backup, restore, uptime

### Observabilidade (onde ver log/metrica)
Decisao PD-INFRA-2 (`docs/omega-pd.md`): **nativo da Fly** (custo US$0, dado em gru/BR). Logs em tempo real:
`fly logs -a <app>` (live-tail) e o dashboard. Metricas: managed Prometheus (~15d) + managed Grafana em
`fly-metrics.net`. Alerta de aplicacao: regras no Grafana. NENHUM serviço externo pago adotado (Better Stack/
Axiom sao upgrades documentados, so com junta-5 + LGPD — ver PD-INFRA-2). **Nota de escopo:** os logs/metricas
nativos sao ATIVACAO viva (nao wired neste PR); o PR entrega o BACKUP e o UPTIME-PROBE.

### Backup do Postgres (pg_dump -Fc → S3)
- **`.github/workflows/backup-database.yml`** — schedule diario 06:00 UTC (03:00 BRT), GATED por
  `vars.BACKUP_ENABLED == 'true'` (SKIPPED ate ativar), Environment DEDICADO `backup` (sem required-reviewers,
  para o cron nao-assistido nao travar). Roda `scripts/backup-database.mjs`: `pg_dump -Fc` (custom, comprimido) →
  auto-valida com `pg_restore -l` (nunca sobe dump truncado) → `PutObject` no bucket dedicado com
  `ServerSideEncryption` → retencao 30d SEGURA. Credenciais do Postgres via `PG*` env (nunca em argv/process table);
  creds AWS pela cadeia padrao do SDK.
- **Bucket S3 (hand-off de ativacao — OBRIGATORIO):** PRIVADO (Block Public Access nos 4 flags), **SSE default**
  (idealmente KMS), **bucket policy** negando `PutObject` sem encriptacao e negando `aws:SecureTransport=false`
  (TLS-only), e **retencao autoritativa do provedor**: S3 **Lifecycle** (expiracao 30d) + **Versioning** +
  **Object Lock (WORM)** para que um bug/credencial comprometida NAO destrua os backups. O `DeleteObject` do
  script e conveniencia (guardas: so apos upload OK, so chaves do prefixo com timestamp valido, nunca a chave
  recem-enviada, nunca deixa < keepMinimum, lista truncada aborta a poda) — a rede de seguranca e o provedor.
- **IAM minimo:** as credenciais AWS do workflow so `s3:PutObject/GetObject/ListBucket/DeleteObject` no bucket/
  prefixo dedicado (preferir OIDC a chave longa); o `PROD_DATABASE_URL` do backup pode apontar para um papel
  Postgres **read-only** dedicado (reduz blast radius).
- **Teto de 5GB por objeto** (PutObject cru, sem multipart): DB cujo `.dump` passe de 5GB FALHA — quando o
  volume crescer, migrar para `@aws-sdk/lib-storage` (multipart). Registrado como limite de escala conhecido.
- **Versao do cliente:** `pg_dump` DEVE ser >= major do servidor gerenciado (o workflow fixa `postgresql-client-16`).
  Re-verificar em QUALQUER upgrade de major do provedor.

### Restore — runbook + RPO/RTO (DRILL COMPROVADO)
Restaurar o `.dump` (pg_dump -Fc) baixado do S3 num banco vazio via `pg_restore`, exatamente o formato que o
script produz (casado com `scripts/restore-drill.sh`):
```bash
# 1) baixar o objeto do S3 (aws s3 cp s3://<bucket>/db-backups/<chave>.dump ./restore.dump)
# 2) restaurar num alvo VAZIO
createdb -h <host> -U <admin> erp_restore
pg_restore -h <host> -U <admin> -d erp_restore -j4 restore.dump
# 3) apontar uma instancia do app (DATABASE_URL=...erp_restore) e provar login + rota autenticada
```
- **DRILL comprovado ao vivo (Ω-INFRA-4):** o `scripts/backup-database.mjs` REAL rodou (`pg_dump -Fc` 713.655
  bytes) → upload a um S3-compativel (MinIO, SSE) → **download do objeto** (byte-exato) → `pg_restore` do objeto
  baixado **EXIT=0 em ~3,6s (RTO)** → integridade SOURCE==RESTAURADO exata (9 tenants / 16 users / **62 policies
  RLS** / 71 tabelas) → **isolamento por tenant comportamental sob role NAO-superuser** (FORCE RLS): com
  `app.current_tenant_id` de UMA org, so as linhas dessa org sao visiveis (1 tenant distinto). Re-medir o RTO
  por faixa de tamanho no provedor gerenciado (restore e super-linear com indices).
- **Em PRODUCAO o app conecta com o papel de runtime `erp_runtime`** (NAO-superuser, sem BYPASSRLS, sem posse de
  tabela FORCE) — nunca `postgres` —, senao o `FORCE ROW LEVEL SECURITY` e ignorado e o isolamento por tenant nao
  vale. Nao e mais conferencia manual: a trava de boot G-DB-ROLE recusa subir com papel que escape (secao "Papel de
  banco de runtime"), e o papel nasce de `scripts/db-runtime-role.sh`.

### Runbook de ativação do login sem organização (B-O6R-01, §3.8 do plano) — ATO HUMANO

A migração `20260868000000_add_auth_identities` cria a única `SECURITY DEFINER` do repositório
(`public.auth_login_candidates`) com `REVOKE ALL FROM PUBLIC` e **nenhum GRANT** — a ativação é um ato
humano deste runbook, **com a exceção do dono escrita**: se a role do `migrate deploy` for a MESMA que
serve a aplicação, ela nasce DONA da função (EXECUTE implícito de dono — `REVOKE FROM PUBLIC` não o
alcança) e o caminho nasce **ATIVO sem ato humano**. Quem responde é a sonda (`/health/ready` →
`login_without_org`), não este texto.

Passos, na ordem:

0. **Descobrir a role da aplicação PELA CONEXÃO DO PRÓPRIO APP** (`SELECT current_user` via o
   `DATABASE_URL` dos secrets do provedor). Depois do B-SAN3-05 ela é o papel de runtime criado por
   `scripts/db-runtime-role.sh` (default `erp_runtime`) — e o próprio log de boot a nomeia
   (`runtime database role verified` → `session_user`/`current_user`). Ainda assim, confirme pela conexão:
   `inert_no_execute` no log de boot com o GRANT feito = alvo errado.
1. **Conferir `GET /health/ready` ANTES de conceder.** `login_without_org` já `active` = ativação por
   coincidência de credencial (a app é dona da função): decidir explicitamente — manter (registrado em
   ata) ou reverter com `ALTER FUNCTION public.auth_login_candidates(text) OWNER TO <role_dona>`
   (`REVOKE` **não** desfaz privilégio de dono).
2. **Criar a role dona dedicada:** `CREATE ROLE <role_dona> NOLOGIN BYPASSRLS;` — **SEM MEMBROS**. Ela é
   um objeto de privilégio novo: BYPASSRLS + SELECT nas fontes.
3. `ALTER FUNCTION public.auth_login_candidates(text) OWNER TO <role_dona>;` (quem executa o comando
   precisa ser membro da role destino).
4. `GRANT SELECT ON public.users, public.local_auth_credentials, public.tenants TO <role_dona>;`
5. `GRANT EXECUTE ON FUNCTION public.auth_login_candidates(text) TO <role do passo 0>;` — com o papel de
   runtime do B-SAN3-05: `GRANT EXECUTE ON FUNCTION public.auth_login_candidates(text) TO erp_runtime;`
   (o script do papel **não** concede este EXECUTE: é decisão sua, em ata) → **restart** → conferir
   `/health/ready` (`login_without_org: "active"`).
6. **Discriminantes pós-ativação** (o canal do backfill em ambiente — o `prisma migrate deploy` DESCARTA
   warnings [medido]; o RAISE WARNING vai ao log do SERVIDOR): usuários sem vínculo = 0 · eventos
   `'backfill'` == vínculos · identidades órfãs = 0 · dono efetivo da função (`pg_proc.proowner`) com
   `rolsuper`/`rolbypassrls` · **membros da role dona = 0 (`pg_auth_members`) — medido, não presumido** ·
   **dono efetivo das TRÊS tabelas de identidade (`pg_class.relowner` de `auth_identities`,
   `auth_identity_links`, `auth_identity_link_events`) ≠ role da aplicação — medido na ativação.**
   Este último é o que sustenta o append-only da trilha (M-1, ciclo 2 do B-O6R-01): o DONO da tabela,
   mesmo NOSUPERUSER, desliga o trigger com `ALTER TABLE … DISABLE TRIGGER`; se quem migra é quem
   serve, a aplicação nasce dona e a trilha deixa de ser prova — a inviolabilidade é da topologia
   dono ≠ app, não do trigger. Saída registrada na ata de ativação.
7. **Smoke do caminho anônimo:** `POST /api/v1/auth/login` sem `tenantId` com uma credencial válida → 200.

**PROIBIÇÃO:** `GRANT <role_dona> TO <role_da_app>` — **NUNCA**: daria à app `SET ROLE` para uma role com
BYPASSRLS e SELECT nas fontes — as 62+ políticas FORCE contornadas de uma vez (é o "nunca dar BYPASSRLS
ao app_user" pela porta dos fundos). O discriminante do passo 6 o mede.

**Ordem de ativação de staging (§6.1 do plano):** o smoke de staging faz login **sem `tenantId`** e
"vermelho = deploy inválido"; staging verde é pré-requisito da trava de produção ⇒ **a função elevada é
ativada (este runbook) ANTES de `STAGING_DEPLOY_ENABLED`**. Não é escolha por env — é sequência.
`SMOKE_TENANT_ID` nos scripts de smoke é ferramenta de smoke MANUAL do operador (os steps dos workflows
não mapeiam a env — inalcançável nos pipelines); **defini-la desliga o único canário em-ambiente do
caminho anônimo** — escolha consciente, nunca herdada. Semântica da luz: desfechos definitivos são
instantâneo de boot (mudança pós-boot exige restart; "reinicie e confira"); desfechos transitórios
(banco fora no arranque) re-avaliam a cada leitura do `/health/ready` (intervalo mínimo 60s).
- **RPO/RTO:** RPO **<= 24h** com o dump diario (perda maxima de 1 dia). Para **RPO sub-24h**, ATIVAR o
  **PITR/WAL nativo** do Postgres gerenciado (R2 do D-INFRA-PROVIDER) — trilha de hand-off separada. O dump S3 e a
  copia **portavel/off-provider**; o PITR e a copia de **baixo RPO**. A missao exige AMBOS. **RPO<=24h e decisao
  de NEGOCIO a ratificar** (aceitavel para MVP? um ERP financeiro/OS pode exigir menos — nesse caso PITR e
  pre-go-live, nao ativacao futura).

### Uptime / alerta (quem e alertado)
- **`.github/workflows/uptime-check.yml`** — cron `*/5`, dois jobs (staging/prod) gated por
  `vars.STAGING_HEALTH_URL`/`vars.PROD_HEALTH_URL` != ''. Roda `scripts/uptime-check.mjs` (GET `/health`;
  status != 200/timeout = down → run vermelho → **notificacao nativa do GitHub**).
- **Probe do worker de jobs (B-O6R-05, OPCIONAL e INERTE por padrao).** Se — e somente se — existir a
  repo variable `STAGING_WORKER_HEALTH_URL`/`PROD_WORKER_HEALTH_URL`, o mesmo script faz uma segunda
  probe em `/health/worker`. **Sem a variable o comportamento e o de hoje, byte a byte:** nenhuma
  requisicao extra, nenhuma linha extra de log, mesmo codigo de saida (provado por execucao comparada
  contra a versao anterior do script). A probe **le o CORPO** e so aceita `status:"up"` — `starting` e
  `not_expected` respondem **HTTP 200**, e `not_expected` e justamente o processo que subiu **sem**
  worker (`Ω6R-DIN-006`): olhar o status HTTP daria verde exatamente nele. **A URL vem da variable e
  NUNCA e impressa — nem o host** (o rotulo no log e a palavra fixa `worker`).
- **Falso positivo conhecido, declarado em vez de escondido:** uma probe que caia nos ~90s seguintes a
  um deploy pode ler `starting` e alertar. A janela e coberta pelo smoke pos-deploy (que faz polling de
  ate 120s antes de validar o deploy) e pela execucao seguinte do cron, 5 min depois.
- **Limitacoes aceitas p/ MVP (dossie de ativacao):** o schedule do Actions atrasa/pula sob carga (NAO e
  sub-minuto nem multi-PoP); o alerta nativo NAO tem on-call/ACK/escalonamento; o schedule **auto-desabilita
  apos 60d** sem atividade no repo (confirmar vivo). O custo US$0 do cron depende de o repo ser **PUBLICO**
  (minutos ilimitados) — se virar PRIVADO, `*/5` passa a custar: reduzir cadencia ou migrar para monitor
  sintetico (Better Stack FREE, upgrade documentado no PD-INFRA-2).

### Runbook — estorno de merge de identidade de veiculo (unmerge-admin) e um estorno PARCIAL (Omega-VID PR-04)
O merge de duas `ThirdPartyVehicleIdentity` (identidade de veiculo de TERCEIRO no modulo de custodia/patios) e,
na pratica, **irreversivel** e mexe em custodia de bem de terceiro — trate como operacao rara, manual e auditada.
O `POST /vehicle-identities/:id/unmerge-admin` (permissao **platform-only** `platform:vehicle-identity-unmerge:manage`
— so `super_admin`/`platform_admin`) existe para o caso excepcional de um merge indevido, mas reverte **apenas o
vinculo de identidade**, NAO os processos movidos:

- **O que o unmerge-admin FAZ:** volta a identidade mesclada de `confidence='MERGED'` para a **confidence
  ORIGINAL** (PROVISIONAL ou CONFIRMED, restaurada do `snapshot_before` do MergeEvent — nunca rebaixa
  silenciosamente), zera `canonical_identity_id`, e grava um novo MergeEvent `[UNMERGE]` (a trilha e append-only).
- **O que o unmerge-admin NAO FAZ:** NAO remigra os `impound_processes.identity_id` que o merge original moveu
  para o alvo. Nao e possivel reconstruir com seguranca **quais** processos eram originais desta identidade sem o
  snapshot completo do estado de todos os processos no momento do merge (um processo pode ter sido movido por
  merges subsequentes tambem). A identidade estornada volta **VAZIA**.
- **Aviso ao operador (item 4 da junta de revisao):** a resposta do unmerge-admin traz `strandedProcessCount` = o
  numero de processos que o merge original moveu e que continuam apontando para o alvo. O `snapshot_before` do
  MergeEvent de MERGE guarda `movedProcessCount` **e** `movedProcessIds` — use-os para saber exatamente quais
  processos religar.
- **Correcao de processo = acao manual explicita.** Depois do unmerge, se for necessario devolver processos a
  identidade estornada, faca-o deliberadamente (ex.: um PATCH controlado do vinculo de cada processo, com
  registro), conferindo os `movedProcessIds` do MergeEvent original. Nunca automatize essa remigracao as cegas.
- **Integridade de grafo:** merges opostos concorrentes NAO podem criar ciclo (`A.canonical=B` E `B.canonical=A`)
  — ha lock pessimista (`SELECT ... FOR UPDATE`) no merge; uma corrida resulta em `409 merge_conflict_retry` no
  segundo, nunca em corrupcao. O CHECK `canonical_biconditional_chk` garante no banco que `canonical_identity_id`
  so existe quando `confidence='MERGED'`.

## Mapa base (Amazon Location) — política de conteúdo (29/12, B-MAPA-AWS F4)

O navegador só fala com o mapa base da Amazon Location, com a chave de mapa (`VITE_AWS_LOCATION_MAP_KEY`,
restrita ao domínio) e a região (`VITE_AWS_LOCATION_REGION`). Sem a chave, as telas mostram o esquema
simples. Onde houver Content-Security-Policy, liberar:

- `connect-src` e `img-src`: `https://maps.geo.sa-east-1.amazonaws.com`
- `worker-src`: `blob:` (o MapLibre cria o worker a partir de um blob)

## Navegação do app pela AWS: ligar e voltar atrás

Nasce desligada. Ligar exige autorização do dono e três partes: a chave de rotas, a configuração do servidor e a
escolha do grupo econômico no painel. Nenhuma delas liga o mapa web, a geocodificação ou o endereço pela posição.

| Variável | Valor | Tipo |
|---|---|---|
| `MOBILE_NAVIGATION_AWS_ENABLED` | `true` | ambiente |
| `MOBILE_NAVIGATION_AWS_SERVER_KEY` | chave só de cálculo de rota | segredo |
| `AWS_LOCATION_MOBILE_MAP_KEY` | chave só de mapa, presa ao aplicativo | segredo |
| `AWS_LOCATION_REGION` | região das duas chaves | ambiente |
| `MOBILE_NAVIGATION_AWS_TENANT_IDS` | UUIDs das organizações liberadas, separados por vírgula | ambiente |
| `MOBILE_NAVIGATION_CAP_PER_TENANT_DAY` | teto por pátio ativo | ambiente |
| `MOBILE_NAVIGATION_CAP_GLOBAL_DAY` | teto de todas as organizações somadas; é a trava que vale. Só dígitos: `1000`, nunca `1.000`, que vira 1 | ambiente |
| `MOBILE_NAVIGATION_MIN_INTERVAL_SECONDS` | `5`. O padrão, 30, é igual ao do app e faz ele gastar recálculos à toa | ambiente |

Em produção, ligada, o servidor recusa subir sem uma das duas chaves, com região inválida, com duas chaves iguais
(rota, mapa e `AWS_LOCATION_SERVER_KEY` são sempre distintas) ou com um dos tetos em zero. UUID inválido na lista recusa
subir em qualquer ambiente. A recusa derruba a subida da API inteira, não só da navegação.

**A lista decide quem usa.** O grupo escolhido no painel não basta: a organização precisa estar também em
`MOBILE_NAVIGATION_AWS_TENANT_IDS`. Organização que entre depois no grupo fica desligada, sem mapa e com 409 na rota.
Lista vazia = ninguém, e "Tudo AWS" aparece indisponível. O painel mostra o modo do grupo, não a lista.

**Antes de ligar**
1. Publicar a versão do servidor que tem estas variáveis, ainda sem elas. Nada muda.
2. Criar e **conferir** na AWS os alarmes do serviço de mapas (rotas da chave de rota e blocos da chave de mapa) e o
   orçamento, com aviso chegando a alguém. Os blocos de mapa não têm outra proteção, e uma chave de rota usada fora do
   servidor não passa pela trava diária.
3. Conferir a política de despejo do Valkey (`maxmemory-policy`): precisa ser `noeviction`. Com qualquer outra, falta de
   memória pode apagar o contador do dia e liberar o teto de novo. Se não for, não ligar.
4. Em **Mapa do app** (`GET /platform/mobile-navigation`), conferir o `mode` **gravado** de cada grupo, não só o
   `effective_mode`. Todos precisam estar em `off`: grupo gravado como `aws` passaria a valer com a configuração.
5. Dar à execução da tarefa leitura só dos dois segredos novos. Sem isso a tarefa nova não inicia.
6. **Provar que as chaves não estão trocadas**, lendo cada valor do segredo ligado à sua variável, sem exibi-lo:
   - `describe-key` de cada uma: a de rota só permite `geo-routes:CalculateRoutes`; a de mapa, só `geo-maps:GetTile`, e
     presa ao aplicativo;
   - a chave do mapa é recusada ao calcular rota, com a identificação do aplicativo no pedido (sem ela a recusa não prova
     a ação);
   - a chave de rota é recusada ao pedir um bloco de mapa.
   Se uma das duas passar, parar. O servidor não percebe a troca, e a chave de rota iria para os celulares.

**Ligar**
1. Anotar a revisão em uso. Registrar a nova com a tabela acima, só com as organizações autorizadas na lista. Conferir que
   `AWS_LOCATION_ROUTES_ENABLED`, `GEOCODING_ENABLED` e `AWS_LOCATION_AUTOCOMPLETE_ENABLED` seguem ausentes ou `false`.
2. Esperar a tarefa nova ficar estável por até **10 minutos**. Se não ficar, **voltar na hora, à mão**, para a revisão
   anotada: com o disjuntor de publicação desligado, a AWS repete a tentativa sem parar e não volta sozinha.
3. Conferir que "Tudo AWS" está disponível no painel e que todos os grupos seguem em `off`.
4. Escolher "Tudo AWS" só no grupo autorizado, com motivo. Fica na auditoria. Vale no pedido seguinte, sem reiniciar.
5. No celular, fechar o app por completo e abrir de novo. A OS precisa de posição de coleta e de destino, e a
   organização, de ao menos um pátio ativo (sem pátio, o teto é zero e a resposta é 429).
6. A **primeira rota real é prova**: uma chamada, com a resposta conferida contra o tradutor e guardada sem a chave. Se ela
   vier em forma diferente (503 com a chamada contada na AWS), voltar o grupo para "Desligado".
7. Provar o isolamento: uma organização fora da lista recebe `navigation.mode = off` e `map_style_url = null`, e a rota
   responde 409.

**Voltar atrás**, do mais rápido ao mais amplo:
1. Painel: "Desligado" no grupo. A próxima rota já responde 409. Quem está navegando termina com a rota carregada, e o
   mapa para quando o app é reaberto.
2. `MOBILE_NAVIGATION_AWS_ENABLED=false` ou lista vazia, em nova revisão, ou a volta à revisão anotada. A escolha do grupo
   continua gravada: desligue também no painel, ou ela volta quando a configuração voltar.
3. Chave vazada: apagar a chave na AWS com `delete-key --force-delete` (sem isso, chave ainda válida não é apagada) e
   fazer o passo 2. É o único jeito de parar o mapa na hora, porque o celular busca o mapa direto na AWS.

Não há dado a desfazer.

**Avisos da AWS.** A rota pode vir com aviso, por exemplo `ViolatedTurnRestriction`. O servidor registra só o código
("avisos do serviço de rotas") e entrega a rota, porque a documentação da AWS não diz quais códigos significam rota
proibida: ela manda avaliar os de impacto alto. Olhar esse registro no teste de rua.

**Rotatória e instalador.** Nada aqui exige instalador novo. A rotatória atravessada num passo só chega ao aplicativo já
instalado como "Entre na rotatória", com a via seguinte na voz e a seta do lado. A AWS não manda o número da saída nesse
tipo de passo, então ele não é falado. Falar também o lado dependeria de instalador novo.

**Limites da trava.** A reserva é contada no Redis antes de cada rota, e sem resposta dele a rota não é pedida. O dia vira
à meia-noite de São Paulo. Apagar o Redis, ou despejar a chave por falta de
memória, zera a contagem do dia. Os blocos de mapa não passam pelo servidor e não têm
teto aqui: o controle deles é o alarme na AWS.

#### Operação de campo no navegador (guincho e pátio)

A decisão de 01/01 determina UMA página de login web para guincheiro,
autoridade e operador de pátio; essa decisão prevalece sobre a separação de
páginas descrita na receita histórica acima. A frente web3 integra os três
perfis, partindo desta base `lib/main_field_web.dart`, sem inicializar o Android.
O job `field-web` testa a base de campo, monta o pacote e confere as entradas
reais do compilador, recusando Drift/SQLite, FFI e a entrada Android. Não há
publicação automática: a URL HTTPS pública e a junção dos três perfis precisam
estar aprovadas antes de ligar o endereço.

O login usa as mesmas rotas `/api/v1/auth/login`, `/auth/refresh`,
`/auth/active-tenant` e `/auth/logout` do app (todas sob `/api/v1`). O bootstrap
é `/api/v1/mobile/bootstrap`. O servidor decide o acesso e o pátio; a página
não deriva permissão do nome do papel. Tokens, bootstrap, organizações e
preferências vivem somente na memória da aba. Recarregar ou fechar a aba
exige entrar novamente. Sem internet a página avisa; não há fila de gravação,
cache de respostas autenticadas, evidências persistidas ou sucesso presumido.
O botão Sair limpa a aba imediatamente e tenta revogar no servidor. Se a
revogação não puder ser confirmada, informa isso sem conservar o token.

Use a mesma política do navegador da autoridade: HTTPS, origens explícitas
sem curinga, CSP com recursos locais, `frame-ancestors 'none'`, `no-referrer`,
`nosniff`, HSTS e respostas autenticadas `Cache-Control: private, no-store`,
inclusive nos erros. Não habilite credenciais CORS. O preflight da API deve
permitir `content-type` e `authorization`. Inclua somente a origem aprovada
em `CORS_ORIGIN`, preservando as origens existentes. Esta base de campo não
usa o portal. Na junção web3, a autoridade continua usando a origem HTTPS
explícita do portal e sua lista `PORTAL_CORS_ORIGIN`, conforme a receita
histórica; inclua ali a origem aprovada da porta única, sem curinga.

Para ensaiar somente a base de campo, monte com Flutter 3.47.5,
`ERP_ENV=production`, `ERP_AUTH_MODE=remote` e
`API_BASE_URL` como origem HTTPS canônica sem caminho ou barra final:

```bash
cd mobile/flutter_app
flutter pub get
flutter build web --release --no-pub -t lib/main_field_web.dart --csp --no-web-resources-cdn \
  --dart-define=ERP_ENV=production --dart-define=ERP_AUTH_MODE=remote \
  --dart-define="API_BASE_URL=$API_BASE_URL"
node lib/field_web/prepare_bundle.mjs
node --test test/field_web/field_web_bundle.test.mjs
```

Após a junção web3, sirva o pacote único `build/web/` no endereço aprovado,
com as mesmas receitas
`web_server/Dockerfile`, `nginx.conf.template` e
`security-headers.conf.template` da autoridade. Para essa receita compartilhada,
o argumento histórico `AUTHORITY_WEB_ORIGIN` recebe a origem HTTPS aprovada
da porta única. No ensaio desta base de campo, `API_BASE_URL` e
`PORTAL_BASE_URL` recebem ambos a origem da API, limitando `connect-src` à API
e à própria origem. Na montagem web3, passe também `PORTAL_BASE_URL` ao
Flutter e configure a origem real do portal na CSP para a parte da autoridade.
Não publique dois pacotes Flutter, caches ou service workers concorrentes no
mesmo escopo: a porta única recebe um só pacote e um só worker.
`prepare_bundle.mjs` troca apenas os rótulos e o prefixo do cache estático da
cópia compilada; não altera as fontes da autoridade. O service worker só
guarda a casca estática e fontes. Rotas usam fragmento: acesso direto e Voltar
não transportam identificadores nem tokens na URL. Para publicar sob caminho,
termine a URL com `/` e retire o prefixo somente no ingresso, como na autoridade.

Antes de liberar, conclua a junção web3 dos três perfis. Integre os providers
de destinos de `field_web_destinations.dart`
com `FieldTowWebHomeScreen` (campoweb) e `YardOperationHomeScreen` (patapp),
passando o cliente autenticado, as permissões e `access.yard` da sessão viva.
Os providers nascem fechados até essa junção. As operações devem usar o cliente
e a verificação de conectividade recebidos, sem armazenamento no navegador.
Confirme em navegador a 390×812: login, escolha de organização e operação,
recusa de conta sem acesso, renovação, sessão revogada, saída e Voltar,
sem dados sensíveis em storage/cache/histórico. A confirmação de cadastro do
segundo fator, atualização de senha provisória e dados pessoais acontece nos
canais de conta já existentes; sessões restritas não abrem as operações.
Faça o teste de fotos e assinatura da frente operacional mantendo a política
da autoridade; qualquer nova permissão de dispositivo requer receita explícita
antes da publicação. Para voltar, retire a rota do ingresso e só a origem
CORS acrescentada para ela, preservando as anteriores.
