import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/auth/auth_notifier.dart';
import '../core/auth/session_renewal.dart';
import '../core/bootstrap/app_entry_provider.dart';
import '../core/bootstrap/bootstrap_repository.dart';
import '../core/bootstrap/bootstrap_session.dart';
import '../core/config/app_config.dart';
import '../core/location/location_gate.dart';
import '../core/permissions/permission_resolver.dart';
import '../core/diagnostics/diagnostics_screen.dart';
import '../features/auth/change_password_screen.dart';
import '../features/auth/login_screen.dart';
import '../features/auth/auth_models.dart';
import '../features/auth/personal_data_screen.dart';
import '../features/auth/second_factor_screen.dart';
import '../features/auth/splash_screen.dart';
import '../features/auth/ui/web_only_screen.dart';
import '../features/authority/domain/authority_session.dart';
import '../features/authority/state/authority_auth_notifier.dart';
import '../features/authority/ui/authority_home_screen.dart';
import '../features/authority/ui/authority_my_requests_screen.dart';
import '../features/authority/ui/authority_profile_screen.dart';
import '../features/authority/ui/authority_request_removal_screen.dart';
import '../features/campo/domain/field_vehicle_qr.dart';
import '../features/campo/ui/field_vehicle_qr_camera.dart';
import '../features/expenses/ui/expense_item_receipts_screen.dart';
import '../features/expenses/ui/expense_report_detail_screen.dart';
import '../features/expenses/ui/expense_submit_screen.dart';
import '../features/expenses/ui/expense_list_screen.dart';
import '../features/expenses/ui/new_expense_item_screen.dart';
import '../features/expenses/ui/new_expense_report_screen.dart';
import '../features/checklists/domain/checklist_models.dart';
import '../features/commissions/ui/commissions_screen.dart';
import '../features/commissions/ui/finance_section_switch.dart';
import '../features/checklists/ui/checklist_acknowledgement_screen.dart';
import '../features/checklists/ui/checklist_available_screen.dart';
import '../features/checklists/ui/checklist_comparison_screen.dart';
import '../features/checklists/ui/checklist_damage_map_screen.dart';
import '../features/checklists/ui/checklist_run_screen.dart';
import '../features/location/ui/location_consent_screen.dart';
import '../features/location/ui/location_gate_screen.dart';
import '../features/yard_operation/yard_operation_access.dart';
import '../features/yard_operation/yard_operation_home_screen.dart';
import '../features/yard_operation/field_operation_choice_screen.dart';
import '../features/notifications/ui/notifications_screen.dart';
import '../features/prestador/domain/prestador_flow.dart';
import '../features/prestador/ui/estoque_tecnico_screen.dart';
import '../features/prestador/ui/materiais_usados_screen.dart';
import '../features/prestador/ui/prestador_atendimento_screen.dart';
import '../features/navigation/ui/nav_screen.dart';
import '../features/navigation/domain/nav_contract.dart';
import '../features/work_orders/data/work_order_repository.dart';
import '../features/work_orders/ui/field_dispatch_decision_screen.dart';
import '../features/work_orders/ui/new_work_order_screen.dart';
import '../features/work_orders/ui/work_order_approval_request_screen.dart';
import '../features/work_orders/ui/work_order_conclusion_screen.dart';
import '../features/work_orders/ui/work_order_detail_screen.dart';
import '../features/work_orders/ui/work_order_execute_screen.dart';
import '../features/work_orders/ui/work_order_list_screen.dart';
import '../features/work_orders/ui/work_order_operational_map_screen.dart';
import '../shared/ui/module_placeholder_screen.dart';
import '../shared/ui/profile_screen.dart';
import '../shared/ui/home_screen.dart';
import '../shared/ui/sync_screen.dart';
import '../shared/ui/pending_work.dart';
import '../shared/ui/appearance_button.dart';

const kRotasForaDoPortao = <String>{
  '/splash',
  '/login',
  '/change-password',
  '/location-gate',
};

// O "Sair" da rota de teste (sem ProviderScope) é um no-op: nada a limpar.
void _authorityNoopLogout() {}

// B-PATIO-ETIQUETA-QR F3 — ler a etiqueta. Aberta por cima do Início; pelo
// endereço direto não há tela anterior, e a volta vai para o Início.
Widget _fieldVehicleQr(BuildContext context, GoRouterState state) =>
    FieldVehicleQrFlow(
      onVoltar: () => context.canPop() ? context.pop() : context.go('/'),
    );

