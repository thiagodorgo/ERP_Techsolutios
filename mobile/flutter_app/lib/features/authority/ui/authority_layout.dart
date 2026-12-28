import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/theme/ps_cores.dart';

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
class AuthorityScaffold extends StatelessWidget {
  const AuthorityScaffold({
    super.key,
    required this.title,
    required this.child,
    this.destination,
    this.actions,
  });

  final String title;
  final Widget child;
  final List<Widget>? actions;

  /// Com valor, a tela mostra a barra de baixo com esta entrada marcada.
  final AuthorityDestination? destination;

  @override
  Widget build(BuildContext context) {
    final current = destination;
    return Scaffold(
      appBar: AppBar(title: Text(title), actions: actions),
      body: SafeArea(child: child),
      bottomNavigationBar: current == null
          ? null
          : NavigationBar(
              selectedIndex: current.index,
              onDestinationSelected: (index) =>
                  context.go(AuthorityDestination.values[index].route),
              destinations: [
                for (final entry in AuthorityDestination.values)
                  NavigationDestination(
                    icon: Icon(entry.icon),
                    label: entry.label,
                  ),
              ],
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
