import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/network/connectivity_bridge.dart';
import '../core/network/connectivity_repository.dart';
import '../shared/brand/patiosul_brand.dart';
import '../core/theme/theme_mode_notifier.dart';
import '../shared/ui/pending_work.dart';
import '../shared/ui/appearance_button.dart';
import '../shared/theme/erp_mobile_theme.dart';
import '../features/authority/state/authority_auth_notifier.dart';
import '../features/authority/ui/authority_home_screen.dart';
import '../features/authority/ui/authority_my_requests_screen.dart';
import '../features/authority/ui/authority_profile_screen.dart';
import '../features/authority/ui/authority_request_removal_screen.dart';
import 'field_web_destinations.dart';
import 'field_web_login_screen.dart';
import 'field_web_session.dart';

final fieldWebRouterProvider = Provider<GoRouter>((ref) {
  final session = ref.watch(fieldWebSessionProvider);
  final pending = ref.read(pendingWorkProvider);
  final router = GoRouter(
    initialLocation: '/operacoes',
    refreshListenable: session,
    redirect: (_, state) {
      final path = state.uri.path;
      if (pending.hasPending &&
          !session.busy &&
          (!session.authenticated ||
              !(session.access?.allows(path) ?? false))) {
        session.notice =
            'O acesso terminou. Há trabalho não enviado nesta aba.';
      }
      if (!session.authenticated) return path == '/entrar' ? null : '/entrar';
      if (session.busy) return path == '/conferindo' ? null : '/conferindo';
      final access = session.access;
      if (access == null) return path == '/sem-acesso' ? null : '/sem-acesso';
      if (path == '/entrar' || path == '/conferindo') return access.home;
      if (path == '/operacoes' && !access.hasChoice) {
        return access.home;
      }
      if (!access.allows(path)) return '/sem-acesso';
      return null;
    },
    onException: (_, _, router) => router.go('/operacoes'),
    routes: [
      for (final path in [
        '/entrar',
        '/operacoes',
        '/patio',
        '/guincho',
        '/authority',
        '/authority/request-removal',
        '/authority/my-requests',
        '/authority/profile',
        '/sem-acesso',
        '/conferindo',
      ])
        GoRoute(
          path: path,
          builder: (_, _) => _FieldPage(path: path),
          onExit: (context, _) {
            if (!session.authenticated ||
                session.busy ||
                !(session.access?.allows(path) ?? false)) {
              return true;
            }
            return pending.confirm(context);
          },
        ),
    ],
  );
  ref.onDispose(router.dispose);
  return router;
});

