# Pátio Sul — app de campo

Aplicativo móvel (Flutter) do Pátio Sul para quem trabalha em campo: ordens de serviço,
checklists, evidências, mapa operacional, estoque e prestação de contas. O app funciona
offline: o que o usuário registra fica guardado no aparelho e é enviado ao servidor quando há
conexão (tela **Sincronizar**).

Quem decide o que cada perfil pode fazer é sempre o servidor. O app só esconde ou bloqueia na
tela o que a sessão não permite.

## Como rodar

```bash
cd mobile/flutter_app
flutter pub get
flutter run --dart-define=ERP_ENV=dev --dart-define=ERP_AUTH_MODE=local
```

O modo de demonstração local exige as duas opções acima. Sem elas, a entrada é remota;
sem endereço de servidor configurado, o aplicativo mostra uma mensagem na entrada.

## Configuração de build (`--dart-define`)

| Chave | Padrão | O que faz |
|---|---|---|
| `ERP_AUTH_MODE` | `remote` | `local` só usa demonstração quando `ERP_ENV=dev`; qualquer outra combinação usa o servidor. |
| `ERP_ENV` | `production` | `dev` liga as ferramentas de desenvolvimento (tela de diagnóstico, acesso rápido no login). Build de produção nunca usa `dev`. |
| `API_BASE_URL` | desenvolvimento: `http://10.0.2.2:3000`; produção: vazio | Endereço absoluto da API, obrigatório na entrada remota. Em produção exige HTTPS e host não local. |
| `ERP_WEB_ORIGIN` | desenvolvimento: origem da API | Origem do console ERP que imprime as etiquetas, como `https://app.exemplo.com.br`. O compilador exige o valor em releases de produção. |
| `PORTAL_BASE_URL` | desenvolvimento: `http://10.0.2.2:3100`; produção: vazio | Endereço do portal público da Autoridade. Em produção exige HTTPS e host não local; sua ausência não bloqueia o técnico. |
| `AUTHORITY_PORTAL_URL` | vazio | URL da página de entrada do portal da autoridade, que apresenta o aceite pendente após o login. Alimenta “Abrir o portal” no mapa e no Perfil. Sem URL válida, mostra “Portal indisponível”, sem botão. Não usa a URL da API como página. |
| `ERP_APP_VERSION` | `1.0.0` | Versão informada na telemetria. Mantenha igual ao `version:` do `pubspec.yaml`. |

Exemplo de build ligado a um servidor:

```bash
flutter run \
  --dart-define=ERP_AUTH_MODE=remote \
  --dart-define=API_BASE_URL=https://api.exemplo.com.br \
  --dart-define=ERP_WEB_ORIGIN=https://app.exemplo.com.br \
  --dart-define=PORTAL_BASE_URL=https://portal.exemplo.com.br
```

Use os mesmos defines ao gerar um APK, AAB ou IPA de produção. Informe em `ERP_WEB_ORIGIN` a origem exibida no navegador ao imprimir a etiqueta, incluindo o esquema e a porta quando houver.

## Testes e qualidade

```bash
dart format --output=none --set-exit-if-changed lib test
flutter analyze
flutter test --concurrency=2 test/core/config \
  test/features/bmobile_gate_chave_test.dart \
  test/features/bsan319b_acesso_nao_permitido_test.dart --reporter compact
flutter test --concurrency=2 --reporter compact \
  --dart-define=ERP_ENV=dev --dart-define=ERP_AUTH_MODE=local \
  --dart-define=API_BASE_URL=http://10.0.2.2:3000
```

O CI usa a versão fixa do Flutter definida em `.github/workflows/ci.yml`. Os testes de cada
bloco ficam em `test/features/` com o nome `b<bloco>_<assunto>_test.dart`.