const _mobileScreensByRoute = {
  '/': MobileScreen.workOrders,
  '/work-orders': MobileScreen.workOrders,
  '/work-orders/new': MobileScreen.workOrders,
  '/work-orders/:workOrderId': MobileScreen.workOrders,
  '/received-work-orders/:dispatchId': MobileScreen.workOrders,
  '/work-orders/:workOrderId/technician-stock': MobileScreen.workOrders,
  '/work-orders/:workOrderId/materiais': MobileScreen.workOrders,
  '/work-orders/:workOrderId/approval-request': MobileScreen.workOrders,
  fieldVehicleQrRoutePath: MobileScreen.workOrders,
  '/field-map': MobileScreen.workOrders,
  '/work-orders/:workOrderId/navigate': MobileScreen.towExecution,
  '/work-orders/:workOrderId/execute': MobileScreen.towExecution,
  '/work-orders/:workOrderId/service': MobileScreen.towExecution,
  '/work-orders/:workOrderId/conclusion': MobileScreen.towExecution,
  '/work-orders/:workOrderId/checklists': MobileScreen.towInspection,
  '/checklists/:checklistId/run': MobileScreen.towInspection,
  '/checklists/:checklistId/comparison': MobileScreen.towInspection,
  '/checklists/:checklistId/run/damage-map': MobileScreen.towInspection,
  '/checklists/:checklistId/run/acknowledgement': MobileScreen.towInspection,
};

bool _allowsMobileScreen(GoRouterState state, MobileScreenAccess access) {
  final path = state.fullPath;
  if (path == '/') return access.allowedHome == MobileScreen.workOrders;
  // A mesma rota atende as vistorias do guincho. A fase de pátio é da web.
  if (path == '/checklists/:checklistId/run' &&
      MobileChecklistRunKind.fromApiValue(state.uri.queryParameters['kind']) ==
          MobileChecklistRunKind.yardEntry) {
    return false;
  }
  final screen = _mobileScreensByRoute[path];
  return screen != null && access.allows(screen);
}

GoRouterWidgetBuilder _mobileScreenBuilder(GoRouterWidgetBuilder builder) =>
    (_, state) => Consumer(
      builder: (context, ref, _) {
        // A página anterior continua montada durante a transição do Navigator.
        final access = ref.watch(mobileScreenAccessProvider);
        if (!_allowsMobileScreen(state, access)) return const SizedBox.shrink();
        return builder(context, state);
      },
    );

