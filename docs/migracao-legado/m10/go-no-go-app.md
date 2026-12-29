# Go/no-go do app

A decisão de abertura exige todas as evidências abaixo na mesma janela do M14-10/11. Um bloqueio, prova ausente ou divergência resulta em **NO-GO**. Registre a decisão, os responsáveis, o horário UTC e as referências à evidência na ata privada.

| Portão | Evidência exigida |
|---|---|
| M14-10 | Origem congelada, manifesto, versões aprovadas, reconciliação do corte e travas operacionais demonstradas. |
| Cobertura do app | Dois artefatos privados `m10_cutover@1` com integridade verificável, `ready=true`, 96/96 e zero bloqueios. |
| Consistência dos ensaios | Dois bancos descartáveis independentes, referências distintas e mesmo conteúdo reconciliado. |
| M14-11 | Prova de volta por organização preservando lote falho, eventos desde T0 e organização fora do alvo. |
| Autorização | Ata de aprovação da junta e ordem expressa do dono para a janela real. |

Com NO-GO, mantenha o corte bloqueado e preserve o lote falho e os registros do ensaio. Se a fase em curso exigir retorno, siga o procedimento M14-11. Consulte o [go/no-go do M14](../go-no-go.md).
