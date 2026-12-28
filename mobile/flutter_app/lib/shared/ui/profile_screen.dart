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
import '../../core/theme/theme_mode_notifier.dart';
import '../../features/auth/auth_models.dart';
import '../theme/erp_mobile_theme.dart';
import '../theme/ps_cores.dart';
import 'erp_components.dart';
import 'erp_scaffold.dart';
import 'mobile_kit.dart';

/// Perfil do operador — fiel ao protótipo aprovado (screen-refs/mobile/perfil.png).
///
/// Mostra apenas informação com valor operacional: identidade (avatar, nome,
/// papel em PT-BR, organização), Conta e organização, Aparência, Segurança/
/// sessão e Sair. Dados técnicos (token, modo de autenticação, permissões
/// cruas, IDs) NÃO aparecem aqui — diagnóstico técnico fica na tela
/// Diagnóstico (dev-only).
class ProfileScreen extends ConsumerWidget {
  const ProfileScreen({super.key});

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
        body: ErrorState(message: 'Falha ao carregar sessão. Tente novamente.'),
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
                            fontSize: 20,
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      Text(
                        displayName,
                        style: TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w800,
                          color: context.psCores.texto,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        email,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: context.psCores.textoMudo,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        '$rotuloDoPapel · $orgName',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 12.5,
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
                      const _ThemeSelector(),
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
                        onPressed: () =>
                            ref.read(authStateProvider.notifier).logout(),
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
          fontSize: 12.5,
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
              style: TextStyle(fontSize: 13, color: context.psCores.textoMudo),
            ),
          ),
          const SizedBox(width: 12),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.end,
              style: TextStyle(
                fontSize: 13.5,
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
                fontSize: 20,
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

/// O mesmo seletor de tema, para o Perfil da autoridade.
class ThemeSelector extends StatelessWidget {
  const ThemeSelector({super.key});

  @override
  Widget build(BuildContext context) => const _ThemeSelector();
}

/// Perfil › Aparência: os três temas lado a lado (Claro, Escuro e Alto
/// contraste). A escolha é pessoal: vale só para quem está logado, neste
/// aparelho, no app inteiro (B-APP-TEMAS).
class _ThemeSelector extends ConsumerWidget {
  const _ThemeSelector();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.psCores;
    final async = ref.watch(themeModeProvider);
    final state = async.asData?.value;

    if (state == null) {
      return Semantics(
        label: 'Lendo a sua escolha',
        child: Column(
          key: const Key('theme-loading'),
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                for (var i = 0; i < 3; i++) ...[
                  if (i > 0) const SizedBox(width: 8),
                  Expanded(
                    child: Container(
                      height: 112,
                      decoration: BoxDecoration(
                        color: c.superficie2,
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 10),
            Text(
              'Lendo a sua escolha',
              style: TextStyle(fontSize: 12, color: c.textoMudo),
            ),
          ],
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          container: true,
          label: 'Tema do app',
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (final mode in AppThemeMode.values) ...[
                if (mode != AppThemeMode.values.first) const SizedBox(width: 8),
                Expanded(
                  child: _ThemeOptionCard(
                    mode: mode,
                    selected: state.mode == mode,
                    onTap: () =>
                        ref.read(themeModeProvider.notifier).setMode(mode),
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 10),
        _ThemeStatusLine(state: state),
        const SizedBox(height: 6),
        Text(
          'Escolha pessoal: vale só para você, neste aparelho, no app inteiro.',
          key: const Key('theme-note'),
          style: TextStyle(fontSize: 12, color: c.textoMudo),
        ),
      ],
    );
  }
}

class _ThemeOptionCard extends StatelessWidget {
  const _ThemeOptionCard({
    required this.mode,
    required this.selected,
    required this.onTap,
  });

  final AppThemeMode mode;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final caption = mode.caption;
    final semanticLabel = [
      mode.label,
      ?caption,
      if (selected) 'em uso',
    ].join(', ');
    final borderWidth = selected
        ? (c.altoContraste ? 3.0 : 2.0)
        : c.larguraBorda;
    return Semantics(
      inMutuallyExclusiveGroup: true,
      checked: selected,
      button: true,
      label: semanticLabel,
      excludeSemantics: true,
      onTap: onTap,
      child: PsFocusRing(
        child: Material(
          color: c.superficie,
          borderRadius: BorderRadius.circular(12),
          child: InkWell(
            key: Key('theme-option-${mode.name}'),
            onTap: onTap,
            borderRadius: BorderRadius.circular(12),
            child: ConstrainedBox(
              constraints: BoxConstraints(minWidth: 48, minHeight: 48),
              child: Container(
                constraints: const BoxConstraints(minHeight: 112),
                padding: const EdgeInsets.fromLTRB(8, 10, 8, 10),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: selected ? c.texto : c.borda,
                    width: borderWidth,
                  ),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _ThemeThumbnail(cores: mode.cores),
                    const SizedBox(height: 8),
                    Text(
                      mode.label,
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: c.peso(FontWeight.w700),
                        color: c.texto,
                      ),
                    ),
                    const SizedBox(height: 4),
                    if (selected)
                      Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Container(
                            width: 16,
                            height: 16,
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: c.texto,
                            ),
                            child: Icon(
                              Icons.check,
                              size: 12,
                              color: c.superficie,
                            ),
                          ),
                          const SizedBox(width: 4),
                          Flexible(
                            child: Text(
                              'Em uso',
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: c.peso(FontWeight.w600),
                                color: c.texto,
                              ),
                            ),
                          ),
                        ],
                      )
                    else
                      Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            switch (mode) {
                              AppThemeMode.light => Icons.light_mode_outlined,
                              AppThemeMode.dark => Icons.dark_mode_outlined,
                              AppThemeMode.highContrast =>
                                Icons.contrast_outlined,
                            },
                            size: 14,
                            color: c.textoMudo,
                          ),
                          if (caption != null) ...[
                            const SizedBox(width: 4),
                            Flexible(
                              child: Text(
                                caption,
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontWeight: c.peso(FontWeight.w400),
                                  color: c.textoMudo,
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A miniatura do tema: a faixa do cabeçalho, o corpo no fundo, uma linha na
/// cor de ação e uma na cor da borda.
class _ThemeThumbnail extends StatelessWidget {
  const _ThemeThumbnail({required this.cores});

  final PsCores cores;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 64,
      height: 40,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: cores.fundo,
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: cores.borda, width: cores.larguraBorda),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(height: 10, color: cores.cabecalho),
          const SizedBox(height: 6),
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 6),
            height: 4,
            width: 30,
            color: cores.textoMudo,
          ),
          const SizedBox(height: 4),
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 6),
            height: 3,
            width: 44,
            color: cores.borda,
          ),
        ],
      ),
    );
  }
}

