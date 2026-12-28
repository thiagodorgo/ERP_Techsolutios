import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/permissions/permission_resolver.dart';

import 'mobile_kit.dart';

/// Scaffold com a barra inferior do técnico
/// (Início · OS · Finanças · Perfil) — a aba "Mapa" saiu com a emenda
/// B-APP-ABRIR-GPS/EM-SEM-MAPA (a v1 não tem mapa para o técnico; a rota
/// `/field-map` e seu código continuam no repositório, nada foi apagado).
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
    super.key,
  });

  final Widget body;

  /// A sessão da tela tem prioridade sobre o bootstrap do escopo.
  final PermissionSet? permissions;
  final String? title;
  final List<Widget> actions;
  final Widget? floatingActionButton;
  final bool showAppBar;

  @override
  Widget build(BuildContext context) {
    final explicit = permissions;
    if (explicit != null ||
        context.findAncestorWidgetOfExactType<UncontrolledProviderScope>() ==
            null) {
      return _buildScaffold(context, explicit);
    }
    return Consumer(
      builder: (context, ref, _) => _buildScaffold(
        context,
        ref.watch(bootstrapSessionProvider).asData?.value.permissions,
      ),
    );
  }

  Widget _buildScaffold(BuildContext context, PermissionSet? permissions) {
    final location = GoRouterState.of(context).uri.path;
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
            ? AppBar(title: Text(title ?? ''), actions: actions)
            : null,
        floatingActionButton: floatingActionButton,
        body: body,
        bottomNavigationBar: MobileBottomNav(
          currentIndex: _selectedIndex(location),
          showWorkOrders: permissions?.contains('work_orders:read') == true,
          showExpenses: showExpenses,
          onTap: (index) => context.go(_pathForIndex(index)),
        ),
      ),
    );
  }

  int _selectedIndex(String location) {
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
      _ => '/',
    };
  }
}
