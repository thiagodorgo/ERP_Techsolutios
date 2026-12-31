import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/auth/auth_notifier.dart';
import '../../core/auth/role_labels.dart';
import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/location/location_consent_providers.dart';
import '../../core/location/location_consent_store.dart';
import '../../core/network/connectivity_repository.dart';
import '../../core/sync/auto_sync_coordinator.dart';
import '../../features/auth/auth_models.dart';
import '../../features/repair_photos/data/repair_photos_repository.dart';
import '../theme/ps_cores.dart';
import '../theme/ps_letra.dart';
import 'erp_components.dart';
import 'erp_scaffold.dart';
import 'mobile_kit.dart';
import 'theme_selector.dart';

export 'theme_selector.dart';

/// Perfil do operador — fiel ao protótipo aprovado (screen-refs/mobile/perfil.png).
///
/// Mostra apenas informação com valor operacional: identidade (avatar, nome,
/// papel em PT-BR, organização), Conta e organização, Aparência, Segurança/
/// sessão e Sair. Dados técnicos (token, modo de autenticação, permissões
/// cruas, IDs) NÃO aparecem aqui — diagnóstico técnico fica na tela
/// Diagnóstico (dev-only).
class ProfileScreen extends ConsumerWidget {
  const ProfileScreen({super.key});

  Future<void> _logout(BuildContext context, WidgetRef ref) async {
    final auth = ref.read(authStateProvider.notifier);
    final sessionKey = auth.liveSessionKey;
    final epoch = auth.epoch;
    final tenantId = ref
        .read(authStateProvider)
        .asData
        ?.value
        .session
        ?.user
        .tenantId;
    if (sessionKey == null || tenantId == null) return;

    int? pending;
    try {
      pending = await ref
          .read(repairPhotosRepositoryProvider)
          .pendingCount(tenantId);
    } catch (_) {
      // A falha de leitura também precisa permitir que a pessoa saia.
    }
    if (!context.mounted ||
        auth.epoch != epoch ||
        auth.liveSessionKey != sessionKey ||
        ModalRoute.of(context)?.isCurrent == false) {
      return;
    }

    if (pending != 0) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(
            pending == null
                ? 'Não foi possível conferir o envio'
                : 'Há fotos de reparo não enviadas',
          ),
          content: const Text(
            'As fotos que ainda não foram enviadas ficam guardadas neste '
            'aparelho e só podem ser enviadas pela sua conta.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('Cancelar'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('Sair mesmo assim'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
    }

    if (context.mounted &&
        auth.epoch == epoch &&
        auth.liveSessionKey == sessionKey) {
      await auth.logout();
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final authAsync = ref.watch(authStateProvider);
    final bootstrapAsync = ref.watch(bootstrapSessionProvider);
    final networkStatus = ref.watch(networkStatusProvider);
    final autoSync = ref.watch(autoSyncCoordinatorProvider);

    final authState = authAsync.asData?.value;
    final session = bootstrapAsync.asData?.value;

    if (authAsync.isLoading || bootstrapAsync.isLoading) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }

    if (bootstrapAsync.hasError) {
      return Scaffold(
        body: ErrorState(
          message: 'Não foi possível carregar os seus dados.',
          onRetry: () => ref.invalidate(bootstrapSessionProvider),
        ),
      );
    }

    if (authState?.status == AuthStatus.expired) {
      return _ExpiredSessionView(
        safeError:
            authState?.safeError ?? 'Sua sessão expirou. Faça login novamente.',
        onLoginPressed: () => ref.read(authStateProvider.notifier).logout(),
      );
    }

    if (session == null || authState == null) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }

    final email = session.user.email;
    final displayName = _displayName(email);
    final rotuloDoPapel = roleLabel(session.user.tenantRole);
    final orgName = session.activeTenant.displayName;
    final online =
        networkStatus == NetworkStatus.online ||
        networkStatus == NetworkStatus.unknown;

