import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/connectivity_repository.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../data/authority_position_source.dart';
import '../domain/authority_position.dart';
import '../state/authority_position_controller.dart';
import 'authority_layout.dart';
import 'authority_map.dart';
import 'authority_map_style.dart';

/// Altura do mapa dentro do cartão do Início (maquete).
const double kAuthorityMapHeight = 156;

/// O cartão do Início: mapa pequeno com a posição do celular, recentrar e
/// "Você está aqui". Sem tela própria de mapa.
class AuthorityLocationCard extends ConsumerStatefulWidget {
  const AuthorityLocationCard({super.key});

  @override
  ConsumerState<AuthorityLocationCard> createState() =>
      _AuthorityLocationCardState();
}

class _AuthorityLocationCardState extends ConsumerState<AuthorityLocationCard>
    with WidgetsBindingObserver {
  int _recenter = 0;
  bool _mapFailed = false;
  bool _foreground = true;
  AuthorityFix? _initialCenter;
  AuthorityFix? _loadedCenter;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) => _refresh());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// Voltando dos ajustes do aparelho, lê de novo.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (_foreground != foreground) {
      setState(() => _foreground = foreground);
    }
    if (foreground && !ref.read(authorityPositionProvider).hasPosition) {
      _refresh();
    }
  }

  void _refresh({bool ask = false}) {
    if (!mounted) return;
    unawaited(ref.read(authorityPositionProvider.notifier).refresh(ask: ask));
  }

  void _center() {
    if (ref.read(networkStatusProvider) != NetworkStatus.offline) {
      setState(() {
        _recenter++;
        _mapFailed = false;
      });
    }
    _refresh(ask: true);
  }

  void _openSettings(AuthorityPositionProblem problem) {
    if (problem == AuthorityPositionProblem.denied) {
      _refresh(ask: true);
      return;
    }
    unawaited(
      ref
          .read(authorityPositionSourceProvider)
          .openSettings(app: problem == AuthorityPositionProblem.deniedForever),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final position = ref.watch(authorityPositionProvider);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    ref.listen(networkStatusProvider, (previous, next) {
      if (previous == NetworkStatus.offline &&
          next == NetworkStatus.online &&
          _mapFailed) {
        setState(() => _mapFailed = false);
      }
    });
    if (_foreground && offline && position.hasPosition) {
      ref.listen(authorityOfflinePositionUpdatesProvider, (_, next) {
        final fix = next.asData?.value;
        if (fix != null) {
          ref.read(authorityPositionProvider.notifier).updateOfflineFix(fix);
        }
      });
    }
    return PsCard(
      child: ClipRRect(
        borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              height: kAuthorityMapHeight,
              child: _map(c, position, offline: offline),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              child: _caption(c, position),
            ),
          ],
        ),
      ),
    );
  }

  Widget _map(
    PsCores c,
    AuthorityPositionState position, {
    required bool offline,
  }) {
    final fix = position.noticeRequired ? null : position.fix;
    if (fix == null) {
      _loadedCenter = null;
      _initialCenter = null;
    } else {
      _initialCenter ??= fix;
    }
    final center = offline ? _loadedCenter ?? _initialCenter : fix;
    final theme = c.altoContraste
        ? AuthorityMapTheme.highContrast
        : Theme.of(context).brightness == Brightness.dark
        ? AuthorityMapTheme.dark
        : AuthorityMapTheme.light;
    final muted = TextStyle(fontSize: PsMedidas.letra13, color: c.textoMudo);
    Widget empty(String message) => ColoredBox(
      color: c.superficie2,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24),
          child: Text(message, textAlign: TextAlign.center, style: muted),
        ),
      ),
    );
    return Stack(
      fit: StackFit.expand,
      children: [
        if (fix == null)
          empty('O mapa aparece com a posição do celular.')
        else if (_mapFailed)
          empty('O mapa não carregou. O pedido funciona normalmente.')
        else
          Semantics(
            label: 'Mapa com a posição do celular',
            child: ref.watch(authorityMapBuilderProvider)(
              AuthorityMapSpec(
                center: center!,
                position: fix,
                offline: offline,
                showPosition: position.hasPosition,
                theme: theme,
                recenter: _recenter,
                onAreaLoaded: (loaded) => _loadedCenter = loaded,
                onFailed: () {
                  if (mounted) setState(() => _mapFailed = true);
                },
              ),
            ),
          ),
        if (fix != null && !_mapFailed)
          Positioned(
            left: 6,
            right: 68,
            bottom: 4,
            child: Align(
              alignment: Alignment.bottomLeft,
              child: DecoratedBox(
                decoration: BoxDecoration(color: c.superficie),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Text(
                    kAuthorityMapAttribution,
                    style: TextStyle(
                      fontSize: PsLetra.legenda,
                      color: c.textoMudo,
                    ),
                  ),
                ),
              ),
            ),
          ),
        if (position.hasPosition)
          Positioned(
            right: 12,
            bottom: 20,
            child: PsFocusRing(
              child: Material(
                color: c.superficie,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
                  side: BorderSide(color: c.borda, width: c.larguraBorda),
                ),
                child: IconButton(
                  tooltip: 'Centralizar na minha posição',
                  constraints: const BoxConstraints(
                    minWidth: kAuthorityMinTouchTarget,
                    minHeight: kAuthorityMinTouchTarget,
                  ),
                  color: c.texto,
                  onPressed: _center,
                  icon: const Icon(Icons.my_location),
                ),
              ),
            ),
          ),
      ],
    );
  }

  Widget _caption(PsCores c, AuthorityPositionState position) {
    final muted = TextStyle(fontSize: PsMedidas.letra13, color: c.textoMudo);
    final body = TextStyle(fontSize: PsMedidas.letra14, color: c.texto);

    Widget blocked(
      String label,
      String message, {
      String? action,
      VoidCallback? onAction,
    }) => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Align(
          alignment: Alignment.centerLeft,
          child: PsSituationLabel(label, tone: PillTone.warning),
        ),
        const SizedBox(height: 8),
        Text(message, style: body),
        if (action != null) ...[
          const SizedBox(height: 12),
          AuthorityKeyboardAction(
            onPressed: onAction,
            child: PsSecondaryButton(label: action, onPressed: onAction),
          ),
        ],
      ],
    );

    if (position.noticeRequired) {
      return blocked(
        'Aviso de localização',
        'Para ver onde você está, aceite o aviso de localização no portal da '
            'autoridade. O pedido pode ser feito digitando o endereço.',
      );
    }
    const typing = 'O pedido também pode ser feito digitando o endereço.';
    if (position.problem case final problem?) {
      return switch (problem) {
        AuthorityPositionProblem.serviceOff => blocked(
          'Localização desligada',
          'Ligue a localização do celular para ver onde você está. $typing',
          action: 'Ligar a localização',
          onAction: () => _openSettings(problem),
        ),
        AuthorityPositionProblem.denied ||
        AuthorityPositionProblem.deniedForever => blocked(
          'Localização não permitida',
          'Permita a localização para ver onde você está. $typing',
          action: 'Ligar a localização',
          onAction: () => _openSettings(problem),
        ),
        AuthorityPositionProblem.unavailable ||
        AuthorityPositionProblem.unsupported => blocked(
          'Posição não encontrada',
          'Não foi possível saber onde você está. $typing',
          action: 'Tentar de novo',
          onAction: () => _refresh(ask: true),
        ),
      };
    }
    if (position.fix == null) {
      return Text('Procurando a sua posição…', style: muted);
    }
    if (ref.watch(networkStatusProvider) == NetworkStatus.offline) {
      return blocked(
        'Sem internet',
        'O mapa mostra a última área carregada. O ponto continua certo, porque '
            'vem do GPS.',
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Você está aqui', style: muted),
        Text(
          position.address ?? 'Posição do celular encontrada',
          style: body.copyWith(fontWeight: FontWeight.w700),
        ),
      ],
    );
  }
}