final appRouterProvider = Provider<GoRouter>((ref) {
  final notifier = ref.watch(routerNotifierProvider);
  var towSelected = false;
  ref.listen(sessionKeyProvider, (_, _) => towSelected = false);

  final accessChanged = ValueNotifier<int>(0);
  ref.onDispose(accessChanged.dispose);
  ref.listen(mobileScreenAccessProvider, (_, _) => accessChanged.value++);
  ref.listen(appWebOnlyProvider, (_, _) => accessChanged.value++);
  ref.listen(yardOperationAccessProvider, (_, _) => accessChanged.value++);

  return GoRouter(
    refreshListenable: Listenable.merge([notifier, accessChanged]),
    initialLocation: '/splash',
    redirect: (context, state) {
      final authAsync = ref.read(authStateProvider);
      final loc = state.matchedLocation;
      final isPublic = kRotasForaDoPortao.contains(loc);

      // B-APP-AUTORIDADE-a (CA-01): o principal autoridade tem casa própria.
      // Com sessão de autoridade, toda rota fora das telas dela (inclusive as
      // públicas de entrada) volta para o Início dela. Sem sessão de autoridade
      // nada muda: o fluxo do funcionário segue idêntico.
      final authority = ref.read(authorityAuthStateProvider).asData?.value;
      if (authority != null && authority.isAuthenticated) {
        if (loc == '/authority' || loc.startsWith('/authority/')) return null;
        return '/authority';
      }

      // Uma rota protegida só monta depois que a sessão é conhecida. A tela
      // neutra do portão não consulta registro, localização nem fila.
      if (authAsync.isLoading) return isPublic ? null : '/location-gate';
      if (authAsync.hasError || !authAsync.hasValue) {
        return loc == '/login' || loc == '/splash' ? null : '/login';
      }

      final authState = authAsync.requireValue;

      final isSecondFactor = loc == '/second-factor';
      if (authState.status == AuthStatus.secondFactorRequired) {
        return isSecondFactor ? null : '/second-factor';
      }
      if (isSecondFactor) return '/login';

      // B-USERS-ACESSO-SEG (T2) — regra da troca de senha, antes das outras:
      // a sessão restrita (senha provisória) só abre a troca, e toda outra rota
      // volta para ela; a troca só abre na sessão restrita (sessão inteira vai
      // para o início; sem sessão, para o login).
      final isChangePassword = loc == '/change-password';
      if (authState.isPasswordChangeRequired) {
        return isChangePassword ? null : '/change-password';
      }
      if (isChangePassword) {
        return authState.isAuthenticated ? '/' : '/login';
      }

      final isPersonalData = loc == kPersonalDataRoutePath;
      if (authState.isPersonalDataRestricted) {
        return isPersonalData ? null : kPersonalDataRoutePath;
      }
      if (isPersonalData && !authState.isAuthenticated) return '/login';

      final isSplash = loc == '/splash';
      final isLoginRoute = loc == '/login';

      // Splash controls its own navigation via timer
      if (isSplash) return null;

      if (!authState.isAuthenticated && !isLoginRoute) return '/login';

      if (!authState.isAuthenticated) return null;

      // B-APP-SO-CAMPO: quem usa o sistema pela web só tem esta tela, antes do
      // portão de localização (dele não se captura localização).
      String? withEntry() {
        final isWebOnly = loc == '/web-only';
        final access = ref.read(mobileScreenAccessProvider);
        final yard = ref.read(yardOperationAccessProvider).enabled;
        if (ref.read(appWebOnlyProvider) && !yard) {
          return isWebOnly ? null : '/web-only';
        }
        final home = fieldOperationHome(
          tow: access.allowedHome == MobileScreen.workOrders,
          yard: yard,
        );
        final yardRoute =
            loc == '/yard-operation' || loc.startsWith('/yard-operation/');
        if ((yardRoute || loc == '/field-operations') && !yard) return home;
        if (loc == '/field-operations' && !access.towAllowed) return home;
        if (loc == '/field-operations') towSelected = false;
        if (loc == '/' && yard && (!access.towAllowed || !towSelected)) {
          return home;
        }
        if (isWebOnly) return home == loc ? null : home;
        if (_mobileScreensByRoute.containsKey(state.fullPath) &&
            !_allowsMobileScreen(state, access)) {
          return home;
        }
        if ((!access.towAllowed &&
                !yardRoute &&
                loc != '/field-operations' &&
                !(yard && loc == '/sync') &&
                !isLoginRoute &&
                loc != '/location-gate') ||
            loc == '/authority' ||
            loc.startsWith('/authority/')) {
          return home;
        }

        final gate = ref.read(locationGateProvider);
        unawaited(ref.read(locationGateProvider.notifier).recheck());
        if (!gate.isOpen) {
          return loc == '/location-gate' ? null : '/location-gate';
        }

        // B-APP-ORG (69): a organização já foi escolhida no login (a senha decidiu,
        // ou a pessoa escolheu no 409). Trocar é um ato voluntário: B-APP-ORG-2
        // (A2) tirou a rota da Seleção; troca-se tocando num chamado ou num bloco
        // de "Outros pátios", na lista de chamados.
        if (isLoginRoute || loc == '/location-gate') return home;

        return null;
      }

      if (ref.read(appEntryKnownProvider)) return withEntry();
      return ref.read(appEntryProvider.future).then((entry) {
        if (!ref.mounted) return '/location-gate';
        if (entry == null || entry.key != ref.read(sessionKeyProvider)) {
          return loc == '/location-gate' ? null : '/location-gate';
        }
        return withEntry();
      });
    },
    routes: [
      GoRoute(
        path: '/field-operations',
        builder: (context, state) => Consumer(
          builder: (context, ref, _) => FieldOperationChoiceScreen(
            tow: ref.watch(mobileScreenAccessProvider).towAllowed,
            yard: ref.watch(yardOperationAccessProvider).enabled,
            onTow: () {
              towSelected = true;
              context.push('/');
            },
            onYard: () => context.go('/yard-operation'),
          ),
        ),
      ),
      GoRoute(
        path: '/yard-operation',
        builder: (context, state) => Consumer(
          builder: (context, ref, _) => OperationAppearance(
            child: YardOperationHomeScreen(
              onChooseOperation:
                  ref.watch(mobileScreenAccessProvider).towAllowed
                  ? () => context.go('/field-operations')
                  : null,
              onLogout: () => ref.read(authStateProvider.notifier).logout(),
              onOpenSync: () => context.push('/sync'),
            ),
          ),
        ),
      ),
      GoRoute(
        path: '/yard-operation/checklists/:checklistId/run/damage-map',
        builder: (context, state) => Consumer(
          builder: (context, ref, _) =>
              ref.watch(yardOperationAccessProvider).enabled
              ? ChecklistDamageMapScreen(
                  checklistId: state.pathParameters['checklistId']!,
                  runId: state.uri.queryParameters['runId'] ?? '',
                  vehicleType:
                      state.uri.queryParameters['vehicleType'] ?? 'sedan',
                  componentId: state.uri.queryParameters['componentId'],
                )
              : const SizedBox.shrink(),
        ),
      ),
      GoRoute(
        path: '/yard-operation/checklists/:checklistId/run/acknowledgement',
        builder: (context, state) => Consumer(
          builder: (context, ref, _) =>
              ref.watch(yardOperationAccessProvider).enabled
              ? ChecklistAcknowledgementScreen(
                  checklistId: state.pathParameters['checklistId']!,
                  runId: state.uri.queryParameters['runId'] ?? '',
                )
              : const SizedBox.shrink(),
        ),
      ),
      GoRoute(
        path: '/splash',
        builder: (context, state) => const SplashScreen(),
      ),
      GoRoute(path: '/login', builder: (context, state) => const LoginScreen()),
      GoRoute(
        path: '/second-factor',
        builder: (context, state) {
          final challenge = ref
              .read(authStateProvider)
              .asData
              ?.value
              .secondFactorChallenge;
          if (challenge == null) return const LoginScreen();
          return SecondFactorScreen(
            challenge: challenge,
            onSubmit: (code) =>
                ref.read(authStateProvider.notifier).verifySecondFactor(code),
            onBack: () =>
                ref.read(authStateProvider.notifier).dismissSecondFactor(),
          );
        },
      ),
      GoRoute(
        path: '/change-password',
        builder: (context, state) => const ChangePasswordScreen(),
      ),
      GoRoute(
        path: kPersonalDataRoutePath,
        builder: (context, state) {
          final session = ref.read(authStateProvider).asData?.value.session;
          return PersonalDataScreen(
            key: ValueKey(session == null ? null : sessionKeyOf(session)),
          );
        },
      ),
      GoRoute(
        path: '/location-gate',
        builder: (context, state) => const LocationGateScreen(),
      ),
      // B-CADASTROS-COMPLETOS (F11): o Início hospeda o lembrete pós-login dos
      // dados pessoais pendentes (abre uma vez por login, até completar).
      GoRoute(
        path: '/',
        builder: _mobileScreenBuilder(
          (context, state) =>
              const PersonalDataReminderHost(child: HomeScreen()),
        ),
      ),
      GoRoute(
        path: '/web-only',
        builder: (context, state) => const WebOnlyScreen(),
      ),
      GoRoute(
        path: '/profile',
        builder: (context, state) => const ProfileScreen(),
      ),
      GoRoute(
        path: '/authority',
        builder: (context, state) => AuthorityHomeScreen(
          session:
              ref.read(authorityAuthStateProvider).asData?.value.session ??
              AuthoritySession.empty,
        ),
      ),
      GoRoute(
        path: '/authority/request-removal',
        builder: (context, state) => const AuthorityRequestRemovalScreen(),
        onExit: (context, _) => ref.read(pendingWorkProvider).confirm(context),
      ),
      GoRoute(
        path: '/authority/my-requests',
        builder: (context, state) => const AuthorityMyRequestsScreen(),
      ),
      GoRoute(
        path: '/authority/profile',
        builder: (context, state) => AuthorityProfileScreen(
          session:
              ref.read(authorityAuthStateProvider).asData?.value.session ??
              AuthoritySession.empty,
          onLogout: () =>
              unawaited(ref.read(authorityAuthStateProvider.notifier).logout()),
        ),
      ),
      GoRoute(
        path: '/expenses',
        builder: (context, state) => const ExpenseListScreen(),
      ),
      GoRoute(
        path: '/expenses/new',
        builder: (context, state) => const NewExpenseReportScreen(),
      ),
      GoRoute(
        path: commissionsRoutePath,
        builder: (context, state) => const CommissionsScreen(),
      ),
      GoRoute(
        path: '/expenses/:reportId',
        builder: (context, state) => ExpenseReportDetailScreen(
          reportId: state.pathParameters['reportId']!,
        ),
      ),
      GoRoute(
        path: '/expenses/:reportId/items/new',
        builder: (context, state) =>
            NewExpenseItemScreen(reportId: state.pathParameters['reportId']!),
      ),
      GoRoute(
        path: '/expenses/:reportId/items/:itemId/receipts',
        builder: (context, state) => ExpenseItemReceiptsScreen(
          reportId: state.pathParameters['reportId']!,
          itemId: state.pathParameters['itemId']!,
        ),
      ),
      GoRoute(
        path: '/expenses/:reportId/submit',
        builder: (context, state) =>
            ExpenseSubmitScreen(reportId: state.pathParameters['reportId']!),
      ),
      GoRoute(
        path: '/diagnostics',
        builder: (context, state) => kIsDevMode
            ? const DiagnosticsScreen()
            : const ModulePlaceholderScreen(
                title: 'Diagnóstico',
                gate: null,
                message:
                    'Esta área não está disponível nesta versão do aplicativo.',
              ),
      ),
      GoRoute(path: '/sync', builder: (context, state) => const SyncScreen()),
      GoRoute(
        path: '/notifications',
        builder: (context, state) => const NotificationsScreen(),
      ),
      GoRoute(
        path: '/work-orders',
        builder: _mobileScreenBuilder(
          (context, state) => WorkOrderListScreen(
            grupoInicial: state.uri.queryParameters['grupo'],
          ),
        ),
      ),
      // B-APP-ACEITE-DESPACHO — a OS que a central mandou: aceitar ou recusar com motivo.
      GoRoute(
        path: '/received-work-orders/:dispatchId',
        builder: _mobileScreenBuilder(
          (context, state) => FieldDispatchDecisionScreen(
            dispatchId: state.pathParameters['dispatchId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/new',
        builder: _mobileScreenBuilder(
          (context, state) => const NewWorkOrderScreen(),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId',
        builder: _mobileScreenBuilder(
          (context, state) => WorkOrderDetailScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/navigate',
        builder: _mobileScreenBuilder(
          (context, state) => NavScreen(
            workOrderId: state.pathParameters['workOrderId']!,
            leg: state.uri.queryParameters['leg'] == 'dropoff'
                ? NavLeg.dropoff
                : NavLeg.pickup,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/execute',
        builder: _mobileScreenBuilder(
          (context, state) => WorkOrderExecuteScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/service',
        builder: _mobileScreenBuilder(
          (context, state) => PrestadorAtendimentoScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/conclusion',
        builder: _mobileScreenBuilder(
          (context, state) => WorkOrderConclusionScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/technician-stock',
        builder: _mobileScreenBuilder(
          (context, state) => EstoqueTecnicoScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/materiais',
        redirect: (context, state) async {
          final id = state.pathParameters['workOrderId']!;
          final detail = '/work-orders/$id';
          final result = await AsyncValue.guard(
            () => ref.read(bootstrapSessionProvider.future),
          );
          final permissions = result.value?.permissions;
          const resolver = PermissionResolver();
          // Mesmas chaves usadas no detalhe e na ação Diagnóstico e peças.
          if (permissions == null ||
              !resolver.has(permissions, 'work_orders:read') ||
              !resolver.has(permissions, 'work_orders:status')) {
            return detail;
          }
          final orders = ref.read(workOrderRepositoryProvider);
          await orders.load();
          final order = orders.findById(id);
          return order != null && showsProviderServiceDoor(order)
              ? null
              : detail;
        },
        builder: _mobileScreenBuilder(
          (context, state) => MateriaisUsadosScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/approval-request',
        builder: _mobileScreenBuilder(
          (context, state) => WorkOrderApprovalRequestScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/work-orders/:workOrderId/checklists',
        builder: _mobileScreenBuilder(
          (context, state) => ChecklistAvailableScreen(
            workOrderId: state.pathParameters['workOrderId']!,
          ),
        ),
      ),
      GoRoute(
        path: '/checklists/:checklistId/run',
        builder: _mobileScreenBuilder(
          (context, state) => ChecklistRunScreen(
            checklistId: state.pathParameters['checklistId']!,
            workOrderId: state.uri.queryParameters['workOrderId'] ?? '',
            // As navegações do guincheiro (OS/execução/checklists disponíveis)
            // nunca passam `?kind=` — ausência é legado legítimo e significa
            // coleta. Valor PRESENTE mas não reconhecido vira `unknown`, nunca
            // um palpite de coleta (P-CHK-FLUTTER-KIND-COLAPSA).
            kind: MobileChecklistRunKind.fromLegacyApiValue(
              state.uri.queryParameters['kind'],
            ),
          ),
        ),
      ),
      GoRoute(
        path: '/checklists/:checklistId/comparison',
        builder: _mobileScreenBuilder(
          (context, state) => ChecklistComparisonScreen(
            checklistId: state.pathParameters['checklistId']!,
            workOrderId: state.uri.queryParameters['workOrderId'] ?? '',
          ),
        ),
      ),
      GoRoute(
        path: '/checklists/:checklistId/run/damage-map',
        builder: _mobileScreenBuilder(
          (context, state) => ChecklistDamageMapScreen(
            checklistId: state.pathParameters['checklistId']!,
            runId: state.uri.queryParameters['runId'] ?? '',
            vehicleType: state.uri.queryParameters['vehicleType'] ?? 'sedan',
            componentId: state.uri.queryParameters['componentId'],
          ),
        ),
      ),
      GoRoute(
        path: '/checklists/:checklistId/run/acknowledgement',
        builder: _mobileScreenBuilder(
          (context, state) => ChecklistAcknowledgementScreen(
            checklistId: state.pathParameters['checklistId']!,
            runId: state.uri.queryParameters['runId'] ?? '',
          ),
        ),
      ),
      GoRoute(
        path: fieldVehicleQrRoutePath,
        builder: _mobileScreenBuilder(_fieldVehicleQr),
      ),
      GoRoute(
        path: '/field-map',
        builder: _mobileScreenBuilder(
          (context, state) => WorkOrderOperationalMapScreen(
            workOrderId: state.uri.queryParameters['workOrderId'],
          ),
        ),
      ),
      GoRoute(
        path: '/location',
        builder: (context, state) => const LocationConsentScreen(),
      ),
    ],
  );
});

// Used by tests that navigate directly without a ProviderScope/auth guard.
// Contains all routes but no redirect — mirrors appRouterProvider's routes.
final appRouter = GoRouter(
  initialLocation: '/splash',
  routes: [
    GoRoute(path: '/splash', builder: (context, state) => const SplashScreen()),
    GoRoute(path: '/login', builder: (context, state) => const LoginScreen()),
    GoRoute(
      path: '/change-password',
      builder: (context, state) => const ChangePasswordScreen(),
    ),
    GoRoute(
      path: kPersonalDataRoutePath,
      builder: (context, state) => const PersonalDataScreen(),
    ),
    GoRoute(path: '/', builder: (context, state) => const HomeScreen()),
    GoRoute(
      path: '/profile',
      builder: (context, state) => const ProfileScreen(),
    ),
    GoRoute(
      path: '/authority',
      builder: (context, state) => const AuthorityHomeScreen(),
    ),
    GoRoute(
      path: '/authority/request-removal',
      builder: (context, state) => const AuthorityRequestRemovalScreen(),
    ),
    GoRoute(
      path: '/authority/my-requests',
      builder: (context, state) => const AuthorityMyRequestsScreen(),
    ),
    GoRoute(
      path: '/authority/profile',
      builder: (context, state) => AuthorityProfileScreen(
        session: AuthoritySession.empty,
        onLogout: _authorityNoopLogout,
      ),
    ),
    GoRoute(
      path: '/expenses',
      builder: (context, state) => const ExpenseListScreen(),
    ),
    GoRoute(
      path: '/expenses/new',
      builder: (context, state) => const NewExpenseReportScreen(),
    ),
    GoRoute(
      path: commissionsRoutePath,
      builder: (context, state) => const CommissionsScreen(),
    ),
    GoRoute(
      path: '/expenses/:reportId',
      builder: (context, state) => ExpenseReportDetailScreen(
        reportId: state.pathParameters['reportId']!,
      ),
    ),
    GoRoute(
      path: '/expenses/:reportId/items/new',
      builder: (context, state) =>
          NewExpenseItemScreen(reportId: state.pathParameters['reportId']!),
    ),
    GoRoute(
      path: '/expenses/:reportId/items/:itemId/receipts',
      builder: (context, state) => ExpenseItemReceiptsScreen(
        reportId: state.pathParameters['reportId']!,
        itemId: state.pathParameters['itemId']!,
      ),
    ),
    GoRoute(
      path: '/expenses/:reportId/submit',
      builder: (context, state) =>
          ExpenseSubmitScreen(reportId: state.pathParameters['reportId']!),
    ),
    GoRoute(
      path: '/diagnostics',
      builder: (context, state) => kIsDevMode
          ? const DiagnosticsScreen()
          : const ModulePlaceholderScreen(
              title: 'Diagnóstico',
              gate: null,
              message:
                  'Esta área não está disponível nesta versão do aplicativo.',
            ),
    ),
    GoRoute(path: '/sync', builder: (context, state) => const SyncScreen()),
    GoRoute(
      path: '/notifications',
      builder: (context, state) => const NotificationsScreen(),
    ),
    GoRoute(
      path: '/work-orders',
      builder: (context, state) =>
          WorkOrderListScreen(grupoInicial: state.uri.queryParameters['grupo']),
    ),
    // B-APP-ACEITE-DESPACHO — a OS que a central mandou: aceitar ou recusar com motivo.
    GoRoute(
      path: '/received-work-orders/:dispatchId',
      builder: (context, state) => FieldDispatchDecisionScreen(
        dispatchId: state.pathParameters['dispatchId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/new',
      builder: (context, state) => const NewWorkOrderScreen(),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId',
      builder: (context, state) => WorkOrderDetailScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId/execute',
      builder: (context, state) => WorkOrderExecuteScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId/service',
      builder: (context, state) => PrestadorAtendimentoScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId/conclusion',
      builder: (context, state) => WorkOrderConclusionScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId/technician-stock',
      builder: (context, state) => EstoqueTecnicoScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId/materiais',
      builder: (context, state) => MateriaisUsadosScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId/approval-request',
      builder: (context, state) => WorkOrderApprovalRequestScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/work-orders/:workOrderId/checklists',
      builder: (context, state) => ChecklistAvailableScreen(
        workOrderId: state.pathParameters['workOrderId']!,
      ),
    ),
    GoRoute(
      path: '/checklists/:checklistId/run',
      builder: (context, state) => ChecklistRunScreen(
        checklistId: state.pathParameters['checklistId']!,
        workOrderId: state.uri.queryParameters['workOrderId'] ?? '',
        // Ausência de `?kind=` é legado legítimo (= coleta); valor presente
        // e não reconhecido vira `unknown` (P-CHK-FLUTTER-KIND-COLAPSA).
        kind: MobileChecklistRunKind.fromLegacyApiValue(
          state.uri.queryParameters['kind'],
        ),
      ),
    ),
    GoRoute(
      path: '/checklists/:checklistId/comparison',
      builder: (context, state) => ChecklistComparisonScreen(
        checklistId: state.pathParameters['checklistId']!,
        workOrderId: state.uri.queryParameters['workOrderId'] ?? '',
      ),
    ),
    GoRoute(
      path: '/checklists/:checklistId/run/damage-map',
      builder: (context, state) => ChecklistDamageMapScreen(
        checklistId: state.pathParameters['checklistId']!,
        runId: state.uri.queryParameters['runId'] ?? '',
        vehicleType: state.uri.queryParameters['vehicleType'] ?? 'sedan',
        componentId: state.uri.queryParameters['componentId'],
      ),
    ),
    GoRoute(
      path: '/checklists/:checklistId/run/acknowledgement',
      builder: (context, state) => ChecklistAcknowledgementScreen(
        checklistId: state.pathParameters['checklistId']!,
        runId: state.uri.queryParameters['runId'] ?? '',
      ),
    ),
    GoRoute(path: fieldVehicleQrRoutePath, builder: _fieldVehicleQr),
    GoRoute(
      path: '/field-map',
      builder: (context, state) => WorkOrderOperationalMapScreen(
        workOrderId: state.uri.queryParameters['workOrderId'],
      ),
    ),
    GoRoute(
      path: '/location',
      builder: (context, state) => const LocationConsentScreen(),
    ),
  ],
);
