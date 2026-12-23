// B-EMAIL-SES — guardas estáticas do bloco.
//   T-01 · CA-01 — uma dependência só: o conjunto de dependências diretas é o medido em origin/main 9fcf7ddc5 (14 +
//                  8 de desenvolvimento) mais `@aws-sdk/client-sesv2`, e o lock resolve 3.1063.0.
//   T-10 · CA-10 — porta única: só `src/infra/email/ses-email-sender.ts` importa o SDK do SES.
// Vermelho-controle: M-01 (`nodemailer` no package.json) e M-10 (import do SDK na entrega).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();

const DEPENDENCIES_MEASURED = [
  "@aws-sdk/client-s3",
  "@aws-sdk/s3-request-presigner",
  "@prisma/adapter-pg",
  "@prisma/client",
  "busboy",
  "cors",
  "dotenv",
  "express",
  "helmet",
  "jimp",
  "jose",
  "pino",
  "pino-http",
  "zod",
];
const DEV_DEPENDENCIES_MEASURED = [
  "@playwright/test",
  "@types/busboy",
  "@types/cors",
  "@types/express",
  "@types/node",
  "prisma",
  "tsx",
  "typescript",
];

test("T-01 · CA-01: dependências adicionais ficam no SES e no ZIP autorizado", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.deepEqual(
    Object.keys(pkg.dependencies).sort(),
    [...DEPENDENCIES_MEASURED, "@aws-sdk/client-sesv2", "archiver"].sort(),
  );
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), [...DEV_DEPENDENCIES_MEASURED, "@types/archiver"].sort());
  assert.equal(pkg.dependencies["@aws-sdk/client-sesv2"], "^3.1063.0");
  assert.equal(pkg.dependencies.archiver, "8.0.0");
  assert.equal(pkg.devDependencies["@types/archiver"], "8.0.0");

  const lock = JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8")) as {
    packages: Record<string, { version?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>;
  };
  assert.equal(lock.packages["node_modules/@aws-sdk/client-sesv2"]?.version, "3.1063.0");
  assert.equal(lock.packages[""]?.dependencies?.["@aws-sdk/client-sesv2"], "^3.1063.0");
  assert.equal(lock.packages[""]?.dependencies?.archiver, "8.0.0");
  assert.equal(lock.packages[""]?.devDependencies?.["@types/archiver"], "8.0.0");
});

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listTs(full));
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("T-10 · CA-10: só src/infra/email/ses-email-sender.ts importa @aws-sdk/client-sesv2", () => {
  const importers = listTs(path.join(ROOT, "src"))
    .filter((file) => readFileSync(file, "utf8").includes("@aws-sdk/client-sesv2"))
    .map((file) => path.relative(ROOT, file).split(path.sep).join("/"));
  assert.deepEqual(importers, ["src/infra/email/ses-email-sender.ts"]);
  const runtime = readFileSync(path.join(ROOT, "src/modules/auth/auth-runtime.ts"), "utf8");
  assert.equal(runtime.includes("@aws-sdk/"), false);
  assert.ok(runtime.includes("createTransactionalEmailSender"), "a composição monta a entrega pela porta única");
});
