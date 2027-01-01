import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_available_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

// Decisão do dono (30/12): "Checklist de Instalação" não é do guincho, e o app
// ligado ao servidor nunca mostra checklist de exemplo.

MobileChecklistTemplate _modelo(String id, String titulo) =>
    MobileChecklistTemplate(
      id: id,
      tenantId: devBootstrapSession.activeTenant.tenantId,
      title: titulo,
      isRequired: true,
      schemaVersion: 'v1',
      status: 'active',
    );

void main() {
  Future<InMemoryChecklistLocalStore> abrir(
    WidgetTester t, {
    required bool remoto,
    List<MobileChecklistTemplate> guardados = const [],
  }) async {
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    final store = InMemoryChecklistLocalStore(templates: [...guardados]);
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          appDatabaseProvider.overrideWithValue(db),
          bootstrapSessionProvider.overrideWith(
            (_) async => devBootstrapSession,
          ),
          remoteAuthModeProvider.overrideWithValue(remoto),
          checklistLocalStoreProvider.overrideWithValue(store),
          // O servidor não responde.
          checklistRemoteApiProvider.overrideWithValue(
            const PendingBackendChecklistRemoteApi(),
          ),
        ],
        child: MaterialApp.router(
          routerConfig: GoRouter(
            routes: [
              GoRoute(
                path: '/',
                builder: (_, _) =>
                    const ChecklistAvailableScreen(workOrderId: 'os-1'),
              ),
            ],
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    return store;
  }

  final antigos = [
    _modelo('cl-seed-1', 'Checklist de Instalação'),
    _modelo('cl-seed-2', 'Vistoria de Veículo'),
  ];

  testWidgets('servidor sem resposta e nada guardado: erro, nunca exemplo', (
    t,
  ) async {
    final store = await abrir(t, remoto: true);
    expect(find.text('Iniciar'), findsNothing);
    expect(
      find.text('Não foi possível atualizar. Tente de novo.'),
      findsOneWidget,
    );
    expect(
      await store.loadTemplates(devBootstrapSession.activeTenant.tenantId),
      isEmpty,
    );
  });

  testWidgets('exemplo que o aparelho já guardou não é listado nem apagado', (
    t,
  ) async {
    final store = await abrir(
      t,
      remoto: true,
      guardados: [...antigos, _modelo('modelo-real', 'Vistoria do pátio')],
    );
    expect(find.text('Vistoria do pátio'), findsOneWidget);
    expect(find.text('Iniciar'), findsOneWidget);
    expect(
      await store.loadTemplates(devBootstrapSession.activeTenant.tenantId),
      hasLength(3),
    );
  });

  testWidgets('demonstração: só a vistoria de veículo, mesmo com o antigo', (
    t,
  ) async {
    await abrir(t, remoto: false, guardados: antigos);
    expect(find.text('Vistoria de Veículo'), findsOneWidget);
    expect(find.text('Checklist de Instalação'), findsNothing);
    expect(find.text('Iniciar'), findsOneWidget);
  });

  test('demonstração: o técnico pode iniciar o atendimento', () async {
    final storage = InMemoryAuthTokenStorage();
    final auth = LocalDevAuthRepository(storage: storage);
    await auth.login(
      email: 'tecnico@tenant.demo',
      password: 'demo',
      tenantId: devBootstrapSession.activeTenant.tenantId,
    );
    final container = ProviderContainer(
      overrides: [
        authTokenStorageProvider.overrideWithValue(storage),
        authRepositoryProvider.overrideWithValue(auth),
        mobileBootstrapRepositoryProvider.overrideWithValue(
          LocalDevBootstrapRepository(storage),
        ),
      ],
    );
    addTearDown(container.dispose);
    container.listen(appEntryProvider, (_, _) {});
    await container.read(authStateProvider.future);
    await container.read(appEntryProvider.future);
    final sessao = await container.read(bootstrapSessionProvider.future);
    for (final p in [sessao.permissions, devBootstrapSession.permissions]) {
      expect(const PermissionResolver().has(p, 'work_orders:status'), isTrue);
    }
    expect(container.read(appWebOnlyProvider), isFalse);
    expect(
      container
          .read(mobileScreenAccessProvider)
          .allows(MobileScreen.towExecution),
      isTrue,
    );
  });
}
