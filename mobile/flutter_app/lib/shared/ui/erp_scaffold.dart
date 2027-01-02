import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/bootstrap/app_entry_provider.dart';
import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/bootstrap/bootstrap_session.dart';
import '../../core/permissions/permission_resolver.dart';

import '../../features/navigation/application/nav_providers.dart';
import 'mobile_kit.dart';

/// Scaffold com a barra inferior do técnico
/// (Início · OS · Mapa · Finanças · Perfil). Mapa segue o direito à navegação.
///
/// Quando [showAppBar] é `false`, a tela desenha o próprio header (ex.: header
/// navy da Home ou [MobileScreenHeader] branco das telas internas).
class ErpScaffold extends StatelessWidget {
  const ErpScaffold({
    required this.body,
    this.permissions,
    this.title,
    this.actions = const <Widget>[],
    this.floatingActionButton,
    this.showAppBar = true,
    this.onBack,
    super.key,
  });

  final Widget body;

  /// A sessão da tela tem prioridade sobre o bootstrap do escopo.
  final PermissionSet? permissions;
  final String? title;
  final List<Widget> actions;
  final Widget? floatingActionButton;
  final bool showAppBar;
  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final explicit = permissions;
    if (context.findAncestorWidgetOfExactType<UncontrolledProviderScope>() ==
        null) {
      return _buildScaffold(
        context,
        explicit,
        const MobileScreenAccess.closed(),
      );
    }
    return Consumer(
      builder: (context, ref, _) => _buildScaffold(
        context,
        explicit ??
            ref.watch(bootstrapSessionProvider).asData?.value.permissions,
        ref.watch(mobileScreenAccessProvider),
        showMap:
            ref.watch(bootstrapSessionProvider).asData?.value != null &&
            canOpenTowMap(
              ref.watch(bootstrapSessionProvider).asData!.value,
              ref.watch(mobileScreenAccessProvider),
              android: ref.watch(navAndroidProvider),
            ),
      ),
    );
  }

  Widget _buildScaffold(
    BuildContext context,
    PermissionSet? permissions,
    MobileScreenAccess access, {
    bool showMap = false,
  }) {
    // Tela aberta por cima de outra não está nas rotas do app: fica sem a barra
    // de baixo, e só se sai dela pelo voltar.
    final onRoute = ModalRoute.of(context)?.settings is Page<Object?>;
    final location = onRoute ? GoRouterState.of(context).uri.path : '';
    final showExpenses =
        permissions?.contains('expense_report:read') == true ||
        permissions?.contains('expense_report:read_own') == true;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value:
          Theme.of(context).appBarTheme.systemOverlayStyle ??
          (Theme.of(context).brightness == Brightness.light
              ? SystemUiOverlayStyle.dark
              : SystemUiOverlayStyle.light),
      child: Scaffold(
        appBar: showAppBar
            ? AppBar(
                leading: onBack == null ? null : BackButton(onPressed: onBack),
                // Título comprido encolhe em vez de ser cortado.
                title: FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Text(title ?? ''),
                ),
                actions: actions,
              )
            : null,
        floatingActionButton: floatingActionButton,
        body: onRoute ? body : SafeArea(top: false, child: body),
        bottomNavigationBar: !onRoute
            ? null
            : MobileBottomNav(
                currentIndex: _selectedIndex(location),
                showHome: access.allowedHome == MobileScreen.workOrders,
                showWorkOrders:
                    access.allows(MobileScreen.workOrders) &&
                    permissions?.contains('work_orders:read') == true,
                showExpenses: showExpenses,
                showMap: showMap,
                onTap: (index) => context.go(_pathForIndex(index)),
              ),
      ),
    );
  }

  int _selectedIndex(String location) {
    if (location == '/field-map') return 4;
    if (location.startsWith('/work-orders')) {
      return 1;
    }
    if (location.startsWith('/expenses')) {
      return 2;
    }
    if (location == '/profile') {
      return 3;
    }
    return 0;
  }

  String _pathForIndex(int index) {
    return switch (index) {
      1 => '/work-orders',
      2 => '/expenses',
      3 => '/profile',
      4 => '/field-map',
      _ => '/',
    };
  }
}
