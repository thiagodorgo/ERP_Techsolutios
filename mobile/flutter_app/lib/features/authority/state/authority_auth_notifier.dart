import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../../core/config/server_config.dart';
import '../../../core/network/api_error.dart';
import '../data/authority_codec.dart';
import '../data/authority_repository.dart';
import '../data/authority_session_storage.dart';
import '../domain/authority_pow.dart';
import '../domain/authority_session.dart';

enum AuthorityAuthStatus { unauthenticated, loading, authenticated }

/// Estado PESSOAL da autoridade — nunca alarga o estado do funcionário.
class AuthorityAuthState {
  const AuthorityAuthState._({
    required this.status,
    this.session,
    this.safeError,
  });

  const AuthorityAuthState.unauthenticated({String? safeError})
    : this._(status: AuthorityAuthStatus.unauthenticated, safeError: safeError);

  const AuthorityAuthState.authenticated(AuthoritySession session)
    : this._(status: AuthorityAuthStatus.authenticated, session: session);

  final AuthorityAuthStatus status;
  final AuthoritySession? session;
  final String? safeError;

  bool get isAuthenticated =>
      status == AuthorityAuthStatus.authenticated && session != null;
}

final authoritySessionStorageProvider = Provider<AuthoritySessionStorage>((
  ref,
) {
  return const SecureAuthoritySessionStorage(FlutterSecureStorage());
});

final authorityRepositoryProvider = Provider<AuthorityRepository>((ref) {
  return AuthorityRepository(
    erpDio: createAuthorityErpHttpClient(),
    portalDio: createAuthorityPortalHttpClient(),
  );
});

final authorityAuthStateProvider =
    AsyncNotifierProvider<AuthorityAuthNotifier, AuthorityAuthState>(
      AuthorityAuthNotifier.new,
    );

class AuthorityAuthNotifier extends AsyncNotifier<AuthorityAuthState> {
  @override
  Future<AuthorityAuthState> build() async {
    if (ref.watch(authorityConfigurationErrorProvider) != null) {
      return const AuthorityAuthState.unauthenticated();
    }
    try {
      final session = await ref.read(authoritySessionStorageProvider).read();
      if (session == null) return const AuthorityAuthState.unauthenticated();
      return AuthorityAuthState.authenticated(session);
    } catch (_) {
      // Armazenamento falhou: sem sessão (fail-closed), nunca um crash ao abrir.
      return const AuthorityAuthState.unauthenticated();
    }
  }

  Future<void> login({
    required String username,
    required String password,
  }) async {
    state = const AsyncValue.loading();
    try {
      final configError = ref.read(authorityConfigurationErrorProvider);
      if (configError != null) {
        throw ApiIntegrationUnavailableError(configError);
      }
      final repository = ref.read(authorityRepositoryProvider);
      final challenge = await repository.requestChallenge();
      final solution = authoritySolveChallenge(
        challenge.salt,
        challenge.difficulty,
      );
      if (solution == null) {
        throw const ApiServerError(
          statusCode: 400,
          safeMessage: kAuthorityChallengeFailedMessage,
        );
      }
      final token = await repository.login(
        username: username,
        password: password,
        challengeId: challenge.challengeId,
        solution: solution,
      );
      final bootstrap = await repository.bootstrap(token);
      final session = AuthoritySession(
        token: token,
        authorityName: bootstrap.authorityName,
        locationNoticeRequired: bootstrap.locationNoticeRequired,
        unitId: bootstrap.unitId,
        capabilities: bootstrap.capabilities,
      );
      await ref.read(authoritySessionStorageProvider).write(session);
      state = AsyncValue.data(AuthorityAuthState.authenticated(session));
    } on ApiError catch (error) {
      state = AsyncValue.data(
        AuthorityAuthState.unauthenticated(safeError: error.safeMessage),
      );
      rethrow;
    } catch (error, stackTrace) {
      state = AsyncValue.error(error, stackTrace);
      rethrow;
    }
  }

  /// Logout idempotente por contrato: mesmo se o servidor falhar, limpa local.
  Future<void> logout() async {
    final session = state.asData?.value.session;
    final storage = ref.read(authoritySessionStorageProvider);
    if (session != null) {
      try {
        await ref.read(authorityRepositoryProvider).logout(session.token);
      } catch (_) {
        // Contrato 200 idempotente; falha local não impede a limpeza.
      }
    }
    await storage.clear();
    state = const AsyncValue.data(AuthorityAuthState.unauthenticated());
  }
}
