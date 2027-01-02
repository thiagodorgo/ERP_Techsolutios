import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// MFA-30, guarda estática (M6): todo ponto que encerra sessão ou grava senha declara se cancela a confiança do
// navegador. Ponto novo, sumido ou sem a revogação na própria função reprova: quem escreve decide na hora.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENDS_SESSION = new Set([
  "revokeAllActiveByUserForTenant", "revokeIdentitySessionsForPairs", "revokeOwnById", "revokeOwnOthers", "revokeByIdForTenant", "revokeById",
]);
const WRITES_PASSWORD = new Set(["updatePassword", "upsertForUser", "upsertTemporaryPassword", "insertCopy", "upsertPairPassword", "setPasswordAndRevoke"]);
const CANCELS = new Set(["revokeTrustedBrowsers", "revokeOpenLoginChallenges", "revokeOpenLoginChallengesForPairs", "revokePairSecondFactor"]);

type Found = { key: string; cancels: boolean };

function sources(): string[] {
  return ["src", "scripts"].flatMap((base) =>
    readdirSync(path.join(ROOT, base), { recursive: true, encoding: "utf8" })
      .map((name) => `${base}/${name.replace(/\\/g, "/")}`)
      .filter((name) => /\.(?:ts|mjs)$/.test(name) && !name.endsWith(".d.ts")));
}

function enclosing(node: ts.Node): { name: string; body: ts.Node } {
  // A função com nome mais próxima: a revogação pode estar fora do callback da transação, mas nunca fora dela.
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if ((ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)) && current.name) {
      return { name: current.name.getText(), body: current };
    }
  }
  return { name: "-", body: node.getSourceFile() };
}

function calledName(call: ts.CallExpression): string {
  return ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText();
}

