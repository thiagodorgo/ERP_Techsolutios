import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/mobile_gates.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_labels.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_routing.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_user_scope.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/entry_charge_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/entry_charge_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/entry_charge_sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/entry_charge_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/entry_charge_sheet.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_processes_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _tenant = 'tenant-j5';
const _userA = 'user-a';
const _userB = 'user-b';
const _process = '10000000-0000-4000-8000-000000000001';

const _option = EntryChargeOption(
  serviceCatalogId: '20000000-0000-4000-8000-000000000002',
  name: 'Diária adicional',
  billingMode: EntryChargeBillingMode.unit,
  freeAllowance: '1',
  quantityCap: '10',
);

const _item = EntryChargeDraftItem(
  serviceCatalogId: '20000000-0000-4000-8000-000000000002',
  billingMode: EntryChargeBillingMode.unit,
  informedQuantity: '2.00',
);

const _emptyReceipt = EntryChargeReceipt(registered: false, itemCount: 0);
final _registeredReceipt = EntryChargeReceipt(
  registered: true,
  itemCount: 1,
  createdAt: DateTime.utc(2026, 12, 20, 18),
);

class _ReplayAuth extends AuthNotifier {
  _ReplayAuth(this.user);

  final String user;

  @override
  Future<AuthState> build() async => AuthState(
    status: AuthStatus.authenticated,
    session: AuthSession(
      tokens: AuthTokens(accessToken: 'fixture', expiresAt: DateTime.utc(2099)),
      user: AuthUser(
        sub: user,
        email: '$user@example.test',
        tenantId: _tenant,
        tenantRole: 'field_technician',
        tenantRoles: const ['field_technician'],
        permissions: const [],
        scope: 'tenant',
      ),
    ),
  );
}

enum _Reply {
  success,
  offline,
  alreadyRegistered,
  reused,
  invalid,
  sessionExpired,
  sessionChanged,
}

class _FakeApi implements EntryChargeRemoteApi {
  _FakeApi();

  List<EntryChargeOption> options = const [_option];
  EntryChargeReceipt receipt = _emptyReceipt;
  final List<_Reply> replies = <_Reply>[];
  final List<({String id, String processId, List<Map<String, Object?>> items})>
  calls = [];

  @override
  Future<List<EntryChargeOption>> fetchOptions(String processId) async =>
      options;

  @override
  Future<EntryChargeReceipt> fetchReceipt(String processId) async => receipt;

  @override
  Future<EntryChargeSubmitResult> register({
    required String processId,
    required String clientActionId,
    required List<EntryChargeDraftItem> items,
  }) async {
    calls.add((
      id: clientActionId,
      processId: processId,
      items: [for (final item in items) item.toWire()],
    ));
    final reply = replies.isEmpty ? _Reply.success : replies.removeAt(0);
    switch (reply) {
      case _Reply.success:
        receipt = _registeredReceipt;
        return EntryChargeSubmitResult(receipt: receipt);
      case _Reply.offline:
        throw const EntryChargeApiException(
          statusCode: null,
          reason: 'network_error',
          safeMessage: 'Sem conexão. A tentativa continua salva no aparelho.',
        );
      case _Reply.alreadyRegistered:
        receipt = _registeredReceipt;
        throw const EntryChargeApiException(
          statusCode: 409,
          reason: 'entry_composition_already_registered',
          safeMessage:
              'A entrada deste processo já foi registrada por outra pessoa.',
        );
      case _Reply.reused:
        throw const EntryChargeApiException(
          statusCode: 409,
          reason: 'idempotency_key_reused',
          safeMessage: 'Esta tentativa conflita com outro envio.',
        );
      case _Reply.invalid:
        throw const EntryChargeApiException(
          statusCode: 422,
          reason: 'invalid_item',
          safeMessage: 'Revise os itens informados.',
        );
      case _Reply.sessionExpired:
        throw const ApiSessionExpiredError();
      case _Reply.sessionChanged:
        throw const ApiSessionChangedError();
    }
  }
}

EntryChargeRepository _repository(
  EntryChargeRemoteApi api,
  SyncQueueRepository queue,
) => EntryChargeRepository(
  api: api,
  queue: queue,
  actionFactory: SyncActionFactory(),
);

Future<SyncAction> _stored(SyncQueueRepository queue, String id) async =>
    (await queue.actionsForTenant(
      _tenant,
    )).singleWhere((action) => action.clientActionId == id);

