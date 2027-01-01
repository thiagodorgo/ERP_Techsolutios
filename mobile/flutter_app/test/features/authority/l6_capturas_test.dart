import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_requests_list.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../../capturas/captura_helper.dart';
import 'b_app_autoridade_b2_telas_support.dart' show sessao;
import 'b_app_autoridade_mapa_support.dart';

void main() {
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });
  final themes = {
    'claro': ErpMobileTheme.light,
    'escuro': ErpMobileTheme.dark,
    'contraste': ErpMobileTheme.highContrast,
  };
  for (final entry in themes.entries) {
    for (final queue in [true, false]) {
      for (final scale in [1.0, 1.5]) {
        final screens = <String, Widget Function()>{
          'inicio': () => AuthorityHomeScreen(session: sessao('a')),
          'pedido': () => const AuthorityRequestRemovalScreen(),
          'lista': () => const Scaffold(
            body: SafeArea(
              child: SingleChildScrollView(child: AuthorityRequestsList()),
            ),
          ),
          'perfil': () =>
              AuthorityProfileScreen(session: sessao('a'), onLogout: () {}),
        };
        for (final screen in screens.entries) {
          testWidgets(
            '${screen.key}-${entry.key}-${queue ? 'app' : 'web'}-$scale',
            (t) async {
              fixarTela(t, const Size(390, 812));
              final world = Mundo(
                tema: entry.value(),
                fila: queue,
                canUploadPhotos: true,
              );
              await t.pumpWidget(
                world.app(
                  Builder(
                    builder: (context) => MediaQuery(
                      data: MediaQuery.of(
                        context,
                      ).copyWith(textScaler: TextScaler.linear(scale)),
                      child: screen.value(),
                    ),
                  ),
                ),
              );
              await t.pumpAndSettle();
              if (capturasDir != null) {
                await capturar(
                  t,
                  '${screen.key}-${entry.key}-${queue ? 'app' : 'web'}-$scale',
                  pixelRatio: 1,
                );
              }
              expect(t.takeException(), isNull);
            },
          );
        }
      }
    }
  }
}
