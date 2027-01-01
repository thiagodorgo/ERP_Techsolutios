# Runbook do dia do corte financeiro — M04-09

Roteiro preparado, sem corte executado. Os JSONs e tempos desta pasta são exemplos sintéticos
para testes em memória. Produção só pela junta do dia, com provas privadas reais. A execução
direta das CLIs é recusada; não remover essa guarda para executar este roteiro.

1. **Portões**: confirmar os heads aprovados dos módulos e a ausência de pendência bloqueante.
2. **Pré-start**: comprovar a rotação da chave antiga antes do primeiro ensaio; ambiente
   descartável, capacidade medida de pelo menos 150% do piloto e destino privado das evidências.
   Sem esses comprovantes, manter NO-GO. Não coletar nem publicar a chave.
3. **Freeze**: congelar a escrita no sistema antigo; a sonda autorizada confirma e registra o instante.
4. **Extração**: retrato novo para o ambiente autorizado; nunca usar contagem histórica.
5. **Manifesto**: validar manifesto, hash, escopo, dicionários e versões com o M14, em privado.
6. **Carga**: `LegacyImportBatchRunner` existente com o adaptador M04-08 (nenhum segundo carregador).
7. **Reconciliação**: o executor autenticado prepara a tentativa, aguarda a geração e lê o
   resultado persistido do mesmo lote pelo serviço M14. Conferir conclusão, dimensões, integridade
   e frescor com relógio do banco. A catraca pura recalcula; ela não gera nem grava reconciliação.
   Diferença exige aceite financeiro por grupo/campo/valor com sinal, escrito antes da execução,
   por designado habilitado e independente, com justificativa, responsável e prazo. Aceite não
   corrige atribuição errada, falta de vínculo, fiscal divergente ou repasse duplicado.
8. **Conferência**: contagens, quatro destinos, títulos/entradas/baixas/reversões, vínculo
   `LegacyRecordMap`, relatórios e impressos.
9. **Cobranças antigas**: conciliar por obrigação e instrumento, distinguindo quitação, baixa e
   recusa comprovada. Quitada não é reemitida; saldo aberto com baixa confirmada exige reemissão
   vinculada. Recusa mantém risco explícito e acompanhamento diário. Exigir os extratos já devidos,
   inclusive export sem movimento. A carga e a catraca não chamam o gateway antigo.
10. **Telas e impressos**: conferir a matriz categoria×tela×ação, servidor/UI e recorte do ator,
    seguindo a aparência vigente do sistema. Comparar cada impresso campo a campo com o legado.
11. **Ensaios**: duas execuções distintas, com janelas e ambientes independentes. O segundo começa
    a partir de 22/12/2026 em São Paulo, com decisões fechadas e mídia indispensável resolvida.
    Cenário provisório do primeiro ensaio não autoriza abertura nem supre o segundo.
12. **Rollback e pós-abertura simulada**: seguir [o drill](rollback-drill.md), medir restore,
    repetição e idempotência antes de abrir. Após a abertura simulada, preservar o ERP e usar a
    reentrada por evento do M14-11; exigir RPO de negócio zero, RTO medido e cinco dimensões verdes.
13. **Aceites**: Financeiro, Operação e Segurança/Dados aprovam por canal autenticado; o
    administrador do grupo consolida. Guardar autoria, data, escopo, head e provas em privado.
14. **Relatório público**: o executor chama `main(argv, authenticatedExecutor)` da CLI financeira.
    `readEvidence` entrega provas vinculadas aos produtores; `context` fornece ID público e relógio
    independentes do arquivo. Ausência de executor, falha de leitura ou bloqueio impedem sucesso.
    Publicar somente o DTO permitido; manter retrato, manifesto, comprovantes e seus hashes privados.
15. **Junta**: decidir abrir apenas com os portões e ensaios comprovados. O roteiro e `ready`
    registram o mecanismo; não substituem a autorização. Acompanhar os cinco dias úteis de
    [primeira-semana.md](primeira-semana.md).

Parâmetros como identificador do ambiente, local privado de evidências e horário da janela são
preenchidos antes do ensaio e não entram em arquivo público.

Na falta de produtor, evidência, capacidade, mídia indispensável ou aceite, registrar o código
de bloqueio e manter a operação fechada. Em retorno pós-abertura, a decisão é de plataforma e
administrador do grupo, com Financeiro para pagamento/nota; nunca restaurar o banco do ERP.
