import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/permissions/mobile_gates.dart';
import '../state/authority_auth_notifier.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/erp_components.dart';

import '../../../shared/theme/erp_mobile_theme.dart';

// M-08 (`kAuthorityMinTouchTarget`): todo alvo de toque da superfície da
// autoridade respeita no mínimo 48 dp — a âncora da fatia a no Flutter.
const double kAuthorityMinTouchTarget = 48.0;

/// Tema PESSOAL da autoridade (CA-08): UMA aparência, reusando os tokens do
/// app. Nunca três aparências.
abstract final class AuthorityTheme {
  static ThemeData pessoal() {
    final base = ErpMobileTheme.light();
    return base.copyWith(
      appBarTheme: AppBarTheme(
        centerTitle: false,
        backgroundColor: PsCores.claro.cabecalho,
        foregroundColor: PsCores.claro.sobreCabecalho,
        elevation: 0,
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          minimumSize: const Size.fromHeight(kAuthorityMinTouchTarget),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          minimumSize: const Size.fromHeight(kAuthorityMinTouchTarget),
        ),
      ),
    );
  }
}

/// Casca das telas da autoridade: SafeArea + AppBar pessoal.
class AuthorityScaffold extends ConsumerWidget {
  const AuthorityScaffold({
    super.key,
    required this.title,
    required this.child,
    this.destination,
    this.capabilities,
    this.actions,
  });

  final String title;
  final Widget child;
  final List<Widget>? actions;

  /// Com valor, a tela mostra a barra de baixo com esta entrada marcada.
  final AuthorityDestination? destination;
  final Set<String>? capabilities;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final caps =
        capabilities ??
        ref.watch(
          authorityAuthStateProvider.select(
            (v) => v.asData?.value.session?.capabilities,
          ),
        ) ??
        const <String>{};
    final entries = [
      AuthorityDestination.home,
      if (AuthorityMobileGates.pedirRemocao.permite(caps))
        AuthorityDestination.request,
      if (AuthorityMobileGates.perfil.permite(caps))
        AuthorityDestination.profile,
    ];
    final current = destination;
    final navigates = entries.length >= 2 && current != null;
    final scaffold = Scaffold(
      appBar: AppBar(title: Text(title), actions: actions),
      body: SafeArea(child: child),
      bottomNavigationBar: !navigates || !entries.contains(current)
          ? null
          : NavigationBar(
              selectedIndex: entries.indexOf(current),
              onDestinationSelected: (index) =>
                  context.go(entries[index].route),
              destinations: [
                for (final entry in entries)
                  NavigationDestination(
                    icon: Icon(entry.icon),
                    label: entry.label,
                  ),
              ],
            ),
    );
    if (ref.watch(authorityOfflineQueueProvider)) return scaffold;
    return ColoredBox(
      color: Theme.of(context).scaffoldBackgroundColor,
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: kAuthorityWebColumnWidth),
          child: scaffold,
        ),
      ),
    );
  }
}

/// A mesma tela do celular, com uma coluna central em telas maiores.
const double kAuthorityWebColumnWidth = 440;

/// A largura de leitura do conteúdo em tela grande.
const double kAuthorityContentWidth = 720;

/// O conteúdo rolável de uma tela: margem do app no celular e, em tela grande,
/// centralizado na largura de leitura (a rolagem vale na área toda).
class AuthorityPage extends StatelessWidget {
  const AuthorityPage({required this.children, super.key});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) => ListView(
      padding: EdgeInsets.symmetric(
        vertical: PsMedidas.margemTela,
        horizontal: math.max(
          PsMedidas.margemTela,
          (constraints.maxWidth - kAuthorityContentWidth) / 2,
        ),
      ),
      children: children,
    ),
  );
}

/// Dá teclado, foco visível e cursor de clique aos botões do kit, que só
/// respondem ao toque.
class AuthorityKeyboardAction extends StatelessWidget {
  const AuthorityKeyboardAction({
    required this.onPressed,
    required this.child,
    super.key,
  });

  final VoidCallback? onPressed;
  final Widget child;

  @override
  Widget build(BuildContext context) => PsFocusRing(
    child: FocusableActionDetector(
      enabled: onPressed != null,
      mouseCursor: onPressed == null
          ? SystemMouseCursors.basic
          : SystemMouseCursors.click,
      actions: {
        ActivateIntent: CallbackAction<ActivateIntent>(
          onInvoke: (_) => onPressed?.call(),
        ),
        ButtonActivateIntent: CallbackAction<ButtonActivateIntent>(
          onInvoke: (_) => onPressed?.call(),
        ),
      },
      child: child,
    ),
  );
}

/// As três entradas da barra de baixo (maquete aprovada).
enum AuthorityDestination {
  home('Início', Icons.home_outlined, '/authority'),
  request(
    'Pedir remoção',
    Icons.local_shipping_outlined,
    '/authority/request-removal',
  ),
  profile('Perfil', Icons.person_outline, '/authority/profile');

  const AuthorityDestination(this.label, this.icon, this.route);

  final String label;
  final IconData icon;
  final String route;
}

/// Entrada do Início com alvo de toque >= 48dp e chevron.
class AuthorityEntryTile extends StatelessWidget {
  const AuthorityEntryTile({
    super.key,
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: context.psCores.superficie,
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(14),
        child: ConstrainedBox(
          constraints: const BoxConstraints(
            minHeight: kAuthorityMinTouchTarget,
            minWidth: kAuthorityMinTouchTarget,
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            child: Row(
              children: [
                Icon(icon, color: context.psCores.textoMudo),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    label,
                    style: TextStyle(
                      color: context.psCores.texto,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                Icon(Icons.chevron_right, color: context.psCores.textoMudo),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
