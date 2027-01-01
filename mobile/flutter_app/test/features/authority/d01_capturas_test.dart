import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/appearance_button.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_location_notice.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../../capturas/captura_helper.dart';
import 'b_app_autoridade_mapa_support.dart';
import 'd01_portal_test.dart' show pendingNoticeSession;
import '../d01_yard_appearance_test.dart' show EmptyYard;

class CaptureTheme extends ThemeModeNotifier {
  CaptureTheme(this.mode);
  final AppThemeMode mode;
  @override
  ThemePreferenceState build() =>
      ThemePreferenceState(mode, ThemePersistenceStatus.idle);
}

void main() {
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });
  for (final theme in {
    'claro': ErpMobileTheme.light,
    'escuro': ErpMobileTheme.dark,
    'contraste': ErpMobileTheme.highContrast,
  }.entries) {
    for (final scale in [1.0, 1.3]) {
      for (final screen in <String, Widget Function()>{
        'mapa': () => const AuthorityHomeScreen(session: pendingNoticeSession),
        'perfil': () => AuthorityProfileScreen(
          session: pendingNoticeSession,
          onLogout: () {},
        ),
        'pedido': () => const AuthorityRequestRemovalScreen(),
        'aparencia': () => ProviderScope(
          overrides: [
            yardOperationAccessProvider.overrideWithValue(
              const YardOperationAccess(enabled: true),
            ),
            yardOperationBackendProvider.overrideWithValue(EmptyYard()),
          ],
          child: OperationAppearance(
            child: YardOperationHomeScreen(onLogout: () {}),
          ),
        ),
      }.entries) {
        testWidgets('D01 captura ${screen.key}-${theme.key}-$scale', (t) async {
          fixarTela(t, const Size(390, 812));
          t.platformDispatcher.textScaleFactorTestValue = scale;
          addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
          final source =
              Mundo(
                    aviso: true,
                    tema: theme.value(),
                    canUploadPhotos: true,
                  ).app(screen.value())
                  as ProviderScope;
          await t.pumpWidget(
            ProviderScope(
              overrides: [
                ...source.overrides,
                themeModeProvider.overrideWith(
                  () => CaptureTheme(switch (theme.key) {
                    'escuro' => AppThemeMode.dark,
                    'contraste' => AppThemeMode.highContrast,
                    _ => AppThemeMode.light,
                  }),
                ),
                authorityPortalPageProvider.overrideWithValue(
                  Uri.parse('https://portal.example.invalid/autoridade'),
                ),
              ],
              child: source.child,
            ),
          );
          await t.pumpAndSettle();
          if (screen.key == 'aparencia') {
            await t.tap(find.text('Aparência'));
            await t.pumpAndSettle();
          }
          if (screen.key == 'mapa' || screen.key == 'perfil') {
            expect(find.text('Abrir o portal'), findsOneWidget);
          }
          if (capturasDir != null) {
            await capturar(
              t,
              'd01-${screen.key}-${theme.key}-$scale',
              pixelRatio: 1,
            );
          }
          expect(t.takeException(), isNull);
          await t.pumpWidget(const SizedBox.shrink());
        });
      }
    }
  }
}
