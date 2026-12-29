// Local só é permitido com ERP_ENV=dev e ERP_AUTH_MODE=local explícitos.
const kAuthMode = String.fromEnvironment(
  'ERP_AUTH_MODE',
  defaultValue: 'remote',
);
// Decisão isolada para testar todas as combinações de build.
bool isRemoteAuthMode(String env, String mode) =>
    !(env == 'dev' && mode == 'local');
final kIsRemoteAuth = isRemoteAuthMode(kEnvMode, kAuthMode);

// Set via --dart-define=ERP_ENV=dev to enable dev-only features.
// Production builds must NOT include dev features (diagnostics, quick-access, etc).
const kEnvMode = String.fromEnvironment('ERP_ENV', defaultValue: 'production');
const kIsDevMode = kEnvMode == 'dev';

// Origem do console que imprime as etiquetas de veículo.
const kErpWebOrigin = String.fromEnvironment('ERP_WEB_ORIGIN');

// Versão do app usada no `appVersion` da telemetria (Ω4C PR-13,
// D-Ω4C-TELE-FLUTTER-NODEPS). Zero-dep: NÃO usa `package_info_plus`; precisa ser
// mantida em sincronia MANUAL com o `version:` do pubspec (hoje 1.0.0+1).
const kAppVersion = String.fromEnvironment(
  'ERP_APP_VERSION',
  defaultValue: '1.0.0',
);
