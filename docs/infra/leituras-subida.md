# Leituras prévias de subida — B-DEPLOY-ACESSOS-INICIAIS (saldo)

Três travas de deploy que precisam de uma leitura prévia pronta para rodar **antes da troca do serviço**,
na janela de produção. A ferramenta é `scripts/deploy-leituras-previas.ts`:

```bash
node --import tsx scripts/deploy-leituras-previas.ts --sem-alcance [--banco erp]
node --import tsx scripts/deploy-leituras-previas.ts --patio-sem-filial [--banco erp]
node --import tsx scripts/deploy-leituras-previas.ts --frota-fechada [--banco erp]
node --import tsx scripts/deploy-leituras-previas.ts --todas [--banco erp]
```

- Lê `DATABASE_URL` do ambiente.
- Só leitura: exige um papel com `rolsuper`/`rolbypassrls` (o `erp_admin` da janela serve), abre uma
  transação `REPEATABLE READ READ ONLY` e usa `SET LOCAL row_security = off`.
- `--banco` confere `current_database()` e trava se apontar para outro banco.
- Saída: JSON com `leitura`, `total` e `linhas`. Código de saída `0` = vazia (trava aberta), `1` = há
  linha (trava fecha), `2` = não mediu (`NAO_MEDIU`).

## P-DEPLOY-SEM-ALCANCE

**O que é:** quem está ativo, sem linha de alcance gravada (`user_access_scopes`) **e** sem filial
(`users.branch_id`) deixa de ver pátios e processos quando o alcance por pátio passa a valer
(`user-access-scope.ts` — sem linha a pessoa herda a filial; sem linha e sem filial, não vê nada).

**Leitura:** `--sem-alcance` lista cada pessoa nessa condição. Antes de abrir o balcão, **cada uma**
recebe alcance aprovado pela ferramenta de acessos (`scripts/acessos-iniciais.ts --gravar`).

```sql
SELECT u.tenant_id AS organizacao, u.id AS pessoa
  FROM users u
  JOIN tenants t ON t.id = u.tenant_id
  LEFT JOIN user_access_scopes s ON s.tenant_id = u.tenant_id AND s.user_id = u.id
 WHERE u.status = 'active' AND t.status = 'active' AND t.slug <> 'platform'
   AND s.id IS NULL AND u.branch_id IS NULL
 ORDER BY 1, 2;
```

**Zero = liberado.** Ninguém deve voltar aqui sem ser alguém aprovado como `SEM_PATIO` com motivo.

## P-DEPLOY-PATIO-SEM-FILIAL

**O que é:** a migração `20270110141500_yard_branch_required` faz `ALTER TABLE yards ALTER COLUMN
branch_id SET NOT NULL`. Se houver pátio com `branch_id` nulo, a migração **aborta** no meio da janela.

**Leitura:** `--patio-sem-filial` lista os pátios sem filial antes da subida. Se voltar linha, regularize
a filial do pátio (ou o mapeamento) antes de migrar.

```sql
SELECT y.tenant_id AS organizacao, y.id AS patio
  FROM yards y
 WHERE y.branch_id IS NULL
 ORDER BY 1, 2;
```

**Zero = liberado.** Numa base já migrada a coluna é `NOT NULL`, então a leitura volta vazia por construção.

## P-DEPLOY-FROTA-FECHADA

**O que é:** no primeiro dia a Frota nasce fechada para todos, inclusive o administrador da organização
(`20261216160000`; `vehicle.routes.ts`). Só o Admin da Plataforma libera pessoa por pessoa. Qualquer
liberação de tela ainda aberta poria a Frota no ar sem controle.

**Leitura:** `--frota-fechada` lista as liberações individuais ativas (allow, não revogadas) das telas de
Frota e de localização.

```sql
SELECT g.tenant_id AS organizacao, g.user_id AS pessoa, p.key AS tela
  FROM user_permission_grants g
  JOIN permissions p ON p.id = g.permission_id
 WHERE g.effect = 'allow' AND g.revoked_at IS NULL
   AND (p.key IN ('screen:registry.vehicles', 'screen:telemetry.rastreamento', 'screen:telemetry.quilometragem')
        OR p.key LIKE 'screen:fleet.%')
 ORDER BY 1, 2, 3;
```

**Zero = liberado.** Se houver linha, é liberação legada a conferir com o dono (quem deve enxergar a Frota
e por que), antes da subida.

## Fontes

- `plano-B-DEPLOY-ACESSOS-INICIAIS.md` §2 (A-1/A-2, F-3) e §3.5 (quando roda).
- `plano-B-DEPLOY-PROD-MAIN.md` fase D (L4/A2+L15, L6/F3+L15).
- `pendencias-por-bloco.md:1406` (SEM-ALCANCE e FROTA-FECHADA) e `:2554` (PATIO-SEM-FILIAL).
- Prova com dado sintético: `tests/b-deploy-leituras-previas-db.test.ts` (roda no job Postgres do CI).