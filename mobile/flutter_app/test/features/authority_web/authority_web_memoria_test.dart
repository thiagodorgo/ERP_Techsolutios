import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'authority_web_envio_test.dart' show AuthorityWebTestTab, draft;

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'entrar, pedir e trocar o tema não tocam a guarda do aparelho',
    () async {
      final attempted = <String>[];
      const channels = [
        MethodChannel('plugins.it_nomads.com/flutter_secure_storage'),
        MethodChannel('plugins.flutter.io/path_provider'),
      ];
      for (final channel in channels) {
        binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
          call,
        ) async {
          attempted.add('${channel.name}:${call.method}');
          throw PlatformException(code: 'acesso-ao-aparelho');
        });
        addTearDown(
          () => binding.defaultBinaryMessenger.setMockMethodCallHandler(
            channel,
            null,
          ),
        );
      }

      final tab = AuthorityWebTestTab();
      final auth = tab.container.read(authorityAuthStateProvider.notifier);
      await tab.container.read(authorityAuthStateProvider.future);
      await auth.login(username: 'autoridade', password: 'senha-de-teste');
      expect(await tab.controller.submit(draft), isNotNull);
      final theme = tab.container.read(themeModeProvider.notifier);
      await tab.container.read(themeModeProvider.future);
      await theme.setMode(AppThemeMode.dark);
      expect(
        tab.container.read(themeModeProvider).requireValue.mode,
        AppThemeMode.dark,
      );
      expect(
        tab.container.read(themeModeProvider).requireValue.persistenceStatus,
        ThemePersistenceStatus.saved,
      );
      final store = tab.container.read(authorityRemovalStoreProvider);
      expect(store, isA<InMemoryAuthorityRemovalStore>());
      expect(await store.loadQueue(), isEmpty);
      expect(tab.container.read(authorityOfflineQueueProvider), isFalse);

      final fresh = AuthorityWebTestTab();
      final freshAuth = await fresh.container.read(
        authorityAuthStateProvider.future,
      );
      expect(freshAuth.session, isNull);
      expect(fresh.state.items, isEmpty);
      expect(
        (await fresh.container.read(themeModeProvider.future)).mode,
        AppThemeMode.light,
      );

      await auth.logout();
      expect(tab.state.items, isEmpty);
      await auth.login(username: 'autoridade', password: 'senha-de-teste');
      expect(
        (await tab.container.read(themeModeProvider.future)).mode,
        AppThemeMode.light,
      );
      expect(attempted, isEmpty);
    },
  );
}
