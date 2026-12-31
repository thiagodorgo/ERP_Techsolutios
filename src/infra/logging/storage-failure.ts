// Falha do lugar onde os arquivos ficam (disco cheio, sem permissão, pasta ausente, bucket mal configurado). É problema
// do sistema, nunca do arquivo que a pessoa mandou.
const FILE_SYSTEM_CODES: ReadonlySet<string> = new Set([
  "EACCES", "EPERM", "ENOENT", "ENOSPC", "EROFS", "EDQUOT", "EMFILE", "ENFILE", "EIO", "ENOTDIR", "EISDIR", "EBUSY",
]);
const BUCKET_FAILURES: ReadonlySet<string> = new Set([
  "AccessDenied", "NoSuchBucket", "InvalidAccessKeyId", "SignatureDoesNotMatch",
]);
const MAX_CAUSES = 5;

export function isStorageFailure(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSES && typeof current === "object" && current !== null; depth += 1) {
    const { code, errno, syscall, name, $metadata, cause } = current as Record<string, unknown>;
    // `errno` e `syscall` só vêm do sistema operacional: um código de negócio com o mesmo nome não passa por aqui.
    if (typeof code === "string" && FILE_SYSTEM_CODES.has(code) && (typeof errno === "number" || typeof syscall === "string")) return true;
    if (typeof name === "string" && BUCKET_FAILURES.has(name) && $metadata !== undefined) return true;
    current = cause;
  }
  return false;
}
