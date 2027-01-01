import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_location_notice.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'b_app_autoridade_mapa_support.dart';

const pendingNoticeSession = AuthoritySession(
  token: 'test',
  authorityName: 'Órgão exemplo',
  locationNoticeRequired: true,
  capabilities: {'profile', 'request_removal'},
);

void main() {
  for (final profile in [false, true]) {
    testWidgets(
      'D01-T4 abre endereço do aceite ${profile ? 'perfil' : 'mapa'}',
      (t) async {
        final target = Uri.parse('https://portal.example.invalid/autoridade');
        final opened = <Uri>[];
        await t.pumpWidget(
          Mundo(aviso: true).app(
            ProviderScope(
              overrides: [
                authorityPortalPageProvider.overrideWithValue(target),
                authorityPortalLauncherProvider.overrideWithValue((uri) async {
                  opened.add(uri);
                  return false;
                }),
              ],
              child: profile
                  ? AuthorityProfileScreen(
                      session: pendingNoticeSession,
                      onLogout: () {},
                    )
                  : const AuthorityHomeScreen(session: pendingNoticeSession),
            ),
          ),
        );
        await t.pumpAndSettle();
        await t.ensureVisible(find.text('Abrir o portal'));
        await t.tap(find.text('Abrir o portal'));
        await t.pumpAndSettle();
        expect(opened, [target]);
        expect(find.text('Não foi possível abrir o portal'), findsOneWidget);
        expect(
          find.text('Leia o aviso antes de pedir a remoção.'),
          findsNothing,
        );
        await t.pumpWidget(const SizedBox.shrink());
      },
    );
  }
  for (final profile in [false, true]) {
    testWidgets('D01-T4 sem link ${profile ? 'perfil' : 'mapa'}', (t) async {
      await t.pumpWidget(
        Mundo(aviso: true).app(
          profile
              ? AuthorityProfileScreen(
                  session: pendingNoticeSession,
                  onLogout: () {},
                )
              : const AuthorityHomeScreen(session: pendingNoticeSession),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Portal indisponível'), findsOneWidget);
      expect(find.text('Abrir o portal'), findsNothing);
      expect(find.text('Leia o aviso antes de pedir a remoção.'), findsNothing);
      await t.pumpWidget(const SizedBox.shrink());
    });
  }
}
