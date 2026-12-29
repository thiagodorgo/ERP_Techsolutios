import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/checkin_chegada_tela.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

// A chegada não pode transbordar com letra grande em tela pequena.
void main() {
  setUpAll(loadRoboto);

  for (final theme in AppThemeMode.values) {
    for (final size in const [Size(360, 640), Size(390, 812), Size(390, 844)]) {
      for (final scale in const [1.0, 1.3, 2.0]) {
        for (final status in const [
          WorkOrderStatus.enRoute,
          WorkOrderStatus.arrived,
        ]) {
          testWidgets('chegada ${status.name} ${theme.name} $size $scale', (
            t,
          ) async {
            fixarTela(t, size);
            t.platformDispatcher.textScaleFactorTestValue = scale;
            addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
            await t.pumpWidget(
              await guinchoApp(
                GuinchoCenario(
                  order: guinchoOrder(status: status),
                  offline: true,
                  remote: GuinchoRemote.offline,
                ),
                theme: temaDe(theme),
              ),
            );
            await t.pumpAndSettle();
            expect(find.byType(CheckinChegadaTela), findsOneWidget);
            expect(t.takeException(), isNull);
            // O que está abaixo da dobra só é montado ao rolar.
            for (var i = 0; i < 8; i++) {
              await t.drag(find.byType(ListView).first, const Offset(0, -400));
              await t.pumpAndSettle();
              expect(t.takeException(), isNull);
            }
          });
        }
      }
    }
  }
}
