import 'package:erp_techsolutions_mobile/core/config/app_config.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('somente dev e local juntos ativam a entrada local', () {
    const environments = ['', 'dev', 'production', 'unknown', 'DEV'];
    const modes = ['', 'local', 'remote', 'unknown', 'LOCAL'];
    for (final env in environments) {
      for (final mode in modes) {
        expect(
          isRemoteAuthMode(env, mode),
          !(env == 'dev' && mode == 'local'),
          reason: 'ERP_ENV=$env ERP_AUTH_MODE=$mode',
        );
      }
    }
  });

  test('sem opções, os padrões abrem em modo remoto', () {
    if (!const bool.hasEnvironment('ERP_ENV')) {
      expect(kEnvMode, 'production');
    }
    if (!const bool.hasEnvironment('ERP_AUTH_MODE')) {
      expect(kAuthMode, 'remote');
    }
    expect(kIsRemoteAuth, !(kEnvMode == 'dev' && kAuthMode == 'local'));
  });
}
