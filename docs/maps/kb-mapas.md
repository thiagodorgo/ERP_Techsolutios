# Base de conhecimento — Mapas & Geo (KB da Junta de Mapas)

> Base **viva** mantida pela Junta de Mapas (`planejador-mapas` · `dev-mapas` · `avaliador-mapas`).
> Aqui vive o conhecimento **volátil** (preços, cotas, ToS, versões) que NÃO pode ficar dentro do
> corpo dos agentes — os agentes são enxutos e apontam para cá. **Toda seção é datada.** Preço,
> cota e ToS mudam: nunca cite de memória — reabra a fonte oficial e atualize a data antes de
> decidir. Fonte sem data em tema volátil = a própria Junta se veta.
>
> **Regra de ouro (arquitetura, não-volátil — REESCRITA em 2026-12-07 pela decisão do dono
> `D-MAPA-100-AWS`; a regra anterior Ω1 "MapLibre + OpenFreeMap, Google onde agrega" está SUPERADA,
> registrada em PD-008 e em `agent-orchestration/controle/decisoes.md`):** o provedor do caminho
> operacional de mapa é a **AWS Amazon Location** na região **`sa-east-1`** (São Paulo) — mapa
> base, rota pela rua com trânsito, pedágio, geocodificação e autocomplete. **MapLibre GL segue
> como BIBLIOTECA de exibição** (renderiza o estilo da AWS recolorido nas cores Pátio Sul).
> **Nenhum terceiro no caminho operacional de mapa** — OpenFreeMap, Google e Nominatim estão FORA
> DE USO (seções históricas abaixo preservadas e marcadas). **Exceções declaradas do dono (P5):**
> ViaCEP (preencher endereço pelo CEP no cadastro) e o botão "Ir para a coleta" (abre o app de mapa
> do celular — não é serviço contratado pelo ERP). A chave que GASTA (rota, pedágio, endereço,
> autocomplete) vive **só no servidor**; o navegador recebe apenas uma chave **SÓ de mapa**
> (restrita ao domínio, com validade e alarme — P-MAPA-4). Tetos de chamada diários por organização
> com alarmes e corte automático para "linha reta" (valores SÓ fora do repo público). Junta dos
> blocos do mapa = **3 unânime** (P10); dependência NOVA segue **junta de 5 + PD**. Preço/cota/ToS:
> nunca de memória, nunca em arquivo rastreado — fonte oficial datada, número só no cofre. Este
> documento instrui a decisão — ele **não** ativa nada.

**Última revisão geral:** 2026-12-07 · **Responsável:** B-MAPA-AWS-00 (governança do caminho de mapa AWS — `D-MAPA-100-AWS`, PD-008) · anterior: 2026-08-06, Junta de Mapas (J-MAPAS-10 · planejador-mapas — PLANO-MAPA-PIXEL)

---

## Amazon Location (AWS) — provedor do caminho operacional de mapa (2026-12-07)

**Decisão:** do dono — `D-MAPA-100-AWS` (A–D em 2026-12-03; P1–P10 em 2026-12-04) +
`D-DONO-0712-GRAVES-E-MAPA` (P-MAPA-1..4 = A em 2026-12-07), em
`agent-orchestration/controle/decisoes.md` · **registro público:** PD-008 em `docs/omega-pd.md`
(fontes datadas lá) · **Última verificação:** 2026-12-04 (pesquisa em fontes oficiais da AWS;
estudo completo e roteiro de teste real FORA do repo).

- **O que é:** serviço da AWS para mapa — **Maps** (estilo v2 `Standard` + tiles), **Routes**
  (`CalculateRoutes`: rota pela rua, tempo com trânsito ao vivo via `DepartNow:true`, pedágio via
  `LegAdditionalFeatures:["Tolls"]` **só na rota escolhida** — P-MAPA-1) e **Places** (`Geocode`
  com `IntendedUse:"Storage"` para gravar na OS; autocomplete com balde `Label`, só rótulo, sem
  coordenada).
- **Região:** `sa-east-1` (São Paulo) — `maps.geo.sa-east-1.amazonaws.com`,
  `places.geo.sa-east-1.amazonaws.com`, `routes.geo.sa-east-1.amazonaws.com`. No Brasil **não há
  rota de caminhão** ("Unsupported"): guincho roteia **como carro**, com o rótulo "tempo estimado
  para carro, com trânsito" (P3); sem rota, o rótulo honesto é "linha reta (rota indisponível)"
  com o motivo.
- **Exibição:** MapLibre GL (biblioteca já instalada; **zero pacote novo**) consome o estilo da
  AWS **recolorido nas cores Pátio Sul** (uma aparência só — P2; os termos permitem recolorir?
  conferir ANTES — R-0 da Fatia 0; se não permitirem, PARA e volta ao dono). Atribuição da AWS
  sempre visível, sem remoção (Termos §82.10), e **nenhum logo do ERP sobre o mapa** (§82.4.f).
  **Sem cache de tile** (§82.4.a); geocodificação só grava com `IntendedUse:"Storage"`
  (§82.4.a(ii)).
- **O que fica desligado por configuração (até a fatia que liga):** rota pela rua no front
  (`VITE_AWS_LOCATION_ROUTES_ENABLED`, padrão `false` — nada liga sozinho), geocodificação
  (`GEOCODING_ENABLED`), autocomplete. Produção **recusa subir** com serviço ligado e teto
  ausente/zero. Tetos diários por organização (P-MAPA-3) e global em contadores Redis
  (organização na chave); teto batido → **zero chamada à AWS** e plano B honesto
  (`mode:"straight-line"` + `reason`).
- **Onde vivem as chaves:** navegador = chave **SÓ de mapa** (`VITE_AWS_LOCATION_MAP_KEY`,
  restrita ao domínio do ERP, com validade e alarme — P-MAPA-4); servidor = chave que chama
  Routes/Places em variável de ambiente (`AWS_LOCATION_*`), valor no cofre, sanitizada em log
  (`src/infra/logging/log-sanitizer.ts`). **Nunca** logar URL, corpo, chave, coordenada,
  endereço, geometria ou texto digitado (LGPD); erro da AWS vira erro próprio **sem** a mensagem
  original. O pedido de rota pode ser processado fora do Brasil pelo fornecedor de dados do mapa
  — aceito pelo dono (P7) com o aviso de privacidade do app atualizado e reaceite (P-MAPA-2).
- **Operadores do dado de localização do guincheiro (2026-12-20, lista datada sem preço):** a
  posição do guincheiro sai só com latitude e longitude (sem nome, placa ou OS) e é enviada à
  **Amazon Web Services** — **Amazon Location** (`sa-east-1`, Maps/Routes/Places) — e aos
  **fornecedores de dados de mapa** dela, que podem processá-la fora do Brasil (P7). É o mesmo
  conteúdo do aviso de privacidade do app (fatia F8 — `locationConsentProcessorsText`).
- **Preço/cota:** valores, estimativas e tetos vivem **só fora do repo público** (estudo + cofre);
  a página oficial traz franquia mensal e desconto por volume (fontes datadas em PD-008). A
  guarda G-SEM-PRECO (`tests/b-mapa-aws-terceiros-guard.test.ts`) reprova PR que trouxer preço a
  esta seção ou ao PD-008.
- **Exceções declaradas do dono (P5):** ViaCEP (CEP do cadastro) e o botão "Ir para a coleta" (app
  de mapa do celular) continuam; o teste real mede o CEP pela AWS e, se for bom, o ViaCEP sai em
  bloco próprio.
- **Juntas:** blocos do mapa = **3 unânime** (P10); pacote/dependência nova = junta de 5 + PD.
  Nenhum terceiro volta ao caminho operacional de mapa sem decisão do dono.

---

## (a) Preços, tiers e cotas grátis por SKU — Google Maps Platform

> **Histórico — fora de uso (2026-12-07, `D-MAPA-100-AWS`):** o Google saiu do caminho operacional de mapa (provedor = Amazon Location, seção acima). Valores e cotas abaixo ficam como registro histórico; nada aqui ativa SKU.