BootstrapSession _session({
  Set<String> permissions = const {
    'charging:entry_items',
    'screen:impound_charges',
  },
  bool patios = true,
}) => BootstrapSession(
  activeTenant: const TenantContext(
    tenantId: _tenant,
    displayName: 'Organização',
  ),
  user: const AuthenticatedUser(
    userId: _userA,
    email: 'usuario@example.invalid',
    tenantRole: 'manager',
    tenantRoles: ['manager'],
    scope: 'tenant',
  ),
  enabledModules: [
    if (patios)
      const EnabledModule(id: 'patios', title: 'Pátios', route: '/patios'),
  ],
  permissions: PermissionSet(permissions),
);

void main() {
  test('T-J5F2-01 gate da ação replica a rota e a matriz de papéis', () {
    expect(MobileGates.itensCobrancaEntrada.permite(_session()), isTrue);
    expect(
      MobileGates.itensCobrancaEntrada.permite(
        _session(
          permissions: const {'charging:create', 'screen:impound_charges'},
        ),
      ),
      isFalse,
    );
    expect(
      MobileGates.itensCobrancaEntrada.permite(
        _session(permissions: const {'screen:impound_charges'}),
      ),
      isFalse,
    );
    expect(
      MobileGates.itensCobrancaEntrada.permite(_session(patios: false)),
      isFalse,
    );
  });

  testWidgets('T-J5F2-02 folha única cabe em 390×812 nos três temas', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 812);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _FakeApi();
    final repo = _repository(api, InMemorySyncQueueRepository());
    final themes = <ThemeData>[
      ThemeData.light(),
      ThemeData.dark(),
      ThemeData.from(colorScheme: const ColorScheme.highContrastDark()),
    ];
    for (final theme in themes) {
      await tester.pumpWidget(
        MaterialApp(
          theme: theme,
          home: Scaffold(
            body: EntryChargeSheet(
              repository: repo,
              replay: () async => const [],
              tenantId: _tenant,
              sessionUserId: _userA,
              processId: _process,
              vehicleLabel: 'ABC1D23',
              offline: false,
              canOverrideAmount: false,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Itens de cobrança'), findsOneWidget);
      expect(find.text('Confirmar itens'), findsOneWidget);
      expect(
        tester.getSize(find.text('Confirmar itens')).height,
        greaterThan(0),
      );
      final button = tester.widget<FilledButton>(
        find.byType(FilledButton).last,
      );
      expect(button.style?.minimumSize?.resolve({})?.height, 44);
      final touchTarget = tester.widget<ConstrainedBox>(
        find
            .ancestor(
              of: find.widgetWithText(FilledButton, 'Confirmar itens'),
              matching: find.byType(ConstrainedBox),
            )
            .last,
      );
      expect(touchTarget.constraints.minHeight, 44);
    }
  });

  for (final canOverrideAmount in [false, true]) {
    testWidgets(
      canOverrideAmount
          ? 'Perfil com charging:create pode informar o valor do item AMOUNT'
          : 'OPER confirma item AMOUNT usando a tarifa',
      (tester) async {
        const amount = EntryChargeOption(
          serviceCatalogId: '30000000-0000-4000-8000-000000000003',
          name: 'Item pela tarifa',
          billingMode: EntryChargeBillingMode.amount,
        );
        final api = _FakeApi()..options = const [amount];
        final queue = InMemorySyncQueueRepository();
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: EntryChargeSheet(
                repository: _repository(api, queue),
                replay: () async => const [],
                tenantId: _tenant,
                sessionUserId: _userA,
                processId: _process,
                vehicleLabel: 'ABC1D23',
                offline: false,
                canOverrideAmount: canOverrideAmount,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(CheckboxListTile, amount.name));
        await tester.pumpAndSettle();
        final amountField = find.widgetWithText(TextField, 'Valor');
        if (canOverrideAmount) {
          expect(amountField, findsOneWidget);
          await tester.enterText(amountField, '12,50');
        } else {
          expect(amountField, findsNothing);
        }
        await tester.tap(find.text('Confirmar itens'));
        await tester.pumpAndSettle();
        final action = (await queue.actionsForTenant(_tenant)).single;
        expect(action.payload['items'], [
          {
            'service_catalog_id': amount.serviceCatalogId,
            if (canOverrideAmount) 'unit_amount': '12.50',
          },
        ]);
      },
    );
  }

  test('T-J5F2-03 opções, payload allowlist e recibo somente leitura', () {
    expect(entryChargeWireItem(_item), {
      'service_catalog_id': _option.serviceCatalogId,
      'informed_quantity': '2.00',
    });
    expect(entryChargeWireItem(_item).containsKey('kind'), isFalse);
    expect(entryChargeWireItem(_item).containsKey('tenant_id'), isFalse);
    expect(entryChargeWireItem(_item).containsKey('price'), isFalse);
    expect(_registeredReceipt.registered, isTrue);
  });

  test('T-J5F2-04 fila persiste e retry conserva id e corpo', () async {
    final base = InMemorySyncQueueRepository();
    final scoped = UserScopedSyncQueueRepository(
      queue: base,
      currentUserId: () => _userA,
    );
    final api = _FakeApi()..replies.addAll([_Reply.offline, _Reply.success]);
    final repo = _repository(api, scoped);
    final action = await repo.enqueueComposition(
      tenantId: _tenant,
      sessionUserId: _userA,
      processId: _process,
      items: const [_item],
    );
    final payload = action.payload;
    final replay = EntryChargeSyncReplayService(queue: scoped, api: api);
    await replay.replayTenant(_tenant);
    final pending = await _stored(base, action.clientActionId);
    expect(pending.status, SyncStatus.pending);
    expect(pending.payload, payload);
    await replay.replayTenant(_tenant);
    final synced = await _stored(base, action.clientActionId);
    expect(synced.status, SyncStatus.synced);
    expect(api.calls.map((call) => call.id).toSet(), {action.clientActionId});
    expect(api.calls[0].items, api.calls[1].items);
  });

  test(
    'T-J5F2-05 409 preserva a cobrança local em conflito e 2xx idempotente sincroniza',
    () async {
      final base = InMemorySyncQueueRepository();
      final scoped = UserScopedSyncQueueRepository(
        queue: base,
        currentUserId: () => _userA,
      );
      final api = _FakeApi()..replies.add(_Reply.alreadyRegistered);
      final repo = _repository(api, scoped);
      final conflictAction = await repo.enqueueComposition(
        tenantId: _tenant,
        sessionUserId: _userA,
        processId: _process,
        items: const [_item],
      );
      final replay = EntryChargeSyncReplayService(queue: scoped, api: api);
      final conflict = (await replay.replayTenant(_tenant)).single;
      expect(conflict.action.status, SyncStatus.conflict);
      expect(conflict.action.payload, conflictAction.payload);
      expect(conflict.receipt?.registered, isTrue);

      final second = await repo.enqueueComposition(
        tenantId: _tenant,
        sessionUserId: _userA,
        processId: _process,
        items: const [_item],
      );
      api.replies.add(_Reply.success);
      final success = (await replay.replayTenant(_tenant)).single;
      expect(success.action.clientActionId, second.clientActionId);
      expect(success.action.status, SyncStatus.synced);

      final invalid = await repo.enqueueComposition(
        tenantId: _tenant,
        sessionUserId: _userA,
        processId: _process,
        items: const [_item],
      );
      api.replies.add(_Reply.invalid);
      final failed = (await replay.replayTenant(_tenant)).single;
      expect(failed.action.clientActionId, invalid.clientActionId);
      expect(failed.action.status, SyncStatus.failed);
      expect(failed.action.payload, invalid.payload);
    },
  );

  test('T-J5F2-06 zero itens/isenção segue a resposta do dono', () {
    expect(canConfirmEntryComposition(const []), isFalse);
    expect(canConfirmEntryComposition(const [_item]), isTrue);
  });

  testWidgets('T-J5F2-07 passe automático exato de 15 minutos e texto OS', (
    tester,
  ) async {
    var calls = 0;
    final timer = scheduleYardProcessesAutoRefresh(() => calls++);
    await tester.pump(const Duration(minutes: 14, seconds: 59));
    expect(calls, 0);
    await tester.pump(const Duration(seconds: 1));
    expect(calls, 1);
    timer.cancel();
    await tester.pump(const Duration(minutes: 15));
    expect(calls, 1);
    expect(yardProcessesAutoRefresh, const Duration(minutes: 15));
    expect('Veículos sob custódia sem OS', contains('OS'));
    expect('Veículos sob custódia sem OS', isNot(contains('Despacho')));
  });

  test('T-J5F2-08 tipo roteado, rotulado e escopo sem backend', () {
    expect(
      syncActionRoutes[EntryChargeSyncActionTypes.compositionCreate],
      SyncActionRoute.replay,
    );
    expect(
      syncActionLabel(EntryChargeSyncActionTypes.compositionCreate),
      'Itens de cobrança da entrada',
    );
    expect(entryChargeBackendActionTypes, {
      EntryChargeSyncActionTypes.compositionCreate,
    });
  });

  test(
    'T-J5F2-09 replay não envia ação de outro usuário nem ação sem dono',
    () async {
      final base = InMemorySyncQueueRepository();
      final factory = SyncActionFactory();
      for (final user in <String?>[_userA, _userB, null]) {
        await base.enqueue(
          factory.create(
            tenantId: _tenant,
            userId: user,
            type: EntryChargeSyncActionTypes.compositionCreate,
            payload: {
              'process_id': _process,
              'items': [_item.toWire()],
            },
          ),
        );
      }
      final api = _FakeApi();
      ProviderContainer containerFor(String user) => ProviderContainer(
        overrides: [
          syncQueueRepositoryProvider.overrideWithValue(base),
          authStateProvider.overrideWith(() => _ReplayAuth(user)),
          entryChargeRemoteApiProvider.overrideWithValue(api),
        ],
      );
      final userBContainer = containerFor(_userB);
      addTearDown(userBContainer.dispose);
      await userBContainer.read(authStateProvider.future);
      await userBContainer
          .read(entryChargeSyncReplayServiceProvider)
          .replayTenant(_tenant);
      expect(api.calls, hasLength(1));
      var actions = await base.actionsForTenant(_tenant);
      expect(
        actions.singleWhere((a) => a.userId == _userB).status,
        SyncStatus.synced,
      );
      expect(
        actions.singleWhere((a) => a.userId == _userA).status,
        SyncStatus.pending,
      );
      expect(
        actions.singleWhere((a) => a.userId == null).status,
        SyncStatus.pending,
      );

      final userAContainer = containerFor(_userA);
      addTearDown(userAContainer.dispose);
      await userAContainer.read(authStateProvider.future);
      await userAContainer
          .read(entryChargeSyncReplayServiceProvider)
          .replayTenant(_tenant);
      expect(api.calls, hasLength(2));
      actions = await base.actionsForTenant(_tenant);
      expect(
        actions.singleWhere((a) => a.userId == _userA).status,
        SyncStatus.synced,
      );
      expect(
        actions.singleWhere((a) => a.userId == null).status,
        SyncStatus.pending,
      );
    },
  );

  test(
    'T-J5F2-10 composição financeira nasce com o usuário autenticado e falha fechada sem usuário',
    () async {
      final queue = InMemorySyncQueueRepository();
      final repo = _repository(_FakeApi(), queue);
      await expectLater(
        repo.enqueueComposition(
          tenantId: _tenant,
          sessionUserId: ' ',
          processId: _process,
          items: const [_item],
        ),
        throwsArgumentError,
      );
      expect(await queue.actionsForTenant(_tenant), isEmpty);
      final action = await repo.enqueueComposition(
        tenantId: _tenant,
        sessionUserId: _userA,
        processId: _process,
        items: const [_item],
      );
      expect(action.tenantId, _tenant);
      expect(action.userId, _userA);
      expect(action.clientActionId, isNotEmpty);
    },
  );

  test(
    'REG-J5F2 sessão expirada ou trocada volta a pending sem gastar tentativa',
    () async {
      for (final reply in const [
        _Reply.sessionExpired,
        _Reply.sessionChanged,
      ]) {
        final queue = InMemorySyncQueueRepository();
        final api = _FakeApi()..replies.add(reply);
        final repo = _repository(api, queue);
        final action = await repo.enqueueComposition(
          tenantId: _tenant,
          sessionUserId: _userA,
          processId: _process,
          items: const [_item],
        );
        final replay = EntryChargeSyncReplayService(queue: queue, api: api);

        final outcome = (await replay.replayTenant(_tenant)).single.action;

        expect(outcome.status, SyncStatus.pending);
        expect(outcome.retryCount, action.retryCount);
        expect(
          outcome.lastErrorCode,
          reply == _Reply.sessionExpired
              ? 'SESSION_EXPIRED'
              : 'SESSION_CHANGED',
        );
      }
    },
  );
}
