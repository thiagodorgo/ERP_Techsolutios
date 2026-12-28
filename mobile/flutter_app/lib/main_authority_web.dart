import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'features/authority/domain/authority_session.dart';
import 'features/authority/state/authority_auth_notifier.dart';
import 'features/authority/ui/authority_home_screen.dart';
import 'features/authority/ui/authority_my_requests_screen.dart';
import 'features/authority/ui/authority_profile_screen.dart';
import 'features/authority/ui/authority_request_removal_screen.dart';

void main() => runApp(const ProviderScope(child: AuthorityWebApp()));

final _router = GoRouter(
  initialLocation: '/authority',
  routes: [
    GoRoute(path: '/authority', builder: (_, _) => const _Home()),
    GoRoute(
      path: '/authority/request-removal',
      builder: (_, _) => const AuthorityRequestRemovalScreen(),
    ),
    GoRoute(
      path: '/authority/my-requests',
      builder: (_, _) => const AuthorityMyRequestsScreen(),
    ),
    GoRoute(path: '/authority/profile', builder: (_, _) => const _Profile()),
  ],
);

class AuthorityWebApp extends StatelessWidget {
  const AuthorityWebApp({super.key});

  @override
  Widget build(BuildContext context) =>
      MaterialApp.router(routerConfig: _router);
}

class _Home extends ConsumerWidget {
  const _Home();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(authorityAuthStateProvider).asData?.value.session;
    return AuthorityHomeScreen(session: session ?? AuthoritySession.empty);
  }
}

class _Profile extends ConsumerWidget {
  const _Profile();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(authorityAuthStateProvider).asData?.value.session;
    return AuthorityProfileScreen(
      session: session ?? AuthoritySession.empty,
      onLogout: () => ref.read(authorityAuthStateProvider.notifier).logout(),
    );
  }
}
