// B-PADRAO-MOBILE (CA-14 e CA-15) — vazio, erro e carga saem das peças do
// padrão (`Ps*`), a tela que falhou deixa tentar de novo, e o erro técnico
// nunca aparece para quem usa.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_comparison_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: 't-1', displayName: 'Organização'),
  enabledModules: [
    EnabledModule(
      id: 'tenant_checklist',
      title: 'Checklists',
      route: '/checklists',
    ),
  ],
  permissions: PermissionSet({'checklist_runs:read'}),
);

void main() {
  for (final (nome, tema) in [
    ('claro', ErpMobileTheme.light()),
    ('escuro', ErpMobileTheme.dark()),
    ('alto contraste', ErpMobileTheme.highContrast()),
  ]) {
    testWidgets('vazio, erro e carga usam as peças do padrão no $nome', (
      tester,
    ) async {
      var tentativas = 0;
      Future<void> mostra(Widget peca) => tester.pumpWidget(
        MaterialApp(
          theme: tema,
          home: Scaffold(body: ListView(children: [peca])),
        ),
      );

      await mostra(
        const EmptyState(
          icon: Icons.inbox,
          title: 'Nada aqui',
          message: 'Ainda não há itens.',
        ),
      );
      expect(find.byType(PsEmptyState), findsOneWidget);

      await mostra(
        ErrorState(message: 'Sem resposta.', onRetry: () => tentativas++),
      );
      expect(find.byType(PsErrorState), findsOneWidget);
      await tester.tap(find.text('Tentar de novo'));
      expect(tentativas, 1);

      await mostra(const ErrorState(message: 'Não encontrada.'));
      expect(find.text('Tentar de novo'), findsNothing);
      expect(find.byType(PsEmptyState), findsOneWidget);

      await mostra(
        const MobileSkeletonList(rows: 2, semanticsLabel: 'Carregando as OS'),
      );
      expect(find.byType(PsSkeleton), findsOneWidget);
      expect(find.bySemanticsLabel('Carregando as OS'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('com letra a 200% e pouca altura o estado rola, sem estourar', (
    tester,
  ) async {
    for (final peca in <Widget>[
      const EmptyState(
        icon: Icons.inbox,
        title: 'Nenhuma ordem de serviço',
        message: 'Quando houver uma OS para você, ela aparece aqui.',
      ),
      ErrorState(message: 'Sem resposta do servidor.', onRetry: () {}),
    ]) {
      await tester.pumpWidget(
        MaterialApp(
          home: MediaQuery(
            data: const MediaQueryData(textScaler: TextScaler.linear(2)),
            child: Scaffold(body: SizedBox(height: 200, child: peca)),
          ),
        ),
      );
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('comparação que falha diz o que fazer, sem o erro técnico', (
    tester,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          bootstrapSessionProvider.overrideWith((_) async => _session),
          checklistLocalStoreProvider.overrideWithValue(
            InMemoryChecklistLocalStore(templates: const [], schemas: const []),
          ),
          syncActionStoreProvider.overrideWithValue(
            InMemorySyncActionStore([]),
          ),
        ],
        child: MaterialApp.router(
          routerConfig: GoRouter(
            routes: [
              GoRoute(
                path: '/',
                builder: (_, _) => const ChecklistComparisonScreen(
                  checklistId: 'cl-ausente',
                  workOrderId: 'wo-1',
                ),
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('Bad state'), findsNothing);
    expect(find.textContaining('Schema'), findsNothing);
    expect(find.textContaining('cl-ausente'), findsNothing);
    expect(
      find.text('Não foi possível abrir a comparação das vistorias.'),
      findsOneWidget,
    );
    await tester.tap(find.text('Tentar de novo'));
    await tester.pumpAndSettle();
    expect(find.byType(PsErrorState), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
