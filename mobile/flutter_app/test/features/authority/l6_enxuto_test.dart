import 'dart:ui' show SemanticsAction;

import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_position.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_requests_list.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../../capturas/captura_helper.dart' show fixarTela;
import 'b_app_autoridade_b2_telas_support.dart' show sessao;
import 'b_app_autoridade_mapa_support.dart';

void main() {
  for (final problem in AuthorityPositionProblem.values) {
    testWidgets('L6-08 mapa sem posição: $problem', (t) async {
      fixarTela(t, const Size(390, 812));
      final world = Mundo(gps: Gps(AuthorityPositionReading.no(problem)));
      await t.pumpWidget(world.app(AuthorityHomeScreen(session: sessao('a'))));
      await t.pumpAndSettle();
      expect(find.text('Ou digite o endereço.'), findsOneWidget);
      expect(find.textContaining('para ver onde você está'), findsNothing);
      expect(find.text('Pedir remoção'), findsWidgets);
    });
  }
  for (final queue in [true, false]) {
    testWidgets('L6-02/03 lista e rodapé: fila=$queue', (t) async {
      fixarTela(t, const Size(390, 812));
      await t.pumpWidget(
        Mundo(fila: queue).app(
          const Scaffold(
            body: SingleChildScrollView(child: AuthorityRequestsList()),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Nenhum pedido'), findsOneWidget);
      expect(find.textContaining('atualiza sozinho'), findsNothing);
      expect(find.textContaining('Aparecem só'), findsNothing);
      expect(
        find.text('Liberar veículo é no portal do órgão.'),
        queue ? findsNothing : findsOneWidget,
      );
      expect(find.widgetWithText(TextButton, 'Atualizar'), findsOneWidget);
    });

    testWidgets('L6-09 perfil: fila=$queue', (t) async {
      fixarTela(t, const Size(390, 812));
      await t.pumpWidget(
        Mundo(
          fila: queue,
        ).app(AuthorityProfileScreen(session: sessao('a'), onLogout: () {})),
      );
      await t.pumpAndSettle();
      expect(
        find.widgetWithText(ListTile, sessao('a').authorityName),
        findsOneWidget,
      );
      expect(find.text('Autoridade'), findsNothing);
      expect(
        find.textContaining('outras pessoas'),
        queue ? findsNothing : findsOneWidget,
      );
    });
  }

  testWidgets('L6-04/05 formulário curto e falta neutra; envio incompleto', (
    t,
  ) async {
    fixarTela(t, const Size(390, 812));
    final world = Mundo();
    await t.pumpWidget(world.app(const AuthorityRequestRemovalScreen()));
    await t.pumpAndSettle();
    expect(
      find.text('Informe os dados do veículo a ser removido.'),
      findsNothing,
    );
    expect(
      find.text('O órgão é identificado pela sua credencial.'),
      findsNothing,
    );
    final missing = find.text('Falta: placa, motivo. Pode enviar assim.');
    expect(missing, findsOneWidget);
    expect(
      find.ancestor(of: missing, matching: find.byType(AuthorityNotice)),
      findsNothing,
    );
    expect(
      t
          .widgetList<Semantics>(
            find.ancestor(of: missing, matching: find.byType(Semantics)),
          )
          .any((widget) => widget.properties.liveRegion == true),
      isTrue,
    );
    final send = find.widgetWithText(PsPrimaryButton, 'Pedir remoção');
    expect(t.getRect(send).bottom, lessThanOrEqualTo(812));
    expect(send.hitTestable(), findsOneWidget);
    await t.tap(send);
    await t.pumpAndSettle();
    expect(world.servidor.recibos.single['location'], endereco);
    expect(world.servidor.recibos.single.containsKey('plate'), isFalse);
    expect(find.text('Pedido enviado'), findsOneWidget);
    expect(find.textContaining('Quando o pátio aceitar'), findsNothing);
    expect(find.textContaining('Falta: placa, motivo'), findsOneWidget);
  });

  testWidgets('L6-01 início sem selo online nem instrução redundante', (
    t,
  ) async {
    fixarTela(t, const Size(390, 812));
    final semantics = t.ensureSemantics();
    try {
      await t.pumpWidget(
        Mundo().app(AuthorityHomeScreen(session: sessao('a'))),
      );
      await t.pumpAndSettle();
      expect(
        find.bySemanticsLabel('Centralizar na minha posição'),
        findsOneWidget,
      );
      expect(
        t
            .getSemantics(find.bySemanticsLabel('Centralizar na minha posição'))
            .getSemanticsData()
            .hasAction(SemanticsAction.tap),
        isTrue,
      );
      expect(find.byTooltip('Centralizar na minha posição'), findsNothing);
      expect(find.byTooltip('Perfil'), findsNothing);
      expect(find.text('Online'), findsNothing);
      expect(find.text('0 a enviar'), findsNothing);
      expect(find.textContaining('sincroniz'), findsNothing);
    } finally {
      semantics.dispose();
    }
  });
}