**Última verificação:** 2026-07-19 (re-checada para J-MAPAS-6; sem mudança de valores desde 2026-07-13; página oficial ainda marcada "Last updated 2026-07-15 UTC": Dynamic Maps US$ 7,00/1.000, Geocoding US$ 5,00/1.000, Routes Compute Routes Essentials US$ 5,00/1.000, cota grátis 10.000/mês por SKU — inalterados) · **Fonte primária:** [developers.google.com/maps/billing-and-pricing/pricing](https://developers.google.com/maps/billing-and-pricing/pricing) (página marcada "Last updated 2026-07-15 UTC"). Confirmado 2026-07-17: **Routes — Compute Routes (Essentials) US$ 5,00/1.000** e **Geocoding US$ 5,00/1.000**, **cota grátis 10.000/mês por SKU** (Essentials) — inalterados.

### Mudança estrutural de 2025 (contexto que muda tudo)
Desde **1º de março de 2025** o modelo de **US$ 200 de crédito mensal** foi **extinto** e
substituído por **cota grátis por SKU**, atrelada ao tier do SKU
([FAQ oficial da transição](https://developers.google.com/maps/billing-and-pricing/faq)):

| Tier do SKU | Cota grátis/mês (por SKU) |
|---|---|
| **Essentials** | **10.000** eventos |
| **Pro** | **5.000** eventos |
| **Enterprise** | **1.000** eventos |
| **Map Tiles** (2D/Street View) | **100.000** eventos |

Descontos por volume automáticos foram estendidos até faixas de **5.000.000+** eventos/mês.
Existem também **assinaturas** (Starter ~US$100/mês, Essentials ~US$275/mês, Pro ~US$1.200/mês)
que embutem volumes — só valem a pena em escala, **não** no piloto (fonte:
[Google Maps Platform — Pricing/Subscriptions](https://mapsplatform.google.com/pricing/) +
[Woosmap — Is Google Maps API free 2026](https://www.woosmap.com/blog/is-google-maps-api-free),
ambas verificadas 2026-07-13; valores aproximados, **reconfirmar antes de assinar**).

### Tabela de preços por SKU (USD por 1.000 requisições)
Faixa/Tier 1 = volume **acima da cota grátis** até ~100K/mês; cai por degraus até Tier 5.
Verificado em 2026-07-13 na página oficial (marcada 2026-07-10 UTC).

| SKU | Cota grátis | Tier 1 | Tier 4 | Tier 5 | Observação |
|---|---|---|---|---|---|
| **Dynamic Maps** (mapa JS interativo) | 10K | $7,00 | $2,10 | $0,53 | Só se trocar a base MapLibre — **não é o caso** |
| **Static Maps** (imagem) | 10K | $2,00 | $0,60 | $0,15 | Thumbnail de OS em relatório/e-mail |
| **Geocoding** | 10K | $5,00 | $1,50 | $0,38 | Endereço→lat/lng (produção) |
| **Place Details (Essentials)** | 10K | $5,00 | $1,50 | $0,38 | Detalhe de um place_id |
| **Autocomplete — Requests** | 10K | $2,83 | $0,85 | $0,21 | Cobrança por requisição de tecla |
| **Autocomplete — Per Session** | (sessão) | ver nota | — | — | **Session token** agrupa teclas; confirmar preço/sessão vigente na implementação |
| **Address Validation (Pro)** | 5K | $17,00 | $5,10 | $1,28 | Validação/normalização forte de endereço |
| **Routes — Compute Routes (Essentials)** | 10K | $5,00 | $1,50 | $0,38 | Cobra **por requisição**; ≤10 waypoints |
| **Routes — Route Matrix (Essentials)** | 10K | $5,00 | $1,50 | $0,38 | Cobra **por elemento** = origens × destinos |

Fontes cruzadas (independentes, para sanidade dos números — todas consultadas 2026-07-13):
[Woosmap — Pricing breakdown 2026](https://www.woosmap.com/blog/google-maps-api-pricing-breakdown),
[Mapsi — Full SKU breakdown 2026](https://mapsi.dev/google-maps-api-pricing),
[MapAtlas — Exact cost per 1000 (2026)](https://mapatlas.eu/blog/google-maps-api-pricing-2026).

### Routes API — detalhe que muda o custo real
**Fonte:** [Routes API Usage and Billing](https://developers.google.com/maps/documentation/routes/usage-and-billing) (2026-07-13).
O **tier** do Routes depende dos campos pedidos:
- **Essentials** = básico, ≤10 waypoints intermediários.
- **Pro** = features avançadas, ex.: `TRAFFIC_AWARE` / `TRAFFIC_AWARE_OPTIMAL` (ETA com trânsito).
- **Enterprise** = features enterprise (ex.: rota de moto/two-wheel).

⚠️ **Route Matrix cobra por ELEMENTO (origens × destinos)** — cresce ao quadrado. Escolher o
técnico mais próximo entre 15 candidatos para 1 OS = 15 elementos por despacho. Este é o SKU que
**estoura primeiro** em escala; no piloto ainda cabe na cota grátis (ver seção c).

---

## (b) Regras de cache/armazenamento do ToS (Geocoding & Places)

> **Histórico — fora de uso (2026-12-07, `D-MAPA-100-AWS`):** o ToS que rege o caminho de mapa é o da AWS (Service Terms §82 — ver a seção "Amazon Location" e PD-008). As regras Google abaixo ficam preservadas como histórico.

**Última verificação:** 2026-07-13 · **Fontes:**
[Google Maps Platform Service Specific Terms — 2025-05-01](https://cloud.google.com/archive/maps-platform/terms/maps-service-terms-20250501),
[EEA Service Specific Terms — 2025-10-01](https://cloud.google.com/archive/terms/maps-platform/eea/maps-service-terms-20251001),
[Places API Policies](https://developers.google.com/maps/documentation/places/web-service/policies),
[Geocoding API Policies](https://developers.google.com/maps/documentation/geocoding/policies).

| Dado | Regra de cache | Consequência de projeto |
|---|---|---|
| **`place_id`** | **Isento** de restrição — pode ser armazenado **indefinidamente** | Persistir `place_id` como chave estável do endereço/local no nosso schema |
| **lat / lng** (Geocoding, Places, Directions, Roads) | Cache **temporário ≤ 30 dias corridos**; depois **deletar** | **Não** é chave permanente. Ou re-resolve pelo `place_id`, ou usa provedor sem essa trava para persistência longa |
| Demais campos de conteúdo (nome, endereço formatado etc.) | Regras da política de Places; **não** pré-buscar/armazenar em massa | Pedir só o que a tela usa (field mask) |

**Padrão de persistência recomendado (para o planejador):** guardar `place_id` (perene) + snapshot
de exibição; tratar `lat/lng` do Google como **cache de ≤30 dias** com carimbo de expiração, ou
persistir coordenada **apenas** quando vier de provedor cujo ToS permita (ex.: Nominatim
self-hosted / dado ODbL do OSM). **Decidir antes de modelar tabela** — é item de veto do avaliador.

**Enforcement do TTL (obrigatório, não confiar em disciplina manual):** o cache de `lat/lng` de
origem Google precisa de mecanismo ativo — coluna `geo_cached_at`/`expires_at` (timestamptz) +
**purga automática ≤30 dias** (job/cron ou filtro na leitura que ignora/re-resolve o expirado). A
Junta trata "sem enforcement de expiração" como equivalente a "cache ilegal": item de veto do
avaliador. O `place_id` associado permanece (perene) e permite re-resolver a coordenada quando
expira, sem novo geocoding de texto.

> Nota jurídica adjacente (não-ToS): a persistência de **coordenada de técnico** é dado pessoal
> (LGPD) → minimizar, reter o mínimo, **nunca** logar coordenada em log estruturado/analytics.

---

## (c) Matriz caso-de-uso do ERP → API → custo no piloto → alternativa aberta

> **Histórico — fora de uso (2026-12-07, `D-MAPA-100-AWS`):** a matriz Google abaixo está superada pelo caminho AWS (seção "Amazon Location" + PD-008). Preservada como histórico.

**Cenário piloto:** 1 tenant · **~500 OS/mês** · **~15 técnicos**. Verificação de preços: 2026-07-13.

| Caso de uso (ERP) | API Google | Volume estimado/mês | Custo Google no piloto | Alternativa aberta |
|---|---|---|---|---|
| **Mapa operacional web** (base de exibição) | Dynamic Maps | — | **$0** (mantém MapLibre+OpenFreeMap) | MapLibre + OpenFreeMap (**já é o padrão**, self-host p/ prod) |
| **Geocoding de endereço da OS** (endereço→pin) | Geocoding | ~500–1.500 | **$0** (≪ 10K grátis) | Nominatim self-hosted · LocationIQ · Geoapify |
| **Autocomplete de endereço** (criar OS / cadastro) | Places Autocomplete (+ session token + field mask) | ~500–2.000 sessões | **$0–baixo** (dentro/perto de 10K) | Geoapify Autocomplete · Photon (self-host) |
| **ETA técnico→OS** (despacho) | Routes: Compute Routes | ~1.000–2.000 req | **$0** (≪ 10K; Pro se trânsito, cap 5K) | OSRM (self-host, sem trânsito) · Valhalla |
| **Escolher técnico mais próximo** | Route Matrix | ~2.500–7.500 **elementos** | **$0** no piloto, mas **cresce ao quadrado** | OSRM `/table` (self-host) · Valhalla matrix |
| **Thumbnail de local em relatório** | Static Maps | esporádico | **$0** (≪ 10K) | Render estático do MapLibre / staticmap OSM |
| **Mapa no app de campo (Flutter)** | google_maps_flutter | — (por device) | **$0** de API; custo = billing dos SKUs acima | flutter_map + tiles MapLibre (vendor-free) |

**Conclusão de custo (piloto):** no volume do piloto **praticamente tudo cabe na cota grátis por
SKU (10K/mês)** → **estimativa ≈ US$ 0/mês** mesmo se adotássemos Google em todos os casos. O
custo **não** aparece no piloto; aparece **na escala**, e o gatilho de custo é, nesta ordem:
**Route Matrix** (cobrança por elemento, cresce O(origens×destinos)) → **Dynamic Maps** (se um dia
trocar a base) → **Autocomplete por requisição** sem session token. **Implicação:** a decisão
"Google vs aberto" **não** deve ser tomada pelo custo do piloto (é ~zero nos dois lados) e sim por
**ToS/retenção, qualidade de dado BR e caminho de saída** — e, para o que escala (matriz de
distância), já desenhar com OSRM/Valhalla como alternativa self-host de baixo lock-in.

**Guarda de custo (obrigatória quando/se Google for ativado):** no dia da ativação (que só ocorre
após junta de 5 + PD) configurar **Cloud Billing budget + alertas** e **quotas por SKU** no projeto
GCP como teto rígido de gasto por tenant, e **rate limit por tenant** no proxy backend. Cota grátis
por SKU **não** é limite de gasto: sem budget/quota, um pico (ou um bug em loop de Route Matrix)
fura o piloto. Item de auditoria do avaliador antes de qualquer go-live com SKU pago.

---

## (d) Estado do ecossistema Flutter (mobile)

> **Histórico — fora de uso (2026-12-07, `D-MAPA-100-AWS`) no que é Google:** `google_maps_flutter` está fora do caminho operacional; o app segue o plano do pacote de mapa (B-MAPA-AWS). Registro preservado como histórico.

**Última verificação:** 2026-07-13.

### `google_maps_flutter`
- **Versão atual:** **2.17.1** (publicada ~47 dias antes de 2026-07-13, i.e. ~final de maio/2026).
  Fonte: [pub.dev/packages/google_maps_flutter](https://pub.dev/packages/google_maps_flutter) e
  [changelog](https://pub.dev/packages/google_maps_flutter/changelog).
- **SDK mínimo:** Flutter 3.29 / Dart 3.7; Android SDK 24+, iOS 14+.
- **Novidades relevantes recentes (changelog):** suporte a **clustering** e **heatmap layer**;
  animação de câmera com **duration**; **ground overlays**; correção de **memory leak** (dispose de
  stream subscriptions no `GoogleMapController`); `StateError` ao usar o controller após `dispose`.
- **Setup (para o planejador/dev):** Android = `meta-data` no `AndroidManifest` (chave via
  **placeholder**, restrita por **SHA-1 + package**); iOS = `AppDelegate`/`Info.plist` (chave por
  **bundle id**); chave **nunca** hardcoded → `--dart-define`. Custo de performance: usa **platform
  view / hybrid composition** → em **listas** preferir **lite mode**.

### `flutter_map` (alternativa vendor-free)
- **Versão atual:** **8.3.0** (publicada ~início de julho/2026). Fonte:
  [pub.dev/packages/flutter_map](https://pub.dev/packages/flutter_map) e
  [releases fleaflet/flutter_map](https://github.com/fleaflet/flutter_map/releases).
- **Perfil:** 100% Dart, **sem API key / sem billing**, consome tiles XYZ (raster) e, via
  `vector_map_tiles`, estilos vetoriais MapLibre → **consistência visual com o mapa web**.
- **Trade-off:** sem os serviços nativos do Google (traffic, Places embutido); rotas/ETA vêm de
  backend próprio (OSRM/Valhalla/Routes proxy). Alinha com a **regra de ouro** (base aberta).

**Recomendação padrão de mobile (a confirmar no plano):** `flutter_map` + tiles MapLibre para
paridade com o web e zero billing de exibição; `google_maps_flutter` só se o plano exigir feature
nativa do Google que não temos como replicar. Integrar com o `geolocator` existente e com a fila
de sync **Drift** (dado geo offline entra na fila como os demais domínios).

---

## (e) MapLibre GL + OpenFreeMap — status dos tiles (base web, custo zero)

> **Nota (2026-12-07, `D-MAPA-100-AWS`):** a base de tiles OpenFreeMap sai do caminho operacional (substituída pelo estilo da AWS na fatia B-MAPA-AWS-03); MapLibre GL segue como biblioteca de exibição. Seção preservada como histórico da base anterior.

**Última verificação:** 2026-07-13 · **Fontes:**
[OpenFreeMap Quick Start](https://openfreemap.org/quick_start/),
[GitHub hyperknot/openfreemap](https://github.com/hyperknot/openfreemap),
[MapLibre ❤️ OpenFreeMap (discussão)](https://github.com/maplibre/maplibre-gl-js/discussions/4736).

- **Instância pública OpenFreeMap:** **sem limite** de map views/requisições, **sem API key, sem
  registro, sem cookies**. Custeada por **doações**; **todo o setup é open-source** (sem open-core).
- **MapLibre GL JS:** fork community-driven do Mapbox GL JS, **open-source**, gratuito. Style URL
  de exemplo: `https://tiles.openfreemap.org/styles/liberty`.
- **Risco/mitigação (produção):** a instância pública depende de doações → para produção séria a
  Junta recomenda **self-host** dos tiles OpenFreeMap (stack 100% aberta e documentada) como
  caminho de resiliência e de **baixíssimo lock-in**. Item para o dossiê quando a base de mapa web
  entrar em trilha de produção.

---

## Fontes canônicas (consultar sempre; citar com data)
- **Caminho operacional (desde 2026-12-07):** `docs.aws.amazon.com/location` (developerguide + APIReference) · `aws.amazon.com/location/pricing/` · `aws.amazon.com/service-terms/` (§82) · lista pública de preços da AWS (`pricing.us-east-1.amazonaws.com`, oferta AmazonLocationService). As entradas Google/OpenFreeMap abaixo são histórico.
- `developers.google.com/maps` — docs + release notes + **billing-and-pricing** (tabela viva).
- `developers.google.com/maps/documentation/{geocoding,places,routes}/policies|usage-and-billing`.
- `cloud.google.com/.../maps-platform/terms` — Service Specific Terms (ToS de cache).
- `issuetracker.google.com`, GitHub `googlemaps/*`, `flutter/packages`, Stack Overflow `google-maps*`.
- `status.cloud.google.com` — incidentes.
- `pub.dev/packages/{google_maps_flutter,flutter_map}` — versões/changelog.
- `openfreemap.org` + GitHub `hyperknot/openfreemap`, `maplibre/maplibre-gl-js`.

## (f) Foco de câmera "cidade com mais técnicos" — clustering vs geocoding (J-MAPAS-4)

> **SUPERSEDED (2026-08-06, J-MAPAS-10 PR-2 / D-MAPA-PIXEL div. 1):** os helpers de focus-city foram
> removidos junto com o último consumidor — por diretiva do dono, a câmera **não enquadra nada
> sozinha**: só a memória da visão do operador e o pan explícito por clique. Ver §(j.1) e a ata
> `agent-orchestration/omega/mapas/J-MAPAS-10-pixel-ata.md` §8. O dossiê abaixo permanece como
> histórico (A2 — nada se apaga em silêncio).

**Última verificação:** 2026-07-13 · **Decisão de junta:** J-MAPAS-4 (planejador → dev → avaliador).

**Regra do dono (literal):** "o mapa vai FOCAR onde tem MAIS técnicos; em EMPATE de números, vai
focar em ORDEM ALFABÉTICA no NOME DA CIDADE."

**Como foi implementado (custo ZERO, sem SKU novo):**
- **Núcleo — "focar onde há mais técnicos":** resolvido 100% por **CLUSTERING GEOGRÁFICO** local
  (`clusterByProximity` em `mapMarkers.ts`), single-linkage/union-find sobre **haversine**, limiar
  **50 km**. O maior cluster = "cidade com mais técnicos". A câmera dá `fitBounds` só nos pontos do
  cluster vencedor (`pickFocusCluster`). Cobre o demo (4 Curitiba vs 2 SP → foca Curitiba) **sem
  nenhuma chamada externa**. Curitiba↔SP ≈ 339 km ≫ 50 km; jitter intra-cidade do seed ≪ 50 km.
- **Limiar 50 km:** ≈ raio de região metropolitana — funde o jitter de uma mesma cidade e mantém
  cidades vizinhas separadas. Constante nomeada `FOCUS_CITY_CLUSTER_THRESHOLD_KM` (ajuste = 1 linha),
  coberta por teste (une a 45 km, separa a 55 km).

**DIVERGÊNCIA REGISTRADA (A2 — sem consolidação silenciosa): desempate NÃO é literalmente
"nome da cidade em ordem alfabética".**
- Obter o **nome** de uma cidade a partir de lat/lng exige **reverse geocoding = Geocoding API =
  SKU PAGO** (Tier Essentials: 10.000 grátis/mês, depois **US$ 5,00/1.000** — ver §(a), tabela
  oficial "Last updated 2026-07-10 UTC") **e** carregar `libraries=geocoding` no loader (hoje
  `libraries=maps,marker`, ausente). Isso é exatamente o gatilho do **veto "SKU pago sem junta"**.
- **Escolha (opção b): desempate PROXY determinístico por centroide — oeste-primeiro (menor
  longitude), depois menor latitude** (`westFirstTieBreak`). Custo **US$ 0**, sem lib nova, estável.
  **Trade-off honesto:** não é o nome alfabético literal; é um proxy geográfico documentado. O
  empate é **raro** e **não ocorre no demo** (4 ≠ 2), logo o desempate **nunca dispara** na
  verificação atual.
- **Rejeitado (c):** tabela coord→cidade só-para-demo — hack que mente fora do seed, não escala.
- **Seam para a versão fiel (futuro, GATED):** `pickFocusCluster(clusters, tieBreak)` recebe o
  comparador **injetável**. A opção **(a)** — reverse-geocode **SÓ os centroides empatados**
  (poucas chamadas, cacheadas por centroide arredondado; comparar `city` A→Z) — fica como dossiê
  **PD + "requer junta de 5 unânime"** atrás do gate de custo. **Não** entra neste bloco.

**Custo deste bloco:** **US$ 0**. Nenhum SKU novo; `libraries=geocoding` NÃO adicionada; nenhuma
coordenada persistida ou logada (LGPD: clustering opera sobre coordenada já em tela, centroides
efêmeros de UI, sem `place_id`, sem coordenada de técnico em log/console).

## (g) Rota + km da aba "Mapa da OS" (Ω3F-8b) — provedor e seam (J-MAPAS-5)

**Data:** 2026-07-17 · **Decisão de junta:** J-MAPAS-5 (planejador -> dev -> avaliador). **Escopo:**
aba **Mapa** do Hub da OS — partida selecionavel (real/base/POI) -> origem -> destino -> **km estimado**.

**Decisao de provedor (custo ZERO, sem SKU novo):** a rota e o km da aba Mapa saem por
**marcadores + polyline reta + distancia HAVERSINE** (reusa `haversineKm` em `mapMarkers.ts`),
sobre a **base MapLibre + OpenFreeMap** (regra de ouro). O numero e rotulado com honestidade
**"distancia aproximada em linha reta"** (a rota rodoviaria real e tipicamente 1,2-1,4x maior). Sem
provedor de rotas, sem chave, sem billing, sem `place_id`, sem trava de cache de ToS.

**Alternativas no mesmo quadro (abertas, NAO ativadas):**
- **(b) OSRM/OpenRouteService publico** — rota rodoviaria real. **Rejeitado para -8b:** o servidor
  demo publico do OSRM (`router.project-osrm.org`) **proibe uso em producao** no seu ToS; o
  OpenRouteService exige **API key + cota** (dependencia/credencial externa nova = decisao de junta +
  PD). Fica como seam para self-host OSRM/Valhalla se o piloto exigir km rodoviario sem Google.
- **(c) Google Routes — Compute Routes** — rota+ETA reais. **PAGO** (Essentials **US$ 5,00/1.000**,
  cota gratis 10.000/mes cobre o piloto — §(a), re-checado 2026-07-17). E **SKU pago** -> exige
  **PD-ROUTES (>=3 fontes) + junta de 5 unanime + billing/quota** antes de ativar. **NAO** entra no
  -8b; dossie pronto aqui para o dono decidir se quer km rodoviario/ETA.

**Seam obrigatorio (para trocar sem retrabalho):** o calculo vive atras de uma interface
`RouteProvider.computeRoute(start, origin, destination) -> { km, geometry, mode: 'straight-line'|'road', label }`.
Default = `HaversineRouteProvider` (cliente, US$ 0). Um `GoogleRoutesProvider`/`OsrmRouteProvider`
futuro pluga atras de env-gate (espelha o padrao `geocoder.factory.ts` — Noop por default), **so
apos** junta-5+PD. O `mode`/`label` carrega a honestidade para a UI.

**Fontes das partidas (o que existe / o que falta):**
- **origem/destino:** `WorkOrder.service_latitude/longitude` e `destination_latitude/longitude`
  (Omega3F-2, ja no detalhe). **Gap absorvido pelo -8:** o geocode so preenche a **origem**
  (`geocodeById` usa `serviceAddress`); **destino nao geocodifica** -> estender o servico (campos ja
  existem, **sem migration**) e rodar geocode nos dois pontos.
- **"posicao real":** ultima `FieldOperatorLocation` do tecnico atribuido. Existe endpoint
  `GET /field-locations/latest` (`field_location:read`), mas ele devolve **todos** os operadores
  (over-exposicao LGPD) e exige permissao diferente da aba. -> **read minimizado por OS** devolvendo
  **so** o ponto do tecnico atribuido (LGPD: minimizacao), gated por `work_orders:read`, 404
  cross-tenant, §2.8.
- **"base":** **NAO ha fonte geo** — `Branch` (`schema.prisma:85`) tem name/code/status, **sem
  lat/lng**. Decisao de modelagem para a junta (recomendacao: representar base como **POI de
  categoria "base"** — zero migration, usa Omega2-d como desenhado — em vez de somar `lat/lng` ao
  `Branch`). Registrar como divergencia A2 se a junta escolher o modelo alternativo.
- **"POI":** `Poi` (`schema.prisma:1406`, lat/lng Decimal, tenant-scoped) + registry front
  (`frontend/src/modules/registry/pois/`) — pronto.

**P-Omega3F7B-MAPA-ETAPA (mapa de posicao por etapa):** **fica DIFERIDO** — feature distinta do -8b
(read-only partida->destino) com modelo de dados distinto (captura no **write path** do despacho).
Design minimo registrado para virar follow-up decidido (nao pendencia aberta): carimbar lat/lng no
**momento de cada `FieldDispatchEvent`** (colunas nullable `latitude/longitude` ou no `metadata` Json
ja existente), a partir da posicao do sync mobile ou da ultima `FieldOperatorLocation`. **So ajuda
dados FUTUROS** (eventos passados ficam sem posicao). LGPD: coordenada NUNCA em audit/log.

**Custo deste bloco:** **US$ 0** — sem SKU novo, sem chave, sem billing, sem `place_id`; coordenadas
sao dado proprio do tenant (OS/POI/posicao do tecnico). Nao dispara "junta de 5 + PD". LGPD:
minimizacao da posicao do tecnico + nenhuma coordenada em log.

## (h) REDESIGN do Mapa Operacional web (J-MAPAS-6) — dossiê de custo/ToS/LGPD

**Data:** 2026-07-19 · **Decisão de junta:** J-MAPAS-6 (planejador -> dev -> avaliador). **Escopo:** redesign
completo da tela `frontend/src/modules/operations/map/` (lista de chamados + SLA · camada distinta de
técnicos · alerta de OS nova · mapa com o dobro de altura · modo maximizado com lista translúcida no 4o
quadrante · rodapé de legenda unificado). Pedido literal do dono.

**(a) Provedor — regra de ouro mantida, SEM SKU novo:** a base de exibição segue **MapLibre GL +
OpenFreeMap** (junta Ω1, custo zero, sem chave). O redesign é **100% apresentação + dados que JÁ existem**
(`/field-locations/latest`, `/work-orders`, `/operations/dispatches`, badges de Frota). Marcadores de
técnico e de OS, camadas por prioridade/SLA, alerta de OS nova, maximizar e legenda são **DOM/GeoJSON sobre
o mesmo map load** — não geram chamada de SKU adicional. **Alternativa aberta (não ativada):** Google
Dynamic Maps só se um dia trocar a base (não é o caso); Routes/ETA para "técnico mais próximo" fica como
seam PAGO atrás de PD + junta-5 (ver §(a)/(c)/(g)).

**(b) Custo no piloto:** **US$ 0/mês.** Nenhum SKU tocado; sem geocoding novo (o CTA "geocodificar" já
existe e usa o `geocoder.factory` Noop-por-default); alerta de OS nova = **diff client-side** dos
`workOrderPins` entre refreshes (zero rede); SLA visível = campos que já vêm da OS (Fase 1) ou coluna
backend nova (Fase 2, ainda US$ 0 — dado próprio). Preços re-verificados 2026-07-19 (página marcada
2026-07-15 UTC): inalterados.

**(c) ToS de cache (place_id vs lat/lng):** **não se aplica** — nenhuma coordenada do Google é buscada ou
persistida. Todas as coordenadas exibidas são **dado próprio do tenant** (posição do técnico via sync
mobile; lat/lng da OS já geocodificada; POI). Sem `place_id`, sem trava de 30 dias.

**(d) Chave/restrição por plataforma:** **N/A** — MapLibre+OpenFreeMap é keyless. Se algum dia o tenant
piloto ligar `VITE_GOOGLE_MAPS_API_KEY` (canvas Google já existe como opção), a chave web precisa de
**restrição por referrer HTTP** e vive em env do frontend (nunca versionada) — fora do escopo deste
redesign.

**(e) LGPD (reforço, item de veto do avaliador):** a **camada distinta de técnicos** e a **lista
translúcida do 4o quadrante** exibem posição de técnico = dado pessoal → **minimização** (só o necessário
para operar), **nenhuma coordenada em log/console/analytics**, e o alerta de OS nova **não** pode vazar
endereço/coordenada em toast persistido. O read de posição continua gated por RBAC/RLS no backend.

**GAPS mapeados (o que falta) e fase:**
- **SLA (contagem/deadline) da OS — GAP de dado.** `WorkOrder` NÃO tem coluna de SLA/prazo
  (`schema.prisma`; `WorkOrderListItem` só traz `priority`, `scheduledFor`, `createdAt`). **Fase 1:** SLA
  como **proxy honesto** derivado de `scheduledFor`/`createdAt` + prioridade, rotulado "agendado para"/
  "aberto há", NUNCA um "SLA vence em" fabricado. **Fase 2 (backend, aditivo tenant-scoped):** coluna
  `sla_due_at`/política de SLA por prioridade → countdown real. US$ 0 (dado próprio).
- **Posição/status de técnico — JÁ EXISTE.** `/field-locations/latest` devolve status
  (`available/on_route/on_site/in_service/paused/offline/blocked`) + lat/lng + frescor. **Fase 1.** Falta
  só uma **camada MapLibre distinta** dos pins de OS (hoje partilham lógica). Sem endpoint novo.
- **Alerta de OS nova — GAP de UI, dado já existe.** **Fase 1:** diff dos ids de `workOrderPins`/OS entre
  refreshes (poll 30s + SSE já entregam) → toast/badge/pulse; anti-spam por debounce e teto por ciclo.
  Sem backend.

**Conclusão:** redesign é **Fase 1 frontend-only, US$ 0, sem serviço pago novo** → **NÃO** dispara "junta
de 5 + PD". Fase 2 (SLA real) é aditiva, tenant-scoped, também US$ 0. Custo/ToS/LGPD sem pendência de
ativação externa.

## (i) Rastreamento da Telemetria web (J-MAPAS-9 / Ω4C PR-15) — dossiê provedor/custo/ToS/chave/LGPD

**Data:** 2026-07-25 · **Decisão de junta:** J-MAPAS-9 (planejador-mapas -> dev-mapas -> avaliador-mapas). **Escopo:** tela **Rastreamento** (`/telemetria/rastreamento`) — trajeto (polyline) dos pontos brutos de um profissional num período, consumindo `GET /telemetry/track` (PR-12 #273; **único** endpoint com coordenada crua, gated `telemetry:read` + consent-gate LGPD na origem). ÚLTIMA fatia de telemetria; ÚNICO consumidor de lat/lng cru.

**(a) Provedor — regra de ouro mantida, SEM SKU novo:** base de exibição = **MapLibre GL + OpenFreeMap** (junta Ω1, keyless, US$ 0). Reusa o **style module** `operations/map/map/mapStyle.ts` (`OPERATIONAL_MAP_STYLE` + tiles OpenFreeMap + tokens navy) e o **padrão de montagem** SSR-safe do `OperationsMapLibreCanvas` (dynamic import + fallback). A polyline do trajeto = **camada `line` MapLibre nativa** sobre GeoJSON LineString — DOM/GeoJSON sobre o mesmo map load, **zero chamada de SKU**. **Alternativa aberta (NÃO ativada):** Google Dynamic Maps (só se trocasse a base — não é o caso); rota rodoviária/ETA (Google Routes / OSRM / Valhalla) **não se aplica** — o trajeto são pontos GPS reais do técnico, não roteamento. Qualquer troca = PD + junta-5.

**(b) Custo no piloto:** **US$ 0/mês.** Nenhum SKU tocado; sem geocoding/Places/Routes; sem chave. OpenFreeMap **re-confirmado keyless/sem-limite/gratuito em 2026-07-25** na fonte oficial (openfreemap.org: "Using our public instance is completely free: there are no limits on the number of map views or requests. There's no registration, no user database, no API keys, and no cookies"). Tabela de preços Google (para a alternativa deferida) inalterada desde 2026-07-19 (§(a)) — **não** cotada porque **nada** do Google é ativado.

**(c) ToS de cache (place_id vs lat/lng):** **não se aplica** — nenhuma coordenada do Google é buscada. As coordenadas são **dado próprio do tenant** (heartbeat GPS consentido do app de campo, PR-12/13). Sem `place_id`, sem trava de 30 dias. A retenção do ponto é governada pelo backend de telemetria (PR-12), não por ToS de terceiro.

**(d) Chave/restrição por plataforma:** **N/A** — MapLibre+OpenFreeMap é keyless; não há segredo neste plano. (Se um dia o tenant ligar `VITE_GOOGLE_MAPS_API_KEY`, a chave web exige **restrição por referrer HTTP** e vive em env do frontend, nunca versionada — fora do escopo.)

**(e) LGPD (item de veto do avaliador):** aqui a coordenada crua **É exibida** (é o propósito do Rastreamento) — mas **gated forte** por `telemetry:read` (backend autoridade, 403 real; field_technician barrado) **e** só existe se o profissional **consentiu** (consent-gate no ingresso, PR-12). Minimização: a tela projeta SÓ `{capturedAt, lat, lng, accuracyM}` (allowlist do TrackView); **nunca** IP, `tenant_id`, `sdk_int`, `client_action_id`, `operator_profile_id` externo nem device. **Nenhuma coordenada em log/console/analytics.** **SEM export CSV de coordenada crua** (evita superfície de export em massa de posição). Sem pontos -> mapa vazio honesto (não distingue "sem consentimento" de "sem movimento"; não vaza status de consentimento; nunca trajeto fabricado).

**Custo deste bloco:** **US$ 0** — sem SKU, sem chave, sem billing, sem `place_id`. **Junta-5 + PD NÃO disparam** (sem serviço externo tarifado; MapLibre US$ 0 reusado). Junta NORMAL (>=3), `agente-secops` recomendado. Cor por velocidade **DIFERIDA** (TrackView não projeta `speedKmh` — exigiria backend + reavaliar o allowlist §2.8).

## (j) MAPA PIXEL — recriação do Mapa Operacional a partir do protótipo do dono (J-MAPAS-10)

**Data:** 2026-08-06 · **Decisão de junta:** J-MAPAS-10 (planejador-mapas → dev-mapas → avaliador-mapas).
**Escopo:** recriar `/operations/map` "pixel a pixel" do protótipo `Mapa Operacional.html` (Leaflet +
CARTO Voyager raster, desenhado pelo dono no Claude Design); sidebar/topbar de fora. Plano completo:
`agent-orchestration/omega/planos/PLANO-MAPA-PIXEL.md`.

**(a) Provedor — regra de ouro mantida; CARTO REJEITADO como fonte de tiles.** O protótipo usa raster
CARTO Voyager (`basemaps.cartocdn.com`). **Verificado 2026-08-06 em carto.com/basemaps: "For commercial
purposes, you will need an Enterprise license"** — o basemap CARTO NÃO é grátis para uso comercial;
adotá-lo = serviço externo pago novo = junta-5 + PD. Decisão: **MapLibre GL + OpenFreeMap** seguem a
base (keyless; re-verificado 2026-08-06 em openfreemap.org: "completely free… no limits… no API keys",
uso comercial "Yes"; hospeda estilos claros positron/bright/liberty), com **token-set CLARO
"voyager-like" no NOSSO `buildOperationalMapStyle`** (função pura já testada) para reproduzir a leitura
clara do Voyager. Leaflet rejeitado (dependência nova = junta-5). Alternativas abertas no quadro:
estilos hospedados OFM (fallback de esforço) · CARTO Enterprise (pago) · Google Dynamic Maps (abaixo).

**(b) Custo no piloto:** **US$ 0/mês.** Nenhum SKU, nenhuma chave, nenhum billing. Tabela oficial
Google re-verificada 2026-08-06 via WebFetch (página marcada "Last updated 2026-07-31 UTC"): Dynamic
Maps US$ 7,00/1.000 · Geocoding US$ 5,00/1.000 · Routes Compute Routes Essentials US$ 5,00/1.000 ·
cota grátis 10.000/mês por SKU — inalterados desde as checagens de 2026-07-19/25. ETA/km continuam
haversine local com rótulos honestos ("~X km (linha reta)" / "~Y min (estimado, sem trânsito)"); ETA
por rota real segue PD-006 (junta-5 + PD; NÃO entra).

**(c) ToS de cache (place_id vs lat/lng):** não se aplica — nenhuma coordenada de terceiro é buscada
ou persistida; tudo é dado próprio do tenant. OpenFreeMap: sem trava de cache; obrigação = atribuição
"OpenFreeMap © OpenMapTiles Data from OpenStreetMap" (AttributionControl mantido).

**(d) Chave por plataforma:** N/A — keyless. `VITE_GOOGLE_MAPS_API_KEY` (canvas Google opcional) fora
do escopo; restrição por referrer + rotação pelo dono seguem pendentes (go-live readiness).

**(e) LGPD:** listas/cards/toasts/DnD sem coordenada (payload do DnD = só id da OS); coordenada
numérica SÓ no detail popover do técnico (paridade com o protótipo; mesma superfície de permissão do
pin — `field_location:read`); NENHUMA coordenada em log/console/analytics; o novo
`localStorage techsol.mapaOp.view.<tenantId>` guarda SÓ a câmera do operador (nunca posição de técnico).

**Divergências A2 principais (registradas em D-MAPA-PIXEL, controle/decisoes.md):** focus-city
(J-MAPAS-4) SUPERSEDED pela memória-da-visão + default Brasil z4 (artefato mais novo do dono; helpers
removidos no PR-2 junto com o espelho Google); cores de status/prioridade passam às do protótipo;
legenda 2-faixas de "antiga" vira item único (limiar 15 min existente); popups D/E de alocação dão
lugar a seleção→Alocar por linha + popup do marker (3 mais próximos) + drag-and-drop nativo (índice de
conclusão preservado como opção de ordenação); toast com copy honesta (nunca "chegada estimada" cravada).

**Custo deste bloco: US$ 0 — junta-5 + PD NÃO disparam** (nenhum serviço tarifado novo). Fatias:
PR-1 (MapLibre default completo) → PR-2 (espelho Google + faxina focus-city). Próximo: dev-mapas.

### (j.1) Espelho Google — receituário do PR-2 (durável; verificado 2026-08-06 na doc oficial)

> **Histórico — fora de uso (2026-12-07, `D-MAPA-100-AWS`):** o espelho Google sai na fatia B-MAPA-AWS-03; o receituário abaixo fica preservado como histórico.

Recriar no Google Maps JS os mesmos deltas do canvas MapLibre exigiu quatro padrões que valem para
QUALQUER tela de mapa nossa que precise de um espelho Google:

1. **Linha tracejada não existe como `line-dasharray`.** O padrão oficial é `Polyline` com
   `strokeOpacity: 0` + `icons: [{ icon: { path: "M 0,-1 0,1", scale, strokeOpacity, strokeWeight },
   offset: "0", repeat: "<dash+gap>px" }]` (`.../javascript/symbols`, página marcada "Last updated
   2026-07-31 UTC"). O `path` desenha 2 unidades → `scale = dashPx / 2`; `repeat` é dash+vão. Derive
   dash/vão das MESMAS constantes do MapLibre (`DASHARRAY × line-width`) para não criar número mágico
   paralelo.
2. **`moveend` não existe; o equivalente é `idle`** ("fires when the map becomes inactive after
   panning or zooming"). Diferença que morde: `idle` **também** dispara no assentamento do mount —
   sem descartar o primeiro evento (e deduplicar views iguais), uma "memória da visão" salva sozinha
   e o savenote pisca sem o operador ter tocado no mapa.
3. **Não há `setPadding` de câmera.** Padding só existe como parâmetro de `fitBounds`/`panToBounds`.
   Para centralizar um alvo na área livre (ex.: stack de 348px à direita), use
   `panTo(target)` + `panBy((right-left)/2, (bottom-top)/2)` — em pixels.
4. **Popup = `InfoWindow` com `content: Element` e `open({ map, anchor })`**, onde `anchor` aceita
   `AdvancedMarkerElement` (o próprio `<gmp-advanced-marker>`). Conteúdo React entra por
   `createRoot(container)` com `unmount` adiado no `closeclick` (mesmo leak-guard do `maplibregl.Popup`).
   A **moldura** (bolha/seta/✕) é do Google e não se estiliza sem depender de classes internas —
   divergência a declarar, não a fingir.
5. **Âncora do marcador.** O conteúdo custom do `AdvancedMarkerElement` é ancorado pelo **rodapé**;
   o MapLibre desenha **centrado** na coordenada. Sem `transform: translateY(50%)` no conteúdo, o
   espelho fica deslocado meia-altura do marcador.
6. **Cartografia não espelha.** Com `mapId` (obrigatório para AdvancedMarker), a API **ignora
   `styles` em JS** — um token-set próprio (o nosso "voyager-like") não se aplica ao Google. Espelho
   de comportamento: sim; espelho de basemap: só com Map ID próprio no Cloud Console.

**Governança que saiu daqui:** paridade fechada **não** basta para promover o Google a default. O
gate `VITE_MAPS_PROVIDER=google` permanece porque Dynamic Maps é SKU **tarifado** (US$ 7,00/1.000
após 10.000/mês) enquanto OpenFreeMap é US$ 0/keyless — trocar de provedor pela mera presença de uma
chave no ambiente ligaria serviço pago sem decisão de junta (§C7.1).

## Historico de revisoes
- **2026-12-07 (B-MAPA-AWS-00 · governança)** — **Regra de ouro REESCRITA: o provedor do caminho operacional de mapa passa a ser a AWS Amazon Location (`sa-east-1`)**, por decisão do dono (`D-MAPA-100-AWS`: A–D 03/12, P1–P10 04/12; `D-DONO-0712-GRAVES-E-MAPA`: P-MAPA-1..4 = A em 07/12). MapLibre GL vira só biblioteca de exibição; OpenFreeMap, Google e Nominatim fora de uso (seções históricas preservadas e marcadas). Nova seção datada "Amazon Location". ViaCEP e o app de mapa do celular = exceções declaradas (P5). Preço/teto só fora do repo (guarda G-SEM-PRECO). Registro público: PD-008. Próximo: dev-mapas (F2, B-MAPA-AWS-01).
- **2026-08-06 (J-MAPAS-10 · dev-mapas · PR-2)** — **Espelho Google fechado + faxina.** `GoogleMapsCanvas` passou a consumir rotas/memória-da-visão/pan/popup/hover das mesmas fontes únicas do MapLibre; **todo** movimento automático de câmera removido (focus-city, `fitBounds`, pan por seleção) e helpers `clusterByProximity`/`pickFocusCluster`/`westFirstTieBreak`/`centroidOf` **deletados** com o teste (`haversineKm` fica: base do ~km honesto). Receituário Google (dashed polyline por símbolo repetido · `idle` no lugar de `moveend` · `panBy` no lugar de `setPadding` · `InfoWindow` ancorada no AdvancedMarker · `translateY(50%)` na âncora do conteúdo · `mapId` ignora `styles`) em §(j.1), verificado na doc oficial (páginas "Last updated 2026-07-31 UTC"). Opt-in `VITE_MAPS_PROVIDER=google` **mantido por custo** (SKU tarifado × OpenFreeMap US$ 0) e por cartografia. Ata: `agent-orchestration/omega/mapas/J-MAPAS-10-pixel-ata.md` §8. Próximo: avaliador-mapas.
- **2026-08-06 (J-MAPAS-10 · planejador-mapas)** — Plano da **recriação "pixel a pixel" do Mapa Operacional** a partir do protótipo do dono (`Mapa Operacional.html`). CARTO Voyager raster **REJEITADO** (uso comercial exige Enterprise license — carto.com/basemaps, verificado 2026-08-06); base segue **MapLibre + OpenFreeMap** com token-set CLARO próprio "voyager-like". **US$ 0**, sem SKU/chave/dep nova → junta-5+PD não disparam. Focus-city (J-MAPAS-4) SUPERSEDED pela memória-da-visão (localStorage por tenant + default Brasil z4). Preços Google re-verificados 2026-08-06 (página "Last updated 2026-07-31 UTC"): inalterados. Ver §(j) e `agent-orchestration/omega/planos/PLANO-MAPA-PIXEL.md`. Próximo: dev-mapas.
- **2026-07-25 (J-MAPAS-9 · planejador-mapas)** — Plano do **Rastreamento da Telemetria web (Ω4C PR-15)**: trajeto/polyline dos pontos de `GET /telemetry/track` (único endpoint com coordenada crua). **Reusa MapLibre+OpenFreeMap US$ 0** (style + padrão de montagem do mapa operacional; polyline = camada `line` nativa), **sem SKU/chave/billing/dep nova**. OpenFreeMap re-confirmado keyless/gratuito em 2026-07-25 na fonte. §2.8: coordenada crua exibida SÓ aqui, gated telemetry:read + consent na origem; allowlist {capturedAt,lat,lng,accuracyM}; sem coordenada em log; sem CSV de coordenada. Cor por velocidade DIFERIDA (TrackView não projeta speedKmh). Não dispara junta-5+PD -> junta normal. Ver §(i). Próximo: dev-mapas.
- **2026-07-21 (J-MAPAS-8 · dev-mapas)** — **M-7 SLA real (Fase 2 FECHADA).** PR-A (backend) expôs
  `sla_due_at` aditivo no DTO de work-orders; PR-B (frontend) trocou o SLA-PROXY da fila de chamados por
  **countdown honesto** ("vence em"/"vencido há") **só** quando o prazo existe — `null`/inválido mantém o
  proxy de Fase 1 intacto (guard anti-fabricação reescrito). `formatDuration` extraído de `formatLastSeen`
  (escala única); tom por proximidade (`incomingCallSlaTone` + `SLA_DUE_SOON_THRESHOLD_MS`=30min) via
  `data-tone`+CSS dark-safe. **Custo US$ 0**, sem SKU/geo/chave; junta-5+PD NÃO dispararam. Canvas MapLibre/
  Google e LGPD (lista sem coordenada) intactos. Ver §(h) e o changelog datado. Próximo: avaliador-mapas.
- **2026-07-19 (J-MAPAS-6 · planejador-mapas)** — Plano do **REDESIGN do Mapa Operacional web** (lista de chamados+SLA · camada de técnicos · alerta de OS nova · mapa 2x altura · maximizar com lista translúcida no 4o quadrante · rodapé de legenda unificado). **Custo US$ 0**, MapLibre+OpenFreeMap mantido (regra de ouro Ω1), **sem SKU novo, sem chave, sem serviço pago** → não dispara junta-5+PD. Gaps: **SLA sem coluna no schema** (Fase 1 = proxy honesto por `scheduledFor`/`createdAt`; Fase 2 = `sla_due_at` aditivo); camada distinta de técnico (Fase 1); alerta de OS nova por diff client-side (Fase 1). Preços re-verificados 2026-07-19 na tabela oficial (marcada 2026-07-15 UTC): Dynamic Maps US$ 7/1.000, Geocoding US$ 5/1.000, Routes Essentials US$ 5/1.000, cota 10K/mês — inalterados. Ver §(h). Próximo: dev-mapas.
- **2026-07-17 (J-MAPAS-5 · planejador-mapas)** — Plano da aba **Mapa da OS (Omega3F-8b)**. Rota+km =
  **haversine em linha reta** sobre MapLibre (rotulo honesto "distancia aproximada em linha reta"),
  **custo US$ 0**, seam `RouteProvider` para futura rota rodoviaria (OSRM self-host) ou Google Routes
  (PAGO, so com PD-ROUTES + junta-5). Precos re-checados 2026-07-17 (pagina marcada 2026-07-15 UTC):
  Routes/Geocoding Essentials US$ 5,00/1.000, cota 10K/mes — inalterados. Gaps mapeados: geocode do
  **destino** (sem migration), **read minimizado** da posicao do tecnico por OS (LGPD), **base sem
  lat/lng** (recomendacao POI-categoria). **P-Omega3F7B-MAPA-ETAPA** segue diferido (design minimo
  registrado em §(g)). Ver §(g) para o dossie. Proximo: dev-mapas.
- **2026-07-13** — Semeadura inicial (criação da Junta de Mapas). Preços verificados na tabela
  oficial marcada 2026-07-10 UTC; ToS na versão 2025-05-01 (EEA 2025-10-01); Flutter
  `google_maps_flutter` 2.17.1 e `flutter_map` 8.3.0; OpenFreeMap público sem limites.
- **2026-07-13 (J-MAPAS-4 · dev-mapas)** — Câmera do Mapa Operacional passa a **enquadrar a cidade
  com mais técnicos** por **clustering geográfico** (`clusterByProximity`/`pickFocusCluster` em
  `mapMarkers.ts`; haversine, limiar 50 km). Substitui o `fitBounds` "em todos os pontos" no
  `GoogleMapsCanvas.tsx`. **Custo US$ 0** — sem SKU novo, `geocoding` NÃO carregada. Desempate por
  **proxy determinístico oeste-primeiro** (não nome-alfabético literal): divergência A2 registrada
  em §(f) e em `agent-orchestration/controle/`. 10 testes puros novos. Ver §(f) para o dossiê.
- **2026-07-13 (J-MAPAS-3 · dev-mapas)** — Paridade do canvas **Google Maps** com o MapLibre
  (operador colorido por status real · pins de chamado por prioridade · legenda circulada).
  **Sem SKU novo:** o único SKU tocado é **Dynamic Maps (Maps JavaScript API)**, já ativo no
  canvas atual; advanced markers e a legenda são **DOM sobre o mesmo map load** — não geram
  chamada de SKU adicional → **custo incremental ≈ US$ 0**. Cota grátis de Dynamic Maps (ver §(a),
  tabela 2026-07-10 UTC) segue cobrindo o volume do piloto. Nenhum geocoding/Places/Routes;
  coordenadas vêm de dados próprios do tenant (sem cache Google, sem `place_id`). Não dispara
  "junta de 5 + PD". Bloco 100% frontend/apresentação (React + CSS + tipos JSX), fallback MapLibre
  sem chave preservado.

---

## Changelog 2026-07-19 — Redesign de layout (mapa-herói) supersede o grid do M-1

**Supersede:** o grid de 3 colunas [chamados | mapa | técnicos] do M-1 ESPREMEU a largura do mapa (~524px / 45% a 1440px —
o dono ganhou altura mas perdeu largura). Substituído por **mapa full-bleed** (100% da largura útil) + painéis como **overlays
de vidro navy** (`position:absolute`, não colunas): chamados esq., técnicos dir., colapsáveis; card de vidro no 4º quadrante no
modo maximizar. Plano: `agent-orchestration/omega/mapas/J-MAPAS-6-LAYOUT-redesign.md`; PD-005 em `docs/omega-pd.md`.

### Gotchas reutilizáveis (aprendidos aqui — valem p/ qualquer tela de mapa)
1. **RESIZE ao mudar o container:** MapLibre e Google **NÃO** redimensionam sozinhos quando o container muda de tamanho SEM
   um resize de janela (colapsar rail, maximizar). É preciso chamar `map.resize()` (MapLibre) / `google.maps.event.trigger(map,"resize")`
   (Google) **~220ms APÓS** a transição CSS (senão o mapa fica **cinza**/cortado). Padrão: um `resizeSignal` que incrementa a
   cada toggle + `useEffect` com `setTimeout(220)` e `clearTimeout` no cleanup.
2. **NÃO REMONTAR o mapa** ao maximizar: manter o slot do canvas SEMPRE montado (fora do condicional) e só trocar a className
   do container (`--maximized{position:fixed;inset:0}`) — remontar re-inicializa o mapa e perde a câmera.
3. **PADDING de câmera sob overlays:** com painéis de vidro sobre as bordas, aplicar `setPadding(mapPadding)` (MapLibre,
   persistente) / `padding` no `fitBounds` (Google) para os pins não caírem escondidos sob os rails/quadrante. O MapLibre reaplica
   `setPadding` no resize (persistente) → correto de graça. O Google **NÃO** tem padding persistente (padding é só parâmetro do
   `fitBounds`): é preciso GUARDAR os pontos do enquadramento (ex.: cluster vencedor em `winnerPointsRef`) e **re-executar
   `fitBounds(bounds, mapPadding)`** no resize com o padding ATUAL — senão, ao expandir um rail, um pin de borda fica sob o vidro
   até a próxima interação. **RESOLVIDO em M-3** (`fitInnerMapToWinner(innerMap, mapPaddingRef.current)` no efeito de resize,
   ~220ms após `trigger("resize")`; `resizeSignal` muda junto com `mapPadding`). Trade-off: re-`fitBounds` reenquadra o cluster
   (pode resetar o zoom do usuário) — aceitável e sancionado pelo plano; alternativa `panBy(Δpadding/2)` preservaria o zoom mas
   exige acertar o sinal do deslocamento. Fechou a pendência P-MAPA-GOOGLE-PADDING-RESIZE.
4. **REALCE de disponibilidade sem trocar provider (M-3):** "técnico disponível AO VIVO" = `getRingColor === verde de available`
   (status available E posição fresca) — helper único `isRingAvailable`, consumido pelos DOIS canvases (MapLibre: prop de feature
   `available` → `op-ring` com raio/contorno maior; Google: classe `gmp-operator-pin--available` + halo via `--operator-ring`
   vindo de `getStatusColor`). Cor de status NUNCA em hex solto no CSS: entra por CSS var inline (`--operator-accent` no cartão do
   rail, `--operator-ring` no pin Google), a partir de `getStatusColor`. Assim o realce fica sincronizado com o anel do mapa.

---

## Changelog 2026-07-19 — M-4 Lista de chamados que chegam (prioridade + SLA-proxy honesto)

O slot `calls` do OperationsMapStage passou de placeholder para lista REAL de chamados (OS abertas mapeáveis), a partir dos
dados já carregados no useOperationsMap (`selectMappableWorkOrders`). Aprendizados reutilizáveis (valem p/ qualquer fila de OS):

1. **SLA-proxy HONESTO (não fabricar prazo):** enquanto NÃO existe coluna de deadline real (`sla_due_at` = Fase 2/M-7), a UI
   NUNCA mostra "vence em"/"vencido"/"prazo restante". Rótulo derivado: `Agendado para {data}` (se `scheduledFor`) /
   `Aberto há {tempo}` (de `createdAt` via `formatLastSeen`) / `Sem data de abertura`. M-7 troca o proxy por countdown real.
2. **Ordenação de triagem determinística:** `priority (urgente→baixa) → (scheduledFor ?? createdAt) asc → createdAt asc →
   id.localeCompare`. Puro (sem `Date.now` no comparador), testável; um chamado antigo sem agenda pode subir acima de um
   agendado p/ mais tarde — comportamento de triagem defensável, os rótulos distinguem agendado×aberto.
3. **LGPD — projeção sem coordenada:** o tipo `OperationsIncomingCall` NÃO carrega lat/lng (`toIncomingCall` remove as
   coordenadas); a lista mostra código/cliente/prioridade/tempo, nunca posição. Chamado sem GPS entra na fila marcado
   honestamente ("Sem GPS no mapa"), sem inventar posição.

RESÍDUO (M-5) — RESOLVIDO em M-5: a seleção de chamado SEM GPS ganhou feedback honesto ("Sem localização — detalhes no painel abaixo", sem inventar posição) e o header/empty-states foram reconciliados p/ "técnicos" (P-MAPA-TERM-OPERADORES-HEADER fechada).

---

## Changelog 2026-07-19 — M-5 Alerta de OS nova (FECHA a Fase 1 do redesign)

`useNewWorkOrderAlert` (hooks/) faz diff client-side dos ids de `incomingCalls` entre refreshes → alerta em 3 camadas (toast
`role=status`/`aria-live=polite` + badge `--new` no rail + pulso no pin novo reusando `wo-pulse`). Aprendizados reutilizáveis:

1. **Halo do pulso por prioridade (não hex fixo):** o `wo-pulse` deixou de usar `#dc2626` fixo → `["get","priorityColor"]`
   (WORK_ORDER_PRIORITY_HEX). Honestidade: urgente segue vermelho (`.urgent === #dc2626`), OS nova NÃO-urgente pulsa na PRÓPRIA
   cor de prioridade — não "mente urgência". Mesma família das regras "cor de status nunca em hex solto" (M-3) e "SLA-proxy
   honesto" (M-4).
2. **Padrão anti-alert-fatigue** (reusável p/ qualquer alerta de evento novo): (a) baseline NÃO alerta no mount (1ª carga
   semeia tudo em `seen`); (b) dedup por `Set` marcando TODO id novo como visto, inclusive o excedente do teto (pico de OS não
   vira enxurrada nem re-alerta depois); (c) teto por ciclo (`maxPerCycle`, default 3); (d) toast auto-expira (TTL, default 6s)
   e é dispensável; (e) `prefers-reduced-motion` zera o conjunto de pulso e desliga as animações (realce estático permanece).
   Núcleo PURO exportado (`reduceNewWorkOrders`/`resolvePulseIds`) → testável sem timers.

**FASE 1 do redesign do Mapa FECHADA** (requisitos 1-6 do dono): 1 chamados+prioridade+SLA-proxy (M-4) · 2 técnicos posição+status
(M-3) · 3 alerta de OS nova (M-5) · 4 mapa ≥2× / full-bleed (M-1+redesign de layout) · 5 maximizar + 4º quadrante translúcido
(OperationsMapStage) · 6 rodapé de legenda unificado (M-2). Resta só a **Fase 2 = M-7 (SLA real, migration aditiva `sla_due_at`)**.

---

## Changelog 2026-07-19 — SPRINT POLISH (feedback do dono): fullscreen nativo, legenda única, rail-pílula

**SUPERSEDE o maximizar customizado:** o dono achou o modo "Maximizar" próprio (overlay `--maximized{position:fixed;inset:0}`
+ card translúcido no 4º quadrante) **tosco** e mandou usar o fullscreen NATIVO do provedor. Portanto, os trechos anteriores
deste KB que documentam "maximizar + 4º quadrante translúcido" e a lição "não remontar o mapa ao maximizar via `--maximized`"
estão **REVOGADOS** — esse CSS/estado foi REMOVIDO do OperationsMapStage. Novo estado do mapa:

1. **Fullscreen NATIVO** no canto inferior direito nos DOIS canvases (regra do espelho): MapLibre
   `map.addControl(new maplibregl.FullscreenControl(), "bottom-right")`; Google
   `innerMap.setOptions({ fullscreenControl:true, fullscreenControlOptions:{ position: RIGHT_BOTTOM } })` (mesmo retry-por-rAF do
   fitBounds). GOTCHA: o fullscreen nativo captura só o CONTAINER do mapa — a legenda-rodapé e os rails de vidro (irmãos) NÃO
   aparecem em tela cheia; é o comportamento esperado/aceito (o overlay custom foi rejeitado).
2. **Legenda ÚNICA na base:** removido o `<footer>` redundante do GoogleMapsCanvas ("Atual"/"Localização antiga" — já subsumido
   em `MAP_LEGEND_ITEMS`); `OperationsMapLegendFooter` (M-2) é a única legenda, colada à base, nos dois canvases.
3. **Rail COLAPSADO = pílula fina top-anchored** (`width:auto; height:44px; bottom:auto`, ~44×64px) em vez da faixa 56px
   full-height que roubava área do mapa. `mapPadding` do lado colapsado 72→24 (expandido 372). RESÍDUO cosmético (BAIXA): um pin
   a 24-64px da borda colapsada pode espiar sob a pílula translúcida no enquadramento — subir o padding do lado colapsado p/ ~72
   se quiser fidelidade fina. Fallback `OperationsMapSchematicCanvas` (sem provider) mantém sua legenda mínima própria (fora do espelho).

---

## Changelog 2026-07-19 — J-MAPAS-7 SPRINT ALOCAÇÃO (popups D/E de alocação de técnico)

Feature de alocação no Mapa (rail esq.=chamado→"Alocar técnico" com lista ranqueada+filtros; rail dir.=técnico→popup com
seletor de chamado+distância/tempo+Alocar). Reusa `createDispatch` (POST /operations/dispatches) e `haversineKm`. Aprendizados
reutilizáveis (valem p/ qualquer feature de distância/ETA/ranking no mapa):

1. **ETA HONESTO sem serviço pago:** distância = `haversineKm` rotulada **"~X km (linha reta)"**; tempo = **"~Y min (estimado,
   sem trânsito)"** = distância ÷ `AVERAGE_URBAN_SPEED_KMH` (28) com **disclaimer visível**. JAMAIS "chega às"/"ETA de chegada"/
   prazo cravado. ETA por ROTA real (Google Routes/OSRM) = serviço pago/infra → **Fase 2, junta-5 + PD** (PD-006). Sem coordenada
   → "indisponível" (nunca número inventado). LGPD: distância só client-side; NUNCA lat/lng no HTML/tooltip/log.
2. **completionRate `null` → "—"** (nunca 0% fabricado; distingue "sem OS atribuída" de "0% de conclusão").
3. **technician-performance** = agregado READ-ONLY tenant-scoped (concluídas÷atribuídas por técnico), consumido SÓ por quem tem
   **`field_dispatch:create`** (quem aloca) — duplo-gate (endpoint `requirePermission` + hook `enabled`). Técnico de campo/operator/
   auditor/viewer não veem o ranking gerencial.
4. **Popup de vidro ancorado a um lado (não modal full que tapa o mapa):** `MapAllocationDialog` reusa a máquina a11y do
   KpiDetailModal (focus-trap/Esc/backdrop/retorno de foco). Clique abre o popup + mantém pan; hover na linha do técnico só
   realça o pin (onHighlight), sem abrir popup. Com o popup aberto, o painel de detalhe abaixo é SUPRIMIDO (evita superfícies concorrentes).

**FEEDBACK DO DONO SOBRE O MAPA — COMPLETO** (polish A/B/C + alocação D/E + backend do índice). Resta só a Fase 2 (M-7 SLA real
+ ETA por rota se o dono quiser, ambos com backend/PD).

---

## Changelog 2026-07-21 — M-7 SLA real (Fase 2 FECHADA): countdown honesto sobre o SLA-PROXY

**Data:** 2026-07-21 · **Decisão de junta:** J-MAPAS-8 (planejador → dev → avaliador). **Escopo:** PR-A
(backend, já mergeado) expõe `sla_due_at` no DTO de work-orders (lista+detalhe); **PR-B (este, frontend)**
troca o SLA-PROXY da fila "Chamados que chegam" por **countdown REAL** — porém **SOMENTE** quando o prazo
existe.

**M-7 SLA real (Fase 2 FECHADA): `sla_due_at` aditivo → countdown honesto ("vence em"/"vencido há") sobre o
proxy; sem API geo/SKU; junta-5 não disparou.**

Aprendizados reutilizáveis (valem p/ qualquer troca proxy→dado-real com honestidade travada, D-007):
1. **Countdown SÓ com prazo real:** `formatIncomingCallSlaProxy` só emite `due_future`/`due_past` quando
   `slaDueAt` vem preenchido E parseável (TIMESTAMPTZ completo → `Date.parse` seguro, sem `new Date` ingênuo
   de date-only). `null`/inválido → **cai no SLA-PROXY de Fase 1 INTACTO** (`scheduled`/`opened`/`unknown`).
   Guard de teste: lista com TODOS `slaDueAt: null` NUNCA renderiza "vence em"/"vencido" (o rótulo fabricado
   continua proibido — só que agora o countdown VERDADEIRO é permitido quando há dado).
2. **Escala PT-BR de duração = FONTE ÚNICA:** `formatDuration(ms)` (bare "N min"/"N h M min"/"N dia(s)")
   extraído de `formatLastSeen` e reusado pelo countdown — sem duplicar a escala. `formatLastSeen` virou
   `há ${formatDuration}` (comportamento preservado).
3. **Tom por proximidade, também honesto:** `incomingCallSlaTone` colore SÓ com prazo real — vencido=vermelho,
   vence em < `SLA_DUE_SOON_THRESHOLD_MS` (30 min, exportado/testável)=âmbar, futuro folgado=azul; proxy=neutro
   (cinza padrão). Aplicado via `data-tone` + CSS dark-safe no navy do rail (nada de hex inline no TSX).
4. **Ordenação:** `incomingCallSlaProxyTime` passou a usar o **primeiro timestamp parseável** em
   `slaDueAt → scheduledFor → createdAt` (prazo real = chave primária de urgência dentro da prioridade). Puro/
   determinístico (sem `Date.now` interno).
5. **Regra do espelho / LGPD intactas:** mudança 100% em dados/adapter/lista (provider-agnóstica) → canvas
   MapLibre/Google **não tocados** (paridade preservada); `OperationsIncomingCall` segue SEM coordenada; o
   `slaDueAt` NÃO entra nas properties do pin GeoJSON (countdown é assunto da fila, não do marcador).

**Custo:** **US$ 0** — `sla_due_at` é dado próprio do tenant derivado no backend (PR-A); zero SKU/geocoding/
Places/Routes, zero chave, zero `place_id`. **Junta-5 + PD NÃO disparam** (sem serviço externo tarifado).

**FASE 2 do redesign do Mapa FECHADA.** Resta como follow-up OPCIONAL só se o dono pedir: ETA por ROTA real
(Google Routes/OSRM) — esse sim PAGO/infra → PD-006 + junta-5 (ver §(a)/(c)/(g) e changelog J-MAPAS-7).
