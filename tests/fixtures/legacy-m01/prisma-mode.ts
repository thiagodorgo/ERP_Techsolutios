// Primeiro import de quem usa o mundo M01: o ambiente é lido uma vez, no carregamento do servidor, e a parte de backend da CI
// roda com CORE_SAAS_PERSISTENCE=memory. Ligar o banco só em createWorld chega tarde quando outro import já o carregou.
if (process.env.DATABASE_URL) process.env.CORE_SAAS_PERSISTENCE = "prisma";

export {};
