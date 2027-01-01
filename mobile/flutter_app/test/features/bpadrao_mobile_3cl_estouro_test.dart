// MB-3 (CA-07/T-06): as telas e peças convertidas para PsLetra não transbordam
// em 360x640 e 390x812, nas escalas 1,0 / 1,3 / 2,0 e nos três temas.

import 'package:erp_techsolutions_mobile/authority_web/authority_web_login_screen.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/auth/personal_data_screen.dart';
import 'package:erp_techsolutions_mobile/features/auth/ui/web_only_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_partes.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/entrega_diferencas_card.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/notifications/data/notices_repository.dart';
import 'package:erp_techsolutions_mobile/features/notifications/domain/app_notice.dart';
import 'package:erp_techsolutions_mobile/features/notifications/state/notices_controller.dart';
import 'package:erp_techsolutions_mobile/features/notifications/ui/notifications_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/organization_avatar.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:erp_techsolutions_mobile/shared/ui/theme_selector.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart';
import 'authority/b_app_autoridade_b2_telas_support.dart' show sessao;
import 'authority/b_app_autoridade_mapa_support.dart';

const _longa =
    'Texto longo de teste para verificar a quebra de linha quando a letra do aparelho está grande';

final _quando = DateTime(2026, 12, 28, 14, 12);

class _Dados extends AuthNotifier {
  @override
  Future<AuthState> build() async => AuthState(
    status: AuthStatus.authenticated,
    session: AuthSession(
      tokens: AuthTokens(accessToken: 'x', expiresAt: DateTime.utc(2099)),
      user: const AuthUser(
        sub: 'u',
        email: 'u@example.test',
        tenantId: 't',
        tenantRole: 'field_technician',
        tenantRoles: ['field_technician'],
        permissions: [],
        scope: 'tenant',
      ),
      personalData: PersonalDataStatus(
        missingFields: const ['cpf', 'phone', 'name', 'email'],
        deadline: DateTime.utc(2027, 1, 5),
        blocked: false,
      ),
    ),
  );
}

class _Rede extends NetworkStatusNotifier {
  _Rede(this.status);
  final NetworkStatus status;

  @override
  NetworkStatus build() => status;
}

class _Api implements NoticesApi {
  @override
  Future<List<AppNotice>> fetch() async => [
    AppNotice(
      id: '1',
      type: 'inventory.low_stock',
      title: 'Estoque baixo — Cinta de reboque do guincho',
      message: _longa,
      severity: NoticeSeverity.critical,
      isRead: false,
      createdAt: _quando.subtract(const Duration(minutes: 18)),
    ),
  ];
  @override
  Future<void> markRead(String noticeId) async {}
  @override
  Future<void> markAllRead() async {}
}

class _Cache implements NoticesCache {
  @override
  Future<SavedNotices?> load(NoticesScope scope) async => null;
  @override
  Future<void> save(NoticesScope scope, SavedNotices value) async {}
  @override
  Future<void> clear(NoticesScope scope) async {}
}

