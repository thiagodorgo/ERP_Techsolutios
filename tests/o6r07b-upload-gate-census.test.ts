import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// B-O6R-07b (Ω6R-SEC-004) · §3.6 do plano, com o ALCANCE emendado pelo E1·7 — CENSO PERMANENTE.
// Precedentes do idioma: `financial-entry-link-census.test.ts`, `db-catalog-write-guard.test.ts`,
// `seed-guard.test.ts`.
//
// O QUE ESTE ARQUIVO É, E O QUE NÃO É (a fronteira que o E1·7 mandou escrever, para o próximo bloco não
// herdar uma garantia que não existe):
//
//   camada 1 — TIPO (build): quem chamar `save()` dos 2 providers de checklist SEM `verification` falha o
//              `tsc` (B-EVIDENCIA-DURAVEL: o `store()` do provider de evidência saiu; a foto do app grava
//              pelo `save()` da D-014). Não alcança `tests/**` (fora do tsconfig), `.js`/`.mjs` em `src/`,
//              `scripts/**`, nem quem escreva bytes sem passar por provider nenhum.
//   camada 2 — RUNTIME (providers): `assertUploadVerification` nos 2 `save`. Pega teste, JS e
//              cast. Não alcança quem escreve fora dos providers.
//   camada 3 — ESTE CENSO: **tripwire de TEXTO, não prova**. Pontos cegos DECLARADOS: acesso dinâmico
//              (`fs[nome]`), alias de import (`import * as x from "node:fs"` + `x.writeFile`), e
//              código em `scripts/`. Um quinto LEITOR de `getObject` também não é pego — o censo cobre
//              ESCRITA, não leitura (nota residual R2·3 do `critico-adversarial`).
//
// A mensagem de falha de cada cláusula cita ESTE plano: quem alargar a lista sabe o que está alargando.

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.join(here, "..", "src");

/** Os 6 parsers de multipart, nominais. Um sétimo que apareça derruba a C1 (mutação M-B5).
 * B-RDV-COMPROVANTE: a V6 (comprovante de despesa) entra NOMINAL — espelho da via mobile. */
const PARSER_ALLOWLIST = [
  "modules/attachments/attachment.storage.ts",
  "modules/checklists/checklist-attachment.storage.ts",
  "modules/damages/damage-attachment.storage.ts",
  "modules/expense-management/expense-receipt.routes.ts",
  "modules/mobile/mobile-evidence-upload.ts",
  "modules/work-orders/work-order-attachment.storage.ts",
] as const;

/** Os 3 escritores de blob: os 2 provedores da D-014 e o object-store da peça legada (escritor verificado).
 * B-EVIDENCIA-DURAVEL: `modules/evidence/evidence-storage.ts` saiu da lista — a foto do app passou a gravar pelo
 * provedor da D-014, e o provedor local protegido (que gravava no diretório temporário do sistema) saiu do código. */
const WRITER_ALLOWLIST = [
  "modules/checklists/storage/local-checklist-storage.provider.ts",
  "modules/checklists/storage/s3-checklist-storage.provider.ts",
  // 3º escritor: o object-store da peça legada (B-LEG-M02-15) — escritor verificado legítimo,
  // `assertUploadVerification` em :93 antes de writeFile :100 (Local) e em :247 antes de PutObjectCommand :261 (S3).
  "modules/legacy-import/media/legacy-media-object-store.ts",
] as const;

/** B-GRV-MIGRACAO-MIDIA: exceção ESTREITA, fora da allowlist de escritores (que segue com 3). O arquivo abaixo
 * NÃO grava bytes: constrói um `UploadPartCommand` só para ASSINAR o link temporário (getSignedUrl, 1 h) da
 * parte, e o cliente envia os bytes direto ao armazenamento. A conferência é a do próprio bloco (hash e tamanho
 * no `complete`, estado `verifying`). A exceção vale só para esse padrão, nesse arquivo; a C5c trava a forma. */