    return ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          // Cabeçalho na cor do tema, com o filete embaixo (B-APP-TEMAS).
          const _ProfileHeader(),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.only(bottom: 20),
              children: [
                // ── Hero: avatar + nome + e-mail + papel · organização ──
                // Full-width branco, como no protótipo (perfil.png).
                Container(
                  color: context.psCores.superficie,
                  width: double.infinity,
                  padding: const EdgeInsets.fromLTRB(16, 18, 16, 22),
                  child: Column(
                    children: [
                      CircleAvatar(
                        radius: 34,
                        backgroundColor: context.psCores.superficie2,
                        child: Text(
                          _initials(email),
                          style: TextStyle(
                            color: context.psCores.texto,
                            fontWeight: FontWeight.w800,
                            fontSize: PsLetra.tituloTela,
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      Text(
                        displayName,
                        style: TextStyle(
                          fontSize: PsLetra.tituloCartao,
                          fontWeight: FontWeight.w800,
                          color: context.psCores.texto,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        email,
                        style: TextStyle(
                          fontSize: PsLetra.legenda,
                          color: context.psCores.textoMudo,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        '$rotuloDoPapel · $orgName',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: PsLetra.rotulo,
                          fontWeight: FontWeight.w700,
                          color: context.psCores.link,
                        ),
                      ),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      // ── Conta e organização ──
                      const _SectionLabel('Conta e organização'),
                      _SectionCard(
                        children: [
                          _InfoRow(label: 'Organização', value: orgName),
                          _InfoRow(label: 'Papel', value: rotuloDoPapel),
                          // B-APP-ORG-2 (A2; Emenda 1.8 §3.3): sai a entrada
                          // "Trocar de organização". Os chamados dos outros
                          // pátios ficam na lista de chamados, e tocar num
                          // deles troca.
                        ],
                      ),
                      const SizedBox(height: 16),

                      // ── Privacidade (B-SAN3-17) ──
                      const _SectionLabel('Privacidade'),
                      _SectionCard(children: [const _PrivacyLocationRow()]),
                      const SizedBox(height: 16),

                      // ── Aparência ──
                      const _SectionLabel('Aparência'),
                      const ThemeSelector(),
                      const SizedBox(height: 16),

                      // ── Segurança e sessão ──
                      const _SectionLabel('Segurança e sessão'),
                      _SectionCard(
                        children: [
                          _InfoRow(
                            label: 'Sessão',
                            value: authState.status == AuthStatus.offlineCached
                                ? 'Ativa (cache offline)'
                                : 'Ativa',
                          ),
                          _InfoRow(
                            label: 'Conectividade',
                            value: online ? 'Online' : 'Offline',
                            valueColor: online
                                ? context.psCores.sucesso
                                : context.psCores.erro,
                          ),
                          _InfoRow(
                            label: 'Último sync',
                            value: autoSync.lastSyncAt != null
                                ? _fmtSyncAt(autoSync.lastSyncAt!)
                                : '—',
                          ),
                        ],
                      ),
                      const SizedBox(height: 20),

                      // ── Sair ──
                      // Contornado, como na maquete aprovada (o fundo é o da
                      // superfície; o vermelho fica na borda e no texto).
                      FilledButton.icon(
                        onPressed: () => _logout(context, ref),
                        icon: const Icon(Icons.logout),
                        label: const Text('Sair'),
                        style: FilledButton.styleFrom(
                          backgroundColor: context.psCores.superficie,
                          foregroundColor: context.psCores.erro,
                          side: BorderSide(
                            color: context.psCores.erro,
                            width: context.psCores.larguraBorda,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  String _displayName(String email) {
    final local = email.split('@').first;
    final parts = local
        .split(RegExp(r'[.\-_]'))
        .where((p) => p.isNotEmpty)
        .map((p) => p[0].toUpperCase() + p.substring(1))
        .toList();
    return parts.isEmpty ? local : parts.join(' ');
  }

  String _initials(String email) {
    final name = email.split('@').first;
    final parts = name.split(RegExp(r'[.\-_]'));
    if (parts.length >= 2) {
      return '${parts[0][0]}${parts[1][0]}'.toUpperCase();
    }
    return name.substring(0, name.length.clamp(1, 2)).toUpperCase();
  }

  String _fmtSyncAt(DateTime syncAt) {
    final local = syncAt.toLocal();
    String p(int n) => n.toString().padLeft(2, '0');
    return '${p(local.hour)}:${p(local.minute)} ${p(local.day)}/${p(local.month)}/${local.year}';
  }
}

// ── Sub-widgets ───────────────────────────────────────────────────────────────

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8, left: 2),
      child: Text(
        text,
        style: TextStyle(
          fontSize: PsLetra.corpo,
          fontWeight: FontWeight.w800,
          color: context.psCores.textoMudo,
        ),
      ),
    );
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: context.psCores.superficie,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.psCores.borda),
      ),
      child: Column(
        children: [
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0)
              Divider(
                height: 1,
                thickness: 1,
                color: context.psCores.superficie2,
              ),
            children[i],
          ],
        ],
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({required this.label, required this.value, this.valueColor});

  final String label;
  final String value;
  final Color? valueColor;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: TextStyle(
                fontSize: PsLetra.rotulo,
                color: context.psCores.textoMudo,
              ),
            ),
          ),
          const SizedBox(width: 12),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.end,
              style: TextStyle(
                fontSize: PsLetra.corpo,
                fontWeight: FontWeight.w700,
                color: valueColor ?? context.psCores.texto,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// O cabeçalho do Perfil: a faixa na cor do tema e, embaixo, o filete
/// decorativo (o Alto contraste troca o filete por uma borda sólida).
class _ProfileHeader extends StatelessWidget {
  const _ProfileHeader();

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final filete = c.filete;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          color: c.cabecalho,
          padding: EdgeInsets.fromLTRB(
            16,
            MediaQuery.of(context).padding.top + 12,
            16,
            12,
          ),
          child: Semantics(
            header: true,
            child: Text(
              'Perfil',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: PsLetra.tituloTela,
                fontWeight: FontWeight.w700,
                color: c.sobreCabecalho,
              ),
            ),
          ),
        ),
        if (filete != null)
          Container(
            key: const Key('profile-header-filete'),
            height: 3,
            decoration: BoxDecoration(gradient: filete),
          )
        else
          Container(height: 2, color: c.cabecalhoBorda),
      ],
    );
  }
}

