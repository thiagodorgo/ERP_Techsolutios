import 'dart:io';

import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/features/auth/change_password_screen.dart';
import 'package:erp_techsolutions_mobile/features/auth/splash_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_repository.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart';
import '../capturas/telaavisos_capturas_test.dart' as avisos;

void main() {
  avisos.main();
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });
  for (final tema in AppThemeMode.values) {
    for (final escala in [1.0, 1.5]) {
      for (final tela in [
        'perfil',
        'localizacao',
        'entrada',
        'senha',
        'abertura',
        'envios',
      ]) {
        testWidgets('$tela ${tema.name} $escala', (t) async {
          fixarTela(t, const Size(390, 812));
          t.platformDispatcher.textScaleFactorTestValue = escala;
          addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
          final world = AparWorld(
            themeStore: InMemoryThemeModeStore({
              themeStorageKey(aparUser): tema.storageKey,
            }),
          );
          if (tela == 'perfil' || tela == 'localizacao') {
            await t.pumpWidget(
              ProviderScope(
                overrides: [
                  repairPhotoStoreProvider.overrideWithValue(
                    InMemoryRepairPhotoStore(),
                  ),
                ],
                child: aparApp(
                  world,
                  initial: tela == 'perfil' ? '/profile' : '/location',
                  theme: temaDe(tema),
                ),
              ),
            );
            await t.pumpAndSettle();
          } else if (tela == 'envios') {
            final router = GoRouter(
              routes: [
                GoRoute(path: '/', builder: (_, _) => const SyncScreen()),
              ],
            );
            addTearDown(router.dispose);
            await t.pumpWidget(
              ProviderScope(
                overrides: [
                  ...world.overrides(),
                  currentSyncUserIdProvider.overrideWithValue(aparUser),
                ],
                child: RepaintBoundary(
                  key: capturaKey,
                  child: MaterialApp.router(
                    debugShowCheckedModeBanner: false,
                    theme: temaDe(tema),
                    routerConfig: router,
                  ),
                ),
              ),
            );
            await t.pumpAndSettle();
          } else {
            await t.pumpWidget(
              ProviderScope(
                overrides: world.overrides(),
                child: RepaintBoundary(
                  key: capturaKey,
                  child: MaterialApp(
                    debugShowCheckedModeBanner: false,
                    theme: temaDe(tema),
                    home: switch (tela) {
                      'entrada' => const LoginScreen(),
                      'senha' => const ChangePasswordScreen(),
                      _ => const SplashScreen(),
                    },
                  ),
                ),
              ),
            );
            await t.pump();
            await t.pump(const Duration(milliseconds: 200));
          }
          final fase = Platform.environment['L5_FASE'] ?? 'depois';
          final erro = t.takeException();
          await capturar(
            t,
            '$fase-$tela-${tema.name}-$escala-390x812',
            pixelRatio: 1,
          );
          if (fase == 'antes' && erro != null) {
            debugPrint('BASE $tela ${tema.name} $escala: $erro');
          } else {
            expect(erro, isNull);
          }
          await t.pumpWidget(const SizedBox.shrink());
          await t.pump(const Duration(seconds: 3));
        });
      }
    }
  }
}