class FieldWebApp extends ConsumerWidget {
  const FieldWebApp({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(connectivityBridgeProvider);
    return MaterialApp.router(
      locale: const Locale('pt', 'BR'),
      supportedLocales: const [Locale('pt', 'BR')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      title: patiosulNome,
      theme: switch (themeModeOf(ref.watch(themeModeProvider))) {
        AppThemeMode.light => ErpMobileTheme.light(),
        AppThemeMode.dark => ErpMobileTheme.dark(),
        AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
      },
      themeAnimationDuration: Duration.zero,
      routerConfig: ref.watch(fieldWebRouterProvider),
    );
  }
}

class _FieldPage extends ConsumerWidget {
  const _FieldPage({required this.path});
  final String path;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(fieldWebSessionProvider);
    return ListenableBuilder(
      listenable: session,
      builder: (context, _) {
        final online = ref.watch(networkStatusProvider) == NetworkStatus.online;
        if (!session.authenticated) {
          return FieldWebLoginScreen(session: session, online: online);
        }
        final access = session.access;
        return Scaffold(
          appBar: AppBar(
            title: const Text('Operações'),
            actions: [
              if (access != null && (access.tow || access.yard))
                IconButton(
                  tooltip: 'Aparência',
                  onPressed: () => showAppearance(context, keptOnDevice: false),
                  icon: const Icon(Icons.contrast),
                ),
              if (access != null && access.organizations.length > 1)
                PopupMenuButton<String>(
                  tooltip: 'Trocar organização',
                  onSelected: (id) => _leave(
                    context,
                    ref,
                    () => session.switchOrganization(id),
                  ),
                  itemBuilder: (_) => [
                    for (final org in access.organizations.entries)
                      PopupMenuItem(value: org.key, child: Text(org.value)),
                  ],
                ),
              IconButton(
                tooltip: 'Sair',
                onPressed: () => _leave(context, ref, session.logout),
                constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
                icon: const Icon(Icons.logout),
              ),
            ],
          ),
          body: SafeArea(
            child: Column(
              children: [
                if (!online)
                  Padding(
                    padding: const EdgeInsets.all(12),
                    child: Semantics(
                      liveRegion: true,
                      child: const Text(fieldWebOffline),
                    ),
                  ),
                if (session.busy) const LinearProgressIndicator(),
                if (access != null && access.hasChoice && path != '/operacoes')
                  TextButton(
                    onPressed: () => context.go('/operacoes'),
                    child: const Text('Escolher operação'),
                  ),
                Expanded(
                  child: session.busy
                      ? const Center(child: Text('Conferindo o acesso…'))
                      : _content(context, ref, session, online),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _content(
    BuildContext context,
    WidgetRef ref,
    FieldWebSession session,
    bool online,
  ) {
    final access = session.access;
    if (access == null || path == '/sem-acesso' || !access.allows(path)) {
      return _message(
        context,
        session.notice ?? 'Sua conta não tem acesso a esta operação.',
        () => _attempt(context, session.reloadAccess),
        'Conferir acesso',
      );
    }
    if (path == '/operacoes') {
      return Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Escolha sua operação',
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                const SizedBox(height: 20),
                if (access.tow)
                  FilledButton(
                    onPressed: () => context.go('/guincho'),
                    child: const Text('Guincho'),
                  ),
                if (access.authority)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: FilledButton(
                      onPressed: () => context.go('/authority'),
                      child: const Text('Autoridade'),
                    ),
                  ),
                if (access.yard)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: FilledButton(
                      onPressed: () => context.go('/patio'),
                      child: const Text('Pátio'),
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
    }
    if (path == '/authority' || path.startsWith('/authority/')) {
      final principal = ref
          .watch(authorityAuthStateProvider)
          .asData
          ?.value
          .session;
      if (principal == null) return const SizedBox.shrink();
      return KeyedSubtree(
        key: ObjectKey(principal),
        child: switch (path) {
          '/authority/request-removal' => const AuthorityRequestRemovalScreen(),
          '/authority/my-requests' => const AuthorityMyRequestsScreen(),
          '/authority/profile' => AuthorityProfileScreen(
            session: principal,
            onLogout: () => _leave(context, ref, session.logout),
          ),
          _ => AuthorityHomeScreen(session: principal),
        },
      );
    }
    final destination = path == '/patio'
        ? ref.watch(fieldYardWebDestinationProvider)
        : ref.watch(fieldTowWebDestinationProvider);
    if (destination == null) {
      return _message(
        context,
        'Esta operação ainda não está disponível neste endereço.',
        () => _attempt(context, session.reloadAccess),
        'Conferir acesso',
      );
    }
    return _Destination(
      key: ValueKey(
        '${session.session?.sessionNonce}|${session.session?.user.tenantId}|$path',
      ),
      session: session,
      destination: destination,
    );
  }
}

/// O cliente não é recriado em cada atualização de conectividade ou token.
class _Destination extends StatefulWidget {
  const _Destination({
    super.key,
    required this.session,
    required this.destination,
  });
  final FieldWebSession session;
  final FieldWebDestination destination;
  @override
  State<_Destination> createState() => _DestinationState();
}

class _DestinationState extends State<_Destination> {
  late final client = widget.session.createClient();
  @override
  void dispose() {
    client.close(force: true);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.destination(
    client,
    widget.session.access!,
    widget.session.isOnline,
  );
}

Widget _message(
  BuildContext context,
  String text,
  VoidCallback action,
  String label,
) => Center(
  child: Padding(
    padding: const EdgeInsets.all(20),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Icon(Icons.lock_outline, size: 40),
        const SizedBox(height: 16),
        Text(text, textAlign: TextAlign.center),
        const SizedBox(height: 16),
        OutlinedButton(onPressed: action, child: Text(label)),
      ],
    ),
  ),
);

Future<void> _attempt(
  BuildContext context,
  Future<void> Function() action,
) async {
  try {
    await action();
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Não foi possível confirmar agora. Confira a internet e tente novamente.',
          ),
        ),
      );
    }
  }
}

Future<void> _leave(
  BuildContext context,
  WidgetRef ref,
  Future<void> Function() action,
) async {
  if (!await ref.read(pendingWorkProvider).confirm(context) ||
      !context.mounted) {
    return;
  }
  await _attempt(context, action);
}