const PRESIGN_ONLY: Readonly<Record<string, readonly string[]>> = {
  "modules/legacy-import/media/legacy-media-multipart-upload.ts": ["UploadPartCommand"],
};

/** B-GRV-LEILAO-ENVIO-SEGURO: exceção nominal para o ZIP GERADO pelo servidor, nunca recebido de upload.
 * O job só materializa o stream do `archiver` na área de staging configurada; o store é a única fronteira que
 * persiste esse mesmo arquivo no provedor local ou S3. A C5d trava arquivos e operações exatas. */
const GENERATED_ARTIFACT_WRITES: Readonly<Record<string, readonly string[]>> = {
  "modules/auction/auction-lot-artifact-store.ts": ["createWriteStream(", "PutObjectCommand"],
  "modules/auction/auction-lot-send.job.ts": ["createWriteStream("],
  // Recibo do ensaio da carga: JSON gerado pelo servidor, já sem dado pessoal, e com `wx` (nunca sobrescreve).
  "modules/legacy-import/rehearsal-receipt.ts": ["writeFile("],
};

const WRITE_PATTERNS = [
  "writeFile(",
  "writeFileSync(",
  "appendFile(",
  "appendFileSync(",
  "copyFile(",
  "copyFileSync(",
  "createWriteStream(",
  "PutObjectCommand",
  "UploadPartCommand",
  "fs.promises.",
] as const;

type SourceFile = { readonly relativePath: string; readonly code: string };

let cache: readonly SourceFile[] | undefined;

/**
 * Todo `.ts` de `src/**`, com COMENTÁRIOS REMOVIDOS. Sem isso o censo acusaria a si mesmo: os
 * comentários deste bloco citam `new NoopEvidenceScanner(` de propósito, ao explicar por que ele morreu.
 * Um censo que não distingue código de comentário obriga a inchar a allowlist — e allowlist inchada é
 * exatamente como um guard deixa de guardar.
 */
async function sourceFiles(): Promise<readonly SourceFile[]> {
  if (cache) return cache;
  const entries = await readdir(srcRoot, { withFileTypes: true, recursive: true });
  const files: SourceFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const absolute = path.join(entry.parentPath ?? entry.path, entry.name);
    const relativePath = path.relative(srcRoot, absolute).split(path.sep).join("/");
    files.push({ relativePath, code: stripComments(await readFile(absolute, "utf8")) });
  }
  cache = files;
  return files;
}

function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split("\n")
    .map((line) => {
      // Remove `//` fora de string/template. Heurística conservadora: só corta quando as aspas antes do
      // `//` estão balanceadas — na dúvida, mantém a linha (falso-positivo é preferível a furo).
      const index = line.indexOf("//");
      if (index < 0) return line;
      const before = line.slice(0, index);
      const balanced = (char: string): boolean => (before.split(char).length - 1) % 2 === 0;
      return balanced('"') && balanced("'") && balanced("`") ? before : line;
    })
    .join("\n");
}

function filesMatching(files: readonly SourceFile[], needle: string | RegExp): readonly string[] {
  const test_ = (code: string): boolean => (typeof needle === "string" ? code.includes(needle) : needle.test(code));
  return files.filter((file) => test_(file.code)).map((file) => file.relativePath);
}

// ── C1: os parsers de multipart são os 5 nominais ─────────────────────────────────────────────────

test("C1 censo: todo arquivo de src/** com `Busboy(` está na lista nominal V1–V6", async () => {
  const found = [...filesMatching(await sourceFiles(), "Busboy(")].sort();
  assert.deepEqual(
    found,
    [...PARSER_ALLOWLIST].sort(),
    "Parser de multipart NOVO em src/**. Uma via de bytes que não passe pelo gate único é o achado Ω6R-SEC-004 renascendo — ver B-O6R-07b §3.6 (C1). Se a via é legítima, ligue-a a `verifyUploadContent` e acrescente-a a esta lista NO MESMO PR.",
  );
});