const _sessaoCampo = BootstrapSession(
  activeTenant: TenantContext(tenantId: 't', displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({'notifications:read'}),
  user: AuthenticatedUser(
    userId: 'u',
    email: 'u@example.test',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

Widget _simples(
  ThemeData tema,
  Widget home, {
  NetworkStatus rede = NetworkStatus.offline,
}) => ProviderScope(
  overrides: [
    // A tela "só pela web" mostra o texto do perfil que usa o sistema pela
    // web; a montagem direta não tem a decisão de entrada do servidor, então
    // fixa o perfil web aqui.
    appWebOnlyProvider.overrideWithValue(true),
    authStateProvider.overrideWith(_Dados.new),
    networkStatusProvider.overrideWith(() => _Rede(rede)),
    themeModeStoreProvider.overrideWithValue(InMemoryThemeModeStore()),
    bootstrapSessionProvider.overrideWith((_) async => _sessaoCampo),
    webOnlyPendingProvider.overrideWith(
      (_) async => (actions: <SyncAction>[], photos: 3),
    ),
    workOrderLocalStoreProvider.overrideWithValue(
      InMemoryWorkOrderLocalStore(),
    ),
    expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
    syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
    noticesClockProvider.overrideWithValue(() => _quando),
    noticesRepositoryProvider.overrideWithValue(
      NoticesRepository(
        scope: const NoticesScope(tenantId: 't', userId: 'u'),
        cache: _Cache(),
        api: _Api(),
        canRead: true,
        canUpdate: true,
      ),
    ),
  ],
  child: MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: tema,
    themeAnimationDuration: Duration.zero,
    home: home,
  ),
);

Widget _pecas() => Scaffold(
  body: ListView(
    padding: const EdgeInsets.all(16),
    children: [
      const PsSectionTitle(_longa),
      const PsPrimaryButton(label: 'Enviar pedido de remoção', onPressed: null),
      PsPrimaryButton(label: 'Salvar', onPressed: () {}, disabledHint: _longa),
      const PsSecondaryButton(label: 'Ver fila de envio'),
      const PsSituationLabel('Aguardando envio'),
      PsEmptyState(
        icon: Icons.inbox_outlined,
        title: 'Nada por aqui',
        message: _longa,
      ),
      PsErrorState(message: _longa, onRetry: () {}),
      const PsOfflineBanner(),
      const Row(
        children: [
          OrganizationAvatar(name: 'Pátio Sul', index: 0),
          OrganizationAvatar(name: 'Pátio Sul', index: 1, size: 48),
        ],
      ),
      const VistoriaParteIndicador(atual: 1, total: 4, rotulo: _longa),
      const VistoriaVeiculoCard(placa: 'ABC1D23', modelo: _longa, cor: 'Prata'),
      const VistoriaRodape(
        falta: _longa,
        botao: PsPrimaryButton(label: 'Continuar', onPressed: null),
      ),
      const ListaAvarias(
        novas: true,
        marcadores: [
          MobileChecklistMarker(
            localId: 'm1',
            runId: 'r',
            type: 'damage',
            syncStatus: SyncStatus.pending,
            label: 'Amassado no para-choque dianteiro',
            description: _longa,
          ),
        ],
      ),
      const ThemeSelector(),
      const ThemeSelector(keptOnDevice: false),
    ],
  ),
);

void main() {
  setUpAll(loadRoboto);
  testWidgets('L5 cadastro mantém o prazo visível', (t) async {
    await t.pumpWidget(
      _simples(temaDe(AppThemeMode.light), const PersonalDataScreen()),
    );
    await t.pumpAndSettle();
    expect(find.text('Faltam dados do seu cadastro'), findsOneWidget);
    final prazo = find.byKey(PersonalDataScreen.deadlineKey);
    expect(prazo, findsOneWidget);
    expect(t.widget<Text>(prazo).data, contains('completar seus dados'));
    expect(find.widgetWithText(TextFormField, 'CPF'), findsOneWidget);
  });

  final telas = <String, Future<void> Function(WidgetTester, ThemeData)>{
    'entrar da autoridade (web)': (t, tema) =>
        t.pumpWidget(_simples(tema, const AuthorityWebLoginScreen())),
    'dados pessoais': (t, tema) =>
        t.pumpWidget(_simples(tema, const PersonalDataScreen())),
    'só pela web': (t, tema) =>
        t.pumpWidget(_simples(tema, const WebOnlyScreen())),
    'avisos': (t, tema) => t.pumpWidget(
      _simples(tema, const NotificationsScreen(), rede: NetworkStatus.online),
    ),
    'peças compartilhadas e vistoria': (t, tema) =>
        t.pumpWidget(_simples(tema, _pecas())),
    'início da autoridade': (t, tema) {
      final m = Mundo(tema: tema);
      m.servidor.itens = [
        AuthorityRequestItem(
          situation: AuthorityRequestSituation.values.first,
          requestedAt: _quando,
          plate: 'ABC1D23',
          location: _longa,
          reason: _longa,
          missingFields: const ['plate'],
        ),
      ];
      return t.pumpWidget(m.app(AuthorityHomeScreen(session: sessao('a'))));
    },
    'pedir remoção': (t, tema) => t.pumpWidget(
      Mundo(tema: tema).app(const AuthorityRequestRemovalScreen()),
    ),
    'perfil da autoridade (sem fila)': (t, tema) => t.pumpWidget(
      Mundo(
        tema: tema,
        fila: false,
      ).app(AuthorityProfileScreen(session: sessao('a'), onLogout: () {})),
    ),
  };

  // Cada caso precisa ter desenhado o seu conteúdo (teste não vazio).
  final marcas = <String, String>{
    'entrar da autoridade (web)': 'Pedido de remoção para autoridades',
    'dados pessoais': 'Complete seus dados',
    'só pela web': 'Seu perfil usa o sistema pela web',
    'avisos': 'Marcar todas lidas',
    'peças compartilhadas e vistoria': 'Aguardando envio',
    'início da autoridade': 'ABC1D23',
    'pedir remoção': 'Informe os dados do veículo a ser removido.',
    'perfil da autoridade (sem fila)': 'Sair',
  };

  for (final tema in AppThemeMode.values) {
    for (final size in const [Size(360, 640), Size(390, 812)]) {
      for (final escala in const [1.0, 1.3, 2.0]) {
        for (final MapEntry(key: nome, value: montar) in telas.entries) {
          testWidgets('$nome: ${tema.name} $size x$escala sem transbordo', (
            t,
          ) async {
            fixarTela(t, size);
            t.platformDispatcher.textScaleFactorTestValue = escala;
            addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
            await montar(t, temaDe(tema));
            for (var i = 0; i < 8; i++) {
              await t.pump(const Duration(milliseconds: 50));
            }
            expect(t.takeException(), isNull);
            var achou = find
                .textContaining(marcas[nome]!)
                .evaluate()
                .isNotEmpty;
            final rolagem = find.byWidgetPredicate(
              (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
            );
            if (rolagem.evaluate().isNotEmpty) {
              for (var i = 0; i < 8; i++) {
                await t.drag(
                  rolagem.first,
                  const Offset(0, -350),
                  warnIfMissed: false,
                );
                await t.pump(const Duration(milliseconds: 50));
                expect(t.takeException(), isNull);
                achou =
                    achou ||
                    find.textContaining(marcas[nome]!).evaluate().isNotEmpty;
              }
            }
            expect(achou, isTrue, reason: 'a tela "$nome" não desenhou');
            await t.pumpWidget(const SizedBox());
            await t.pump(const Duration(seconds: 1));
          });
        }
      }
    }
  }
}
