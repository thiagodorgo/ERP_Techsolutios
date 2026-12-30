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
import '../../../shared/theme/ps_letra.dart';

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
    final web = !ref.watch(authorityOfflineQueueProvider);
    // No navegador em tela larga, as mesmas entradas ficam ao lado.
    final sideways =
        navigates &&
        web &&
        MediaQuery.sizeOf(context).width >= kAuthorityWideWidth;
    return Scaffold(
      appBar: AppBar(title: Text(title), actions: actions),
      body: SafeArea(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (sideways)
              _AuthoritySideNavigation(entries: entries, current: current),
            // Mantém a página montada quando a navegação troca de posição.
            Expanded(key: const ValueKey('authority-page'), child: child),
          ],
        ),
      ),
      bottomNavigationBar: !navigates || sideways || !entries.contains(current)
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
                    tooltip: web ? '' : null,
                  ),
              ],
            ),
    );
  }
}

/// A partir desta largura, o navegador mostra as entradas ao lado.
const double kAuthorityWideWidth = 900;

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

class _AuthoritySideNavigation extends StatelessWidget {
  const _AuthoritySideNavigation({
    required this.entries,
    required this.current,
  });

  final List<AuthorityDestination> entries;
  final AuthorityDestination current;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Container(
      width: 220,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: c.superficie,
        border: Border(
          right: BorderSide(color: c.borda, width: c.larguraBorda),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final entry in entries)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: _entry(context, c, entry),
            ),
        ],
      ),
    );
  }

  Widget _entry(BuildContext context, PsCores c, AuthorityDestination entry) {
    final selected = entry == current;
    // No alto contraste o fundo marcado é claro: o texto inverte.
    final ink = selected && c.altoContraste ? c.sobreAcao : c.texto;
    return Semantics(
      selected: selected,
      button: true,
      child: PsFocusRing(
        child: Material(
          color: !selected
              ? c.superficie
              : c.altoContraste
              ? c.texto
              : c.superficie2,
          borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
          child: InkWell(
            onTap: () => context.go(entry.route),
            borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
            child: Container(
              constraints: const BoxConstraints(
                minHeight: kAuthorityMinTouchTarget,
              ),
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Row(
                children: [
                  Icon(entry.icon, color: ink),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      entry.label,
                      style: TextStyle(
                        fontSize: PsLetra.rotulo,
                        fontWeight: c.peso(
                          selected ? FontWeight.w700 : FontWeight.w500,
                        ),
                        color: ink,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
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
