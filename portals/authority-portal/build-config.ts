// Onde o portal chama o serviço. Vazio: o mesmo endereço do portal. Preenchido: só a origem https, exata, sem caminho, senha,
// consulta nem barra no fim. Qualquer outra coisa derruba o build, para a sessão nunca sair para um endereço errado.
export function parseApiBase(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  let origin = "";
  try {
    const url = new URL(value);
    if (url.protocol === "https:") origin = url.origin;
  } catch {
    // cai na recusa abaixo
  }
  if (!origin || origin !== value) {
    throw new Error("VITE_AUTHORITY_API_BASE deve ser só a origem https, sem caminho nem barra no fim (ex.: https://api.exemplo.com.br).");
  }
  return origin;
}
