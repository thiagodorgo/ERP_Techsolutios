import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/theme_mode_notifier.dart';
import '../theme/erp_mobile_theme.dart';
import '../theme/ps_cores.dart';
import '../theme/ps_letra.dart';
import 'erp_components.dart';

/// O mesmo seletor de tema, para o Perfil da autoridade.
class ThemeSelector extends StatelessWidget {
  const ThemeSelector({this.keptOnDevice = true, super.key});

  /// Falso no navegador: a escolha vale até fechar a aba.
  final bool keptOnDevice;

  @override
  Widget build(BuildContext context) =>
      _ThemeSelector(keptOnDevice: keptOnDevice);
}

/// Perfil › Aparência: os três temas lado a lado (Claro, Escuro e Alto
/// contraste). A escolha é pessoal: vale só para quem está logado, neste
/// aparelho, no app inteiro (B-APP-TEMAS).
class _ThemeSelector extends ConsumerWidget {
  const _ThemeSelector({required this.keptOnDevice});

  final bool keptOnDevice;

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
              style: TextStyle(fontSize: PsLetra.legenda, color: c.textoMudo),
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
          label: keptOnDevice ? 'Tema do app' : 'Tema das telas',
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
        // No navegador nada é guardado: não há situação de guarda a mostrar.
        if (keptOnDevice) ...[
          _ThemeStatusLine(state: state),
          const SizedBox(height: 6),
        ],
        Text(
          keptOnDevice
              ? 'Escolha pessoal: vale só para você, neste aparelho, no app '
                    'inteiro.'
              : 'Escolha pessoal: vale só para você, até sair ou fechar esta '
                    'aba.',
          key: const Key('theme-note'),
          style: TextStyle(fontSize: PsLetra.legenda, color: c.textoMudo),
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
                        fontSize: PsLetra.rotulo,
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
                                fontSize: PsLetra.legenda,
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
                                  fontSize: PsLetra.legenda,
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
                  fontSize: PsLetra.legenda,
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
              style: TextStyle(fontSize: PsLetra.legenda, color: c.textoMudo),
            ),
          ),
        ],
      ),
    );
  }
}
