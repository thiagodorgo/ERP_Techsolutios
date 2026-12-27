import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = (file: string) => readFileSync(join(root, file), "utf8");
const files = ["src", "scripts"].flatMap((dir) =>
  readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(?:[cm]?[jt]s|sql)$/.test(file))
    .map((file) => dir + "/" + file.replaceAll("\\", "/")),
);

const writer = /\.(?:priceTable|tariff)\s*\.\s*(?:create(?:Many(?:AndReturn)?)?|update(?:Many(?:AndReturn)?)?|upsert|delete(?:Many)?)\s*\(/g;
const unguardedSql = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|COPY)\s+(?:"?public"?\s*\.\s*)?"?(?:price_tables|tariffs)\b/gi;

test("N8: cada escritor Prisma obtém a trava exclusiva antes da escrita", () => {
  let writerCount = 0;
  for (const file of files) {
    const content = source(file);
    assert.deepEqual([...content.matchAll(unguardedSql)].map((hit) => hit[0]), [], file);
    for (const match of content.matchAll(writer)) {
      writerCount++;
      const precedingLines = content.slice(0, match.index).trimEnd().split(/\r?\n/);
      assert.match(
        precedingLines.at(-2) ?? "",
        /^\s*await acquirePricingLock\(this\.client, input\.tenantId, "exclusive"\);$/,
        file + ": " + match[0],
      );
    }
  }
  assert.ok(writerCount >= 4, "create e update nos dois repositórios");
});

test("N8: a conferência usa a trava compartilhada e relê a tarifa", () => {
  for (const file of files) {
    assert.doesNotMatch(source(file), /\bLOCK\s+TABLE\s+(?:"?public"?\s*\.\s*)?"?price_tables\b/i, file);
  }
  assert.match(source("src/modules/release/legacy-billed-period-check-prisma.repository.ts"),
    /lockTariff:\s*\(\)\s*=>\s*acquirePricingLock\(tx, input\.tenantId, "shared"\)/);
  assert.match(source("src/modules/release/legacy-billed-period-check-item.ts"),
    /await ports\.lockTariff\(tariff\);\s*const current = await ports\.resolveTariff\(tariffQuery\)/);
});

test("N8: os dois modos usam a mesma chave, com nome fixo e organização", () => {
  const key = source("src/modules/price-tables/pricing-lock.ts");
  assert.match(key, /const key = `pricing:tables-and-tariffs:\$\{tenantId\.toLowerCase\(\)\}`;/);
  assert.match(key, /return acquireScopedTransactionLock\(tx, key, mode\);/);

  const sql = source("src/database/financial-period-lock.ts");
  assert.match(sql, /pg_advisory_xact_lock_shared\(hashtextextended\(\$\{key\}, 0\)\)/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\(\$\{key\}, 0\)\)/);
});