// ── C2: só o gate escaneia ────────────────────────────────────────────────────────────────────────

test("C2 censo: `.scan(` sobre EvidenceScanner só ocorre em upload-gate.ts", async () => {
  const found = [...filesMatching(await sourceFiles(), ".scan(")].sort();
  assert.deepEqual(
    found,
    ["modules/evidence/upload-gate.ts"],
    "Chamada a `.scan(` fora do gate único. O bloco existe porque havia TRÊS chamadas independentes (e duas vias sem nenhuma) — ver B-O6R-07b §3.6 (C2).",
  );
});

// ── C3: só a factory instancia scanner ────────────────────────────────────────────────────────────

test("C3 censo: scanners concretos só são instanciados na factory", async () => {
  const files = await sourceFiles();
  const found = [...filesMatching(files, /new (Noop|Unavailable|ClamAv)EvidenceScanner\(/)].sort();
  assert.deepEqual(
    found,
    ["modules/evidence/evidence-scanner.factory.ts"],
    "Scanner instanciado fora do registro único. Um quarto default privado dizendo 'limpo' é o mecanismo (1) do Ω6R-SEC-004 — ver B-O6R-07b §3.6 (C3).",
  );
});

// ── C4: os helpers de teste do gate não vazam para src ────────────────────────────────────────────

test("C4 censo: identificadores *ForTests do gate/factory não são referenciados em src/** fora do módulo que os define", async () => {
  const files = await sourceFiles();
  const owners: Record<string, string> = {
    createUploadVerificationForTests: "modules/evidence/upload-gate.ts",
    setEvidenceScannerForTests: "modules/evidence/evidence-scanner.factory.ts",
    resetEvidenceScannerForTests: "modules/evidence/evidence-scanner.factory.ts",
  };
  // Os wrappers finos das 3 vias (§3.2) existem para as suítes antigas não mudarem: eles PODEM
  // referenciar `set`/`reset`. O que NUNCA pode vazar é o construtor de marca.
  const wrapperFiles = new Set([
    "modules/attachments/attachment.storage.ts",
    "modules/work-orders/work-order-attachment.storage.ts",
    "modules/mobile/mobile-evidence-upload.ts",
    // B-RDV-COMPROVANTE: wrapper fino da via V6 (configureExpenseReceiptScannerForTests).
    "modules/expense-management/expense-receipt.service.ts",
  ]);
  for (const [identifier, owner] of Object.entries(owners)) {
    const found = filesMatching(files, identifier).filter((file) => file !== owner);
    const offenders = identifier === "createUploadVerificationForTests" ? found : found.filter((f) => !wrapperFiles.has(f));
    assert.deepEqual(
      offenders,
      [],
      `\`${identifier}\` referenciado em src/** fora de ${owner}: ${offenders.join(", ")}. É a porta dos fundos do gate — ver B-O6R-07b §3.6 (C4).`,
    );
  }
});

// ── C5: só os 3 escritores escrevem bytes ──────────────────────────────────────────────────────────

test("C5 censo: padrões de ESCRITA em src/** só nos 3 escritores (tripwire de texto, alcance declarado)", async () => {
  const files = await sourceFiles();
  const offenders: string[] = [];
  for (const pattern of WRITE_PATTERNS) {
    for (const file of filesMatching(files, pattern)) {
      if ((WRITER_ALLOWLIST as readonly string[]).includes(file)) continue;
      if (PRESIGN_ONLY[file]?.includes(pattern)) continue;
      if (GENERATED_ARTIFACT_WRITES[file]?.includes(pattern)) continue;
      offenders.push(`${file} (${pattern})`);
    }
  }
  assert.deepEqual(
    offenders.sort(),
    [],
    "Escrita de bytes fora dos 3 escritores. Quem escreve por fora não passa pela marca de verificação — ver B-O6R-07b §3.6 (C5) e a fronteira do E1·7. Pontos cegos DECLARADOS (não pegos por este guard): acesso dinâmico `fs[nome]`, alias de import, e `scripts/`.",
  );
});

test("C5b censo: a allowlist de escritores tem exatamente 3 arquivos, e todos existem", async () => {
  const files = await sourceFiles();
  const known = new Set(files.map((file) => file.relativePath));
  assert.equal(WRITER_ALLOWLIST.length, 3);
  for (const writer of WRITER_ALLOWLIST) {
    assert.ok(known.has(writer), `escritor da allowlist não existe mais: ${writer}`);
  }
});

test("C5d censo: a exceção do arquivo gerado é nominal e só cobre staging, store e recibo do ensaio", async () => {
  const files = await sourceFiles();
  const known = new Map(files.map((file) => [file.relativePath, file.code]));
  assert.deepEqual(Object.keys(GENERATED_ARTIFACT_WRITES).sort(), [
    "modules/auction/auction-lot-artifact-store.ts",
    "modules/auction/auction-lot-send.job.ts",
    "modules/legacy-import/rehearsal-receipt.ts",
  ]);
  for (const [file, patterns] of Object.entries(GENERATED_ARTIFACT_WRITES)) {
    const code = known.get(file);
    assert.ok(code, `escritor gerado existe: ${file}`);
    for (const pattern of patterns) assert.ok(code.includes(pattern), `${file}: operação esperada ${pattern}`);
    for (const pattern of WRITE_PATTERNS) {
      if (patterns.includes(pattern)) continue;
      assert.equal(code.includes(pattern), false, `${file}: operação não autorizada ${pattern}`);
    }
  }
});

test("C5c censo: a exceção de assinatura só assina — um único UploadPartCommand, passado ao assinador, nunca enviado", async () => {
  const files = await sourceFiles();
  for (const [relativePath, patterns] of Object.entries(PRESIGN_ONLY)) {
    const file = files.find((candidate) => candidate.relativePath === relativePath);
    assert.ok(file, `arquivo da exceção de assinatura não existe mais: ${relativePath}`);
    assert.deepEqual(patterns, ["UploadPartCommand"], "a exceção de assinatura cobre só UploadPartCommand");
    assert.equal(file.code.split("new UploadPartCommand(").length - 1, 1, `${relativePath}: um único UploadPartCommand construído`);
    assert.ok(file.code.includes("getSignedUrl("), `${relativePath}: o comando vai para o assinador`);
    assert.ok(/this\.presign\(this\.config\.client, command, options\)/.test(file.code), `${relativePath}: o comando construído só é passado ao assinador`);
    const built = file.code.slice(file.code.indexOf("new UploadPartCommand("));
    const scope = built.slice(0, built.indexOf("return {"));
    assert.ok(scope.length > 0 && !scope.includes(".send("), `${relativePath}: UploadPartCommand nunca é enviado pelo servidor`);
    assert.doesNotMatch(file.code, /\.send\(\s*new UploadPartCommand/, `${relativePath}: UploadPartCommand nunca é enviado pelo servidor`);
    for (const pattern of WRITE_PATTERNS) {
      if (patterns.includes(pattern)) continue;
      assert.ok(!file.code.includes(pattern), `${relativePath}: ${pattern} fora da exceção de assinatura`);
    }
  }
});

// ── C6: higiene de cast (NÃO é prova da marca — E1·3) ─────────────────────────────────────────────

test("C6 censo: nenhum `as UploadVerification` em src/** fora do próprio upload-gate.ts", async () => {
  // ATENÇÃO ao que esta cláusula vale: depois do E1·3 ela é HIGIENE, não prova. O ataque que quebrou o
  // desenho original (spread de uma marca legítima) não usava cast NENHUM e passava por este guard
  // tranquilo. Quem prova a marca são B7–B12 + a mutação M-B9 em `o6r07b-upload-gate.test.ts`.
  const files = await sourceFiles();
  const found = filesMatching(files, /as (unknown as )?UploadVerification/).filter(
    (file) => file !== "modules/evidence/upload-gate.ts",
  );
  assert.deepEqual(
    found,
    [],
    "Cast para UploadVerification fora do gate. O único produtor legítimo da marca é `verifyUploadContent` — ver B-O6R-07b §3.6 (C6).",
  );
});

// ── C7: o guard de tenant está nos 7 leitores (o alcance da LEITURA, declarado) ───────────────────

test("C7 censo: os 7 sítios de `getObject(` que consomem storage chamam o guard de tenant antes", async () => {
  // O E1·2 fecha o vazamento cross-tenant por HERANÇA DE CHAMADA: E5 (owner-portal) alcança o objeto
  // por `resolveAttachmentDownload`. Esta cláusula afirma que os leitores têm o guard — e DECLARA o
  // que não cobre: um leitor NOVO que apareça amanhã passa por fora em silêncio (R2·3 do crítico).
  // Conserto c1 do #525 (B-RDV-COMPROVANTE): o comprovante de despesa passa a ler o storage da D-014 e
  // entra NOMINAL como o 5º leitor (`serveReceiptFile`).
  // B-EVIDENCIA-INDICE (§A1.3 do plano): a leitura da evidência do app por OS também lê o storage da
  // D-014 e entra NOMINAL como o 6º leitor (`WorkOrderEvidenceService.getEvidenceDownload`, teste L7 e
  // mutação MU8). É o ÚNICO arquivo novo do bloco que chama `getObject(` e o guard: o controller e o
  // DTO não chamam.
  const files = await sourceFiles();
  const resolvers = [
    "modules/attachments/attachment.storage.ts",
    "modules/work-orders/work-order-attachment.storage.ts",
    "modules/damages/damage-attachment.storage.ts",
    "modules/checklists/checklist-attachment.storage.ts",
    "modules/expense-management/expense-receipt.service.ts",
    "modules/work-orders/work-order-evidence.service.ts",
    "modules/legacy-archive/legacy-archive.service.ts",
  ];
  for (const resolver of resolvers) {
    const file = files.find((candidate) => candidate.relativePath === resolver);
    assert.ok(file, `resolver sumiu: ${resolver}`);
    assert.ok(
      file.code.includes("assertStorageKeyWithinTenant("),
      `${resolver} lê o storage sem conferir o prefixo de tenant da linha — ver B-O6R-07b E1·2.`,
    );
  }
  // E o guard não é chamado de lugar nenhum além destes 7 + o próprio módulo.
  const callers = filesMatching(files, "assertStorageKeyWithinTenant(")
    .filter((file) => file !== "modules/evidence/storage-key-scope.ts")
    .sort();
  assert.deepEqual(callers, [...resolvers].sort());
});

// ── C8: o servidor não resolve raiz de arquivo pelo diretório temporário do sistema ───────────────

test("C8 censo: nenhum arquivo de src/**, sem os comentários, contém `tmpdir(` (tripwire de texto, alcance declarado)", async () => {
  // B-EVIDENCIA-DURAVEL (plano §6.3 e Emenda 1, M1): a foto do app era gravada em `os.tmpdir()` e sumia no
  // reinício do contêiner, DEPOIS de a rota responder `stored` (`P-UPLOAD-ARMAZENAMENTO-EFEMERO`). A propriedade é
  // "nada em src/ guarda arquivo pelo diretório temporário do sistema", não a forma dos dois nomes que existiam.
  // Mesmos pontos cegos declarados das outras cláusulas (acesso dinâmico, alias de import, `scripts/`).
  const found = [...filesMatching(await sourceFiles(), "tmpdir(")].sort();
  assert.deepEqual(
    found,
    [],
    "Diretório temporário do sistema usado em src/**. Arquivo guardado ali some no reinício do contêiner — ver B-EVIDENCIA-DURAVEL §6.3 (C8). Arquivo de upload vai pelo provedor da D-014.",
  );
});
