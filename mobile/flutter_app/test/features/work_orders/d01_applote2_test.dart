import 'dart:io';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_conclusion.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/atendimento_concluido_tela.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/tow_intake_form.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/tow_intake_draft.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

void main() {
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });
  test('L2-27 resumo usa placa, nunca código da OS', () {
    final wo = guinchoOrder().copyWith(
      attendedVehiclePlateMasked: 'ABC1D**',
      checkinPlateTail: '23',
    );
    final summary = WorkOrderConclusionSummary.fromWorkOrder(wo);
    expect(summary.assetValue, 'ABC1D23');
    expect(summary.assetValue, isNot(wo.code));
    final withoutPlate = WorkOrderConclusionSummary.fromWorkOrder(
      WorkOrder(
        localId: 'sem-placa',
        tenantId: 'org-test',
        code: 'OS-SEM',
        title: 'Coleta',
        customerName: 'Cliente',
        serviceAddress: 'Rua Exemplo',
        status: WorkOrderStatus.inService,
        priority: WorkOrderPriority.normal,
        syncStatus: wo.syncStatus,
        createdAt: DateTime.utc(2027),
        serviceType: WorkOrderServiceType.tow,
      ),
    );
    expect(withoutPlate.assetLabel, isNull);
    expect(withoutPlate.assetValue, isNull);
  });

  for (final theme in AppThemeMode.values) {
    for (final scale in [1.0, 1.5]) {
      for (final scene in [
        'chegada',
        'coleta',
        'rota',
        'pronta',
        'concluida',
        'preentrada',
      ]) {
        testWidgets('captura L2 $scene ${theme.name} $scale', (t) async {
          fixarTela(t, const Size(390, 812));
          t.platformDispatcher.textScaleFactorTestValue = scale;
          addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
          if (scene == 'concluida' || scene == 'preentrada') {
            await t.pumpWidget(
              RepaintBoundary(
                key: capturaKey,
                child: MaterialApp(
                  theme: temaDe(theme),
                  home: scene == 'concluida'
                      ? const AtendimentoConcluidoTela(
                          tipo: TipoAtendimento.guincho,
                          codigoOs: 'OS-2891',
                          servico: 'Reboque',
                          cliente: 'Cliente de exemplo',
                          comissao: ComissaoSituacao.estimada,
                        )
                      : Scaffold(
                          body: TowIntakeForm(
                            workOrderCode: 'OS-2891',
                            draft: const TowIntakeDraft.empty(),
                            onChanged: (_) {},
                            onSubmit: () {},
                            offline: false,
                            pendingSync: false,
                            busy: false,
                          ),
                        ),
                ),
              ),
            );
          } else {
            final scenario = scene == 'chegada'
                ? GuinchoCenario(
                    order: guinchoOrder(status: WorkOrderStatus.enRoute),
                  )
                : GuinchoCenario.of(scene);
            await t.pumpWidget(
              await guinchoApp(scenario, theme: temaDe(theme)),
            );
          }
          await t.pumpAndSettle();
          expect(t.takeException(), isNull);
          await capturar(
            t,
            '${Platform.environment['L2_CAPTURE_PHASE'] ?? 'depois'}-$scene-${theme.name}-$scale',
            pixelRatio: 1,
          );
        });
      }
    }
  }
}