function scan(file: string, text: string, match: (call: ts.CallExpression) => boolean): Found[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const found: Found[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && match(node)) {
      const owner = enclosing(node);
      let cancels = false;
      const look = (inner: ts.Node): void => {
        if (ts.isCallExpression(inner) && CANCELS.has(calledName(inner))) cancels = true;
        ts.forEachChild(inner, look);
      };
      look(owner.body);
      found.push({ key: `${file} ${owner.name}`, cancels });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function delegateCall(call: ts.CallExpression, delegate: string, methods: RegExp): boolean {
  const target = call.expression;
  return ts.isPropertyAccessExpression(target) && methods.test(target.name.text)
    && ts.isPropertyAccessExpression(target.expression) && target.expression.name.text === delegate;
}

const endsSession = (call: ts.CallExpression): boolean =>
  ENDS_SESSION.has(calledName(call)) || delegateCall(call, "authSession", /^(?:update|delete)/);

function writesPassword(call: ts.CallExpression): boolean {
  return WRITES_PASSWORD.has(calledName(call)) || delegateCall(call, "localAuthCredential", /^(?:update|upsert|create)/);
}

function collect(match: (call: ts.CallExpression) => boolean): Map<string, boolean> {
  const all = new Map<string, boolean>();
  for (const file of sources()) {
    const text = readFileSync(path.join(ROOT, file), "utf8");
    if (!/authSession|localAuthCredential|revokeIdentitySessions|upsertPairPassword/i.test(text)) continue;
    for (const item of scan(file, text, match)) all.set(item.key, item.cancels);
  }
  return all;
}

const CANCEL = "cancela";
const A = "src/modules/auth";
const SESSION_ENDS: Record<string, string> = {
  [`src/modules/account/account-sessions.ts revokeOne`]: CANCEL,
  [`src/modules/account/account-sessions.ts revokeOthers`]: CANCEL,
  [`src/modules/platform/platform-organizations-prisma.repository.ts changeStatus`]: CANCEL,
  [`src/modules/core-saas/services/grant-group-guard.ts endGrant`]: CANCEL,
  [`src/modules/core-saas/store/prisma-core-saas.store.ts updateUser`]: CANCEL,
  [`src/modules/subscription-billing/economic-groups/economic-group-manager-access.ts endManagerGrant`]: CANCEL,
  [`${A}/repositories/account-security.repository.ts writeRecoveredPasswordToFamily`]: CANCEL,
  [`${A}/services/identity-link.service.ts writePasswordToFamily`]: CANCEL,
  [`${A}/services/identity-link.service.ts resetPasswordByAdmin`]: CANCEL,
  [`${A}/services/identity-link.service.ts resetSecondFactorByAdmin`]: CANCEL,
  [`${A}/services/identity-link.service.ts handlePasswordChange`]: CANCEL,
  [`${A}/services/identity-link.service.ts detachLink`]: CANCEL,
  [`${A}/services/session-admin.service.ts revokeSession`]: CANCEL,
  [`${A}/repositories/account-security.repository.ts setPasswordAndRevoke`]: "applyPersonPassword, único chamador, cancela antes",
  [`${A}/repositories/email-change.repository.ts confirm`]: "revokeFamilyLinks, logo antes, cancela na família",
  [`${A}/services/identity-session-revocation.ts revokeIdentitySessionsForPairs`]: "resetSecondFactorByAdmin, único chamador, cancela antes",
  [`${A}/services/auth-session.service.ts refreshSession`]: "não cancela: renovação e reuso do refresh são da sessão, não da pessoa",
  [`${A}/services/auth-session.service.ts logout`]: "não cancela: Sair encerra só a sessão deste navegador",
  [`src/modules/core-saas/services/prisma-core-saas.service.ts upsertUserPermissionGrant`]: "não cancela: muda permissão, não o acesso",
  [`src/modules/core-saas/services/prisma-core-saas.service.ts revokeUserPermissionGrant`]: "não cancela: muda permissão, não o acesso",
  [`src/modules/platform/platform-fleet-access.service.ts change`]: "não cancela: muda o acesso à frota, não o acesso à conta",
  [`${A}/repositories/auth-session.repository.ts revokeByIdForTenant`]: "definição: quem decide é o chamador",
  [`${A}/repositories/auth-session.repository.ts revokeAllActiveByUserForTenant`]: "definição: quem decide é o chamador",
  [`${A}/repositories/auth-session.repository.ts revokeOwnById`]: "definição: quem decide é o chamador",
  [`${A}/repositories/auth-session.repository.ts revokeOwnOthers`]: "definição: quem decide é o chamador",
  [`${A}/repositories/auth-session.repository.ts rotateRefreshToken`]: "definição: quem decide é o chamador",
  [`${A}/repositories/auth-session.repository.ts revokeById`]: "definição: quem decide é o chamador",
  [`${A}/repositories/auth-session.repository.ts markSecondFactor`]: "definição: quem decide é o chamador",
};

const PASSWORD_WRITERS: Record<string, string> = {
  [`${A}/repositories/account-security.repository.ts applyPersonPassword`]: CANCEL,
  [`${A}/repositories/account-security.repository.ts writeRecoveredPasswordToFamily`]: CANCEL,
  [`${A}/services/identity-link.service.ts writePasswordToFamily`]: CANCEL,
  [`${A}/repositories/account-security.repository.ts upsertPairPassword`]: "os dois chamadores cancelam",
  [`${A}/repositories/account-security.repository.ts setPasswordAndRevoke`]: "applyPersonPassword cancela antes",
  [`${A}/services/identity-link.service.ts writeTemporaryPassword`]: "resetPasswordByAdmin cancela na mesma transação",
  [`${A}/services/local-auth-credential.service.ts changePasswordWithIdentityHook`]: "handlePasswordChange cancela na mesma transação",
  [`${A}/services/local-auth-credential.service.ts upsertCredentialForUser`]: "só o bootstrap da plataforma chama, e ele cancela antes (teste abaixo)",
  [`${A}/repositories/email-change.repository.ts confirm`]: "muda só o e-mail da credencial; revokeFamilyLinks cancela",
  [`src/modules/core-saas/store/prisma-core-saas.store.ts createUser`]: "usuário novo: não há confiança",
  [`src/modules/core-saas/store/prisma-core-saas.store.ts grantAccessInTransaction`]: "acesso novo em outra organização: não há confiança nesse par",
  [`${A}/repositories/local-auth-credential.repository.ts create`]: "definição: quem decide é o chamador",
  [`${A}/repositories/local-auth-credential.repository.ts upsertForUser`]: "definição: quem decide é o chamador",
  [`${A}/repositories/local-auth-credential.repository.ts upsertTemporaryPassword`]: "definição: quem decide é o chamador",
  [`${A}/repositories/local-auth-credential.repository.ts insertCopy`]: "definição: quem decide é o chamador",
  [`${A}/repositories/local-auth-credential.repository.ts updatePassword`]: "definição: quem decide é o chamador",
  [`${A}/repositories/local-auth-credential.repository.ts resetFailedAttempts`]: "não grava senha: só tentativas e último acesso",
  [`${A}/repositories/local-auth-credential.repository.ts markSuccessfulLogin`]: "não grava senha: só tentativas e último acesso",
};

test("todo encerramento de sessão declara se cancela a confiança do navegador", () => {
  const found = collect(endsSession);
  assert.deepEqual([...found.keys()].sort(), Object.keys(SESSION_ENDS).sort());
  for (const [key, cancels] of found) {
    assert.equal(cancels, SESSION_ENDS[key] === CANCEL, `${key}: declarado "${SESSION_ENDS[key]}"`);
  }
});

test("todo escritor de senha declara onde a confiança é cancelada", () => {
  const found = collect(writesPassword);
  assert.deepEqual([...found.keys()].sort(), Object.keys(PASSWORD_WRITERS).sort());
  for (const [key, cancels] of found) {
    assert.equal(cancels, PASSWORD_WRITERS[key] === CANCEL, `${key}: declarado "${PASSWORD_WRITERS[key]}"`);
  }
});

test("a troca da senha do administrador da plataforma por script cancela a confiança", () => {
  const text = readFileSync(path.join(ROOT, "scripts/bootstrap-platform-admin.ts"), "utf8");
  assert.match(text, /\n\s*await revokeOpenLoginChallenges\(tx, tenant\.id, user\.id, new Date\(\)\);/);
});

test("a confirmação do novo e-mail cancela a confiança da família", () => {
  const text = readFileSync(path.join(ROOT, `${A}/repositories/email-change.repository.ts`), "utf8");
  assert.match(text, /async revokeFamilyLinks\([^)]*\) \{\s*await revokeOpenLoginChallengesForPairs\(tx, family, now\);/);
  assert.match(text, /await this\.links\.revokeFamilyLinks\(tx, own, family, input\.now\);\s*await tx\.authSession\.updateMany/);
});
