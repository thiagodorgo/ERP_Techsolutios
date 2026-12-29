# Contrato de evidência do corte do app

`m10_cutover@1` é uma evidência privada e não persistente do segmento app. O relatório M14 conserva sua versão e seu armazenamento independentes. A evidência de cada ensaio identifica a origem por SHA-256 e o lote e execução por referências opacas SHA-256. O hash de integridade cobre a evidência inteira, exceto o próprio hash. As chaves dos objetos são ordenadas para o cálculo. Os impressos são emitidos na ordem do censo. As fases preservam a ordem de execução.

O construtor recebe as contagens do registro, versão, estado e hash do relatório M14, contagens da fila e blobs, prova dos impressos e metadados do ensaio. A entrada é de formato fechado. Pessoa, veículo, organização, segredos, localização de arquivos e material bruto do ensaio ficam nas fontes privadas. O validador recalcula o hash e deriva de novo os bloqueios e a prontidão, inclusive quando o artefato recebido traz um hash consistente com um estado de prontidão divergente.

A prontidão do artefato exige 96 itens cobertos, nas quantidades 46, 48 e 2; relatório M14 pronto; os seis impressos presentes e iguais; zero ação ou blob órfão e zero efeito duplicado. O ensaio registra versões e horários UTC, com as fases `freeze`, `load`, `reconcile` e `rollback-drill` nessa ordem. A igualdade do impresso deve vir da comparação ordenada da fonte aprovada com a saída do serviço real. Ausência de modelo de impresso mantém o bloqueio.

O artefato do segmento app é uma entrada para o go/no-go. A abertura requer as provas M14-10/11, dois ensaios descartáveis independentes com o mesmo conteúdo reconciliado, drill de retorno por organização, ata da junta e ordem expressa do dono. Carga com dados reais ocorre somente na janela aprovada.
