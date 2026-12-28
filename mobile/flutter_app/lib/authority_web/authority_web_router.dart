import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/permissions/mobile_gates.dart';
import '../features/authority/domain/authority_session.dart';
import '../features/authority/state/authority_auth_notifier.dart';
import '../features/authority/ui/authority_home_screen.dart';
import '../features/authority/ui/authority_layout.dart';
import '../features/authority/ui/authority_my_requests_screen.dart';
import '../features/authority/ui/authority_profile_screen.dart';
import '../features/authority/ui/authority_request_removal_screen.dart';
import '../shared/ui/ps_componentes.dart';
import 'authority_web_login_screen.dart';
import 'authority_web_notice.dart';

/// Só as telas da autoridade existem aqui. Todo endereço, digitado ou do
/// "voltar" do navegador, passa pelo redirecionamento.
final authorityWebRouterProvider = Provider<GoRouter>((ref) {
  final sessionChanged = ValueNotifier(0);
  ref.listen(authorityAuthStateProvider, (_, _) => sessionChanged.value++);
  ref.listen(authorityWebNoticeProvider, (_, _) {});

  final router = GoRouter(
    initialLocation: '/authority',
    refreshListenable: sessionChanged,
    redirect: (context, state) {
      final authenticated =
          ref.read(authorityAuthStateProvider).asData?.value.isAuthenticated ??
          false;
      if (state.uri.path == '/entrar') {
        return authenticated ? '/authority' : null;
      }
      if (!authenticated) return '/entrar';
      return null;
    },
    onException: (context, state, router) => router.go('/authority'),
    routes: [
      _page('/entrar', const AuthorityWebLoginScreen()),
      _page('/authority', const _Home()),
      _page(
        '/authority/request-removal',
        const AuthorityRequestRemovalScreen(),
      ),
      _page('/authority/my-requests', const AuthorityMyRequestsScreen()),
      _page('/authority/profile', const _Profile()),
    ],
  );
  ref.onDispose(() {
    router.dispose();
    sessionChanged.dispose();
  });
  return router;
});

GoRoute _page(String path, Widget child) => GoRoute(
  path: path,
  pageBuilder: (context, state) =>
      NoTransitionPage(key: state.pageKey, child: child),
);

AuthoritySession _session(WidgetRef ref) =>
    ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    ) ??
    AuthoritySession.empty;

class _Home extends ConsumerWidget {
  const _Home();

  @override
  Widget build(BuildContext context, WidgetRef ref) =>
      AuthorityHomeScreen(session: _session(ref));
}

class _Profile extends ConsumerWidget {
  const _Profile();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = _session(ref);
    void leave() =>
        unawaited(ref.read(authorityWebNoticeProvider.notifier).leave());
    if (AuthorityMobileGates.perfil.permite(session.capabilities)) {
      return AuthorityProfileScreen(session: session, onLogout: leave);
    }
    return AuthorityScaffold(
      title: 'Perfil',
      destination: AuthorityDestination.profile,
      child: AuthorityPage(
        children: [
          PsEmptyState(
            icon: Icons.lock_outline,
            title: 'Acesso não permitido',
            message: 'Sua credencial não pode ver o perfil. Fale com o pátio.',
            action: AuthorityKeyboardAction(
              onPressed: leave,
              child: PsSecondaryButton(
                label: 'Sair',
                icon: Icons.logout,
                onPressed: leave,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