/// A linha de estado da escolha: lendo, guardando, guardado ou a faixa de
/// atenção quando o aparelho não guardou.
class _ThemeStatusLine extends StatelessWidget {
  const _ThemeStatusLine({required this.state});

  final ThemePreferenceState state;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    if (state.persistenceStatus == ThemePersistenceStatus.sessionOnly) {
      return Container(
        key: const Key('theme-status-session-only'),
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(
          color: c.atencaoFundo,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: c.atencao, width: c.larguraBorda),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              Icons.warning_amber_outlined,
              size: 18,
              color: c.textoSobreEstado(c.atencao),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'Não foi possível guardar a escolha neste aparelho. Ela vale até fechar o app.',
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: c.peso(FontWeight.w400),
                  color: c.textoSobreEstado(c.atencao),
                ),
              ),
            ),
          ],
        ),
      );
    }
    final (
      IconData? icon,
      String? text,
      Key key,
    ) = switch (state.persistenceStatus) {
      ThemePersistenceStatus.saving => (
        null,
        'Guardando a escolha…',
        const Key('theme-status-saving'),
      ),
      ThemePersistenceStatus.saved => (
        Icons.check_circle_outline,
        'Guardado neste aparelho.',
        const Key('theme-status-saved'),
      ),
      _ when state.readFailed => (
        Icons.info_outline,
        'Não foi possível ler a escolha guardada. O app abriu no Claro.',
        const Key('theme-status-read-failed'),
      ),
      _ => (null, null, const Key('theme-status-idle')),
    };
    if (text == null) return SizedBox.shrink(key: key);
    return Semantics(
      liveRegion: true,
      child: Row(
        key: key,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 16, color: c.textoMudo),
            const SizedBox(width: 6),
          ],
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: 12, color: c.textoMudo),
            ),
          ),
        ],
      ),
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
                      fontSize: 13.5,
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
