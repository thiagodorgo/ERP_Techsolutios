# Drill de rollback/restore — M04-09

Roteiro para a janela autorizada: snapshot → falha controlada → restore → reconciliação.
A fixture usa tempos fictícios de 5 segundos; não há medição operacional neste documento.
Executar somente em ambiente descartável próprio com evidências privadas vinculadas ao lote.

1. **Congelar** a escrita no sistema antigo e confirmar por sonda (`freezeConfirmed`).
2. **Snapshot** antes da carga; gravar `snapshotSha256`.
3. **Carga** pelo `LegacyImportBatchRunner` existente (nenhum segundo carregador).
4. **Falha controlada** no meio da escrita.
5. **Restore pré-abertura** pelo snapshot, limitado à organização de ensaio; gravar
   `rollbackSha256` e medir `restoreSeconds`, sem copiar o tempo da fixture.
6. **Repetir** a carga; conferir idempotência, chaves, contagens e hash iguais, uma unidade
   financeira por par Pátio/Gestor.
7. **Pós-abertura simulada**: registrar T0 e produzir pagamento/nota/webhook/entrada fictícios
   pelos dublês locais. Congelar a escrita da organização e inventariar de T0 inclusivo até a
   marca superior consistente. Pelo M14-11, classificar em `REENTER_OLD`, `KEEP_ERP_CONFIRMED`
   ou `FIX_FORWARD_ERP`, conferindo identidade, valor, destino e tratamento de cada evento.
8. **Retorno após abrir**: preservar os dados do ERP; não restaurar nem substituir o seu banco.
   Reentrar no velho de ensaio somente o devido, uma vez, preservando os efeitos já confirmados.
   Exigir reconciliação verde, RPO de negócio zero e RTO medido. Reabrir o ERP dos dados preservados
   e conferir as mesmas chaves, valores e hashes, sem duplicar efeitos.

`T-10` confere o bloqueio por prova de recuperação ausente (`POST_OPEN_DELTA`) e por tempo
zero (`RESTORE_TIME`) em memória. A prova de estado efetivo e de persistência pertence à janela
de banco e ao drill do M14-11; um booleano na fixture não a substitui.

Plataforma e administrador do grupo autorizam o retorno, com Financeiro quando houver pagamento
ou nota. O administrador autoriza reabrir o velho e o responsável técnico executa. Se faltar
evidência ou algum evento, manter o congelamento e registrar o bloqueio privado.

Nenhum comando destrutivo com variável, curinga ou shell aninhado. Limpeza só do banco descartável
do próprio ensaio, por caminho literal, após autorização do orquestrador.
