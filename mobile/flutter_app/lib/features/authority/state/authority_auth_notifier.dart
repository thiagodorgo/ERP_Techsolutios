import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../../core/config/server_config.dart';
import '../../../core/evidence/evidence_blob_store.dart'
    if (dart.library.js_interop) '../../../core/evidence/evidence_blob_store_web.dart'
    show evidenceBlobStoreProvider;
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../data/authority_codec.dart';
import '../data/authority_removal_queue.dart';
import '../data/authority_removal_store.dart' show AuthorityRemovalStore;
import '../data/authority_removal_store.dart'
    if (dart.library.io) '../data/drift_authority_removal_store.dart'
    as removal_store
    show createAuthorityRemovalStore;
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

/// O dono no aparelho: o mesmo usuário no mesmo servidor dá a mesma chave (o
/// servidor também ignora caixa e espaços no usuário).
String authorityCredentialKey(String username) => sha256
    .convert(
      utf8.encode('$kDefaultPortalBaseUrl|${username.trim().toLowerCase()}'),
    )
    .toString();

final authorityRemovalStoreProvider = Provider<AuthorityRemovalStore>(
  removal_store.createAuthorityRemovalStore,
);

/// Uma só no app inteiro: os envios ficam em série mesmo trocando a sessão.
final authorityRemovalQueueProvider = Provider<AuthorityRemovalQueue>(
  (ref) => AuthorityRemovalQueue(
    ref.watch(authorityRemovalStoreProvider),
    blobStore: ref.watch(evidenceBlobStoreProvider),
  ),
);

typedef AuthorityChallengeSolver =
    FutureOr<String?> Function(String salt, int difficulty);

final authorityChallengeSolverProvider = Provider<AuthorityChallengeSolver>(
  (ref) => authoritySolveChallenge,
);

final authorityOfflineQueueProvider = Provider<bool>((ref) => true);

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
      // Sessão sem dono (gravada antes da fila): entrar de novo.
      if (session == null || session.credentialKey.isEmpty) {
        return const AuthorityAuthState.unauthenticated();
      }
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
      final solution = await ref.read(authorityChallengeSolverProvider)(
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
        canUploadPhotos: bootstrap.canUploadPhotos,
        credentialKey: authorityCredentialKey(username),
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
    final repository = ref.read(authorityRepositoryProvider);
    final queue = ref.read(authorityRemovalQueueProvider);
    state = const AsyncValue.data(AuthorityAuthState.unauthenticated());
    await Future.wait([
      storage.clear(),
      if (session != null) ...[
        // O retrato é particionado por dono. A fila e os blobs ficam.
        queue.clearSnapshot(session.credentialKey).onError((Object _, _) {}),
        // A sessão local já encerrou, inclusive quando falta rede.
        repository.logout(session.token).onError((Object _, _) {}),
      ],
    ]);
  }
}