class _ExpiredSessionView extends StatelessWidget {
  const _ExpiredSessionView({
    required this.safeError,
    required this.onLoginPressed,
  });

  final String safeError;
  final VoidCallback onLoginPressed;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.lock_clock_outlined, size: 48),
              const SizedBox(height: 16),
              Text(
                'Sessão expirada',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 8),
              Text(safeError, textAlign: TextAlign.center),
              const SizedBox(height: 24),
              FilledButton.icon(
                onPressed: onLoginPressed,
                icon: const Icon(Icons.login),
                label: const Text('Fazer login novamente'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Perfil › Privacidade › "Localização": o selo com a situação da decisão
/// (o layout único; B-APP-TEMAS fixou o da antiga opção B).
class _PrivacyLocationRow extends ConsumerWidget {
  const _PrivacyLocationRow();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.psCores;
    final situation = _LocationSituation.of(
      ref.watch(locationConsentStatusProvider).asData?.value,
    );
    return Semantics(
      button: true,
      label: 'Localização. ${situation.short}',
      excludeSemantics: true,
      child: InkWell(
        key: const Key('profile-location-row'),
        onTap: () => context.push('/location'),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 48),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    'Localização',
                    style: TextStyle(
                      fontSize: PsLetra.corpo,
                      fontWeight: FontWeight.w700,
                      color: c.texto,
                    ),
                  ),
                ),
                MobilePill(
                  key: const Key('profile-location-pill'),
                  label: situation.short,
                  tone: situation.tone,
                ),
                const SizedBox(width: 6),
                Icon(Icons.chevron_right, size: 20, color: c.textoMudo),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A situação da decisão de localização na linha do Perfil: as 4 da maquete
/// (Pendente, Permitido, Aceite retirado, Aviso não aceito).
class _LocationSituation {
  const _LocationSituation(this.short, this.tone);

  factory _LocationSituation.of(LocationConsentStatus? status) {
    final kind = status?.kind;
    if (status == null || status.needsDecision || kind == null) {
      return const _LocationSituation('Pendente', PillTone.warning);
    }
    return switch (kind) {
      LocationConsentDecisionKind.granted => const _LocationSituation(
        'Permitido',
        PillTone.done,
      ),
      LocationConsentDecisionKind.revoked => const _LocationSituation(
        'Aceite retirado',
        PillTone.neutral,
      ),
      LocationConsentDecisionKind.declined => const _LocationSituation(
        'Aviso não aceito',
        PillTone.neutral,
      ),
    };
  }

  final String short;
  final PillTone tone;
}
