# Motor de navegação

`createNavEngine()` cria uma instância por viagem. Chame `load(route)` ao iniciar
ou substituir a rota e `update(fix)` para cada leitura. `NavState.say` contém
somente a nova frase a enfileirar na voz; `null` significa silêncio. O motor não
acessa rede, GPS, plataforma, armazenamento nem relógio. Não decide o fornecedor
ou a autorização da navegação.

`nav_contract.dart` é a cópia literal do contrato A3 (D-DONO-0101), com UTF-8 sem
BOM e LF. A geometria usa `NavPoint(latitude, longitude)`; o adaptador da resposta
HTTP deve converter os pares `[longitude, latitude]`. `geometryOffset` é o índice
do vértice da manobra, não uma distância. Índices de manobra são únicos e
crescentes; offsets não decrescem. Dados inválidos em `load` geram `ArgumentError`
sem substituir a rota ativa. As listas recebidas são copiadas.

O encaixe projeta a leitura numa janela **ao longo** da linha, começando no
progresso já aceito. A escolha pondera distância, continuidade e rumo; o progresso
nunca diminui. O deslocamento observado também limita a janela, para que uma
velocidade ou um rumo espúrios não antecipem a pista paralela depois do retorno.
Leituras com velocidade abaixo de 1 m/s e deslocamento dentro da
incerteza mantêm o encaixe parado, desde que o deslocamento acumulado em relação
ao encaixe também esteja nessa tolerância. A janela considera todo o intervalo
válido entre leituras (até 15 s), limitada pelo deslocamento observado.
Uma manobra ultrapassada em mais de 0,5 m dá lugar à próxima, inclusive quando
as duas estão separadas por poucos metros. Distância e tempo restantes são
estimativas proporcionais ao progresso geométrico, usando os totais do fornecedor. O tempo
não é uma nova previsão de trânsito. Distância até a próxima manobra segue a
geometria, não a linha reta até ela.

Parâmetros técnicos (metros e segundos):

| Regra | Critério |
| --- | --- |
| Precisão utilizável | 0 a 35 m; coordenadas, rumo e velocidade finitos |
| Sinal fraco | Precisão inválida/ruim ou intervalo entre leituras acima de 15 s |
| Fora da rota | 3 leituras válidas consecutivas além de `max(25, precisão × 2)` ou diferença de rumo acima de 70° em movimento (≥ 2,5 m/s) |
| Recuperação | Uma leitura válida encaixada interrompe a sequência de desvio |
| Avisos | `max(300, velocidade × 20)`, `max(100, velocidade × 8)`, `max(15, velocidade × 2)` |
| Exemplo a 90 km/h | 500 m, 200 m e agora |
| Chegada | Últimos 12 m **da linha** e posição a até 15 m do destino |

Os avisos avançam de estágio uma única vez por manobra, mesmo se a velocidade
mudar. Leituras repetidas/atrasadas não geram fala nem contam para desvio. Uma
nova rota reinicia os estágios. Sinal fraco e desvio congelam o progresso e
suprimem instruções de manobra. A chegada é terminal até outro `load`.

O motor não inventa posições na ausência de leituras. A camada que acompanha o
GPS deve apresentar a indisponibilidade do stream enquanto não há `update`.
Depois de uma lacuna longa, a primeira leitura informa sinal fraco; a janela
conservadora pode exigir recálculo se o veículo já estiver muito adiante. A tela
e a fonte de rota cuidam desse recálculo e do botão de GPS externo. Proximidade
geométrica isolada não é prova de chegada do outro lado da via. Como todo
encaixe baseado em GPS, duas vias coincidentes dentro da precisão do aparelho
podem ser indistinguíveis; o motor privilegia a continuidade da rota existente.

Simulações determinísticas em `test/features/navigation/nav_engine_test.dart`
cobrem cidade, rodovia, rotatória, túnel, tremor parado, erro e volta, paralelas,
destino na outra mão, dados inválidos e reinício. Não usam espera real.
