import 'package:flutter/material.dart';

import 'ps_cores.dart';
import 'ps_medidas.dart';

/// k01-acabamento — o acabamento do app de campo, sem mudar disposição, cor
/// da marca, texto nem comportamento: a face do botão principal (degradê,
/// realce fino e sombra amarela curta), a transição de página e a entrada do
/// conteúdo que acabou de carregar.
///
/// No alto contraste nada disto aparece: sem degradê, sem realce, sem sombra
/// e sem movimento. Com "reduzir movimento" no aparelho, o desenho fica e o
/// movimento sai.

/// A face do botão principal.
///
/// Ocupa a caixa do botão menos [folga] embaixo, onde cai a sombra curta: a
/// sombra fica dentro da caixa e o alvo de toque não muda. Ao toque, a face
/// encolhe de leve, perde o realce e a sombra.
class PsFaceAcao extends StatelessWidget {
  const PsFaceAcao({
    required this.child,
    this.tocado = false,
    this.raio = PsMedidas.cantoBotao,
    super.key,
  });

  final Widget child;
  final bool tocado;
  final double raio;

  /// O espaço da sombra, embaixo da face.
  static const double folga = 3;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final degrade = c.degradeAcao;
    if (degrade == null) return child;
    final parado = context.prefereMenosMovimento;
    final duracao = parado ? Duration.zero : PsMedidas.movimentoToque;
    final brilho = c.brilhoAcao;
    return AnimatedScale(
      scale: tocado && !parado ? PsMedidas.encolheToque : 1,
      duration: duracao,
      curve: PsMedidas.curva,
      child: AnimatedContainer(
        duration: duracao,
        curve: PsMedidas.curva,
        margin: const EdgeInsets.only(bottom: folga),
        decoration: BoxDecoration(
          // A cor por baixo do degradê é o tom mais fundo dele: quem mede o
          // contraste do rótulo pelo fundo mede o pior caso.
          color: c.acaoFunda,
          gradient: tocado ? c.degradeAcaoTocado : degrade,
          borderRadius: BorderRadius.circular(raio),
          boxShadow: tocado ? const <BoxShadow>[] : c.sombraAcao,
        ),
        child: CustomPaint(
          foregroundPainter: tocado || brilho == null
              ? null
              : PsBrilhoPainter(cor: brilho, raio: raio),
          child: child,
        ),
      ),
    );
  }
}

/// O realce fino no alto da face: um fio de luz que acompanha o canto e some
/// antes do meio.
class PsBrilhoPainter extends CustomPainter {
  const PsBrilhoPainter({required this.cor, required this.raio});

  final Color cor;
  final double raio;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final caixa = (Offset.zero & size).deflate(0.5);
    final fim = cor.withValues(alpha: 0);
    final tinta = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1
      ..shader = LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        stops: const [0, 0.45],
        colors: [cor, fim],
      ).createShader(caixa);
    canvas.drawRRect(
      RRect.fromRectAndRadius(caixa, Radius.circular(raio)),
      tinta,
    );
  }

  @override
  bool shouldRepaint(PsBrilhoPainter old) => old.cor != cor || old.raio != raio;
}

/// A face do botão principal para o `ButtonStyle.backgroundBuilder` do tema:
/// todo `FilledButton` e `ElevatedButton` do app ganha o acabamento sem mudar
/// uma tela.
///
/// Fica de fora o botão desabilitado (inclusive o que está carregando) e o
/// botão que a tela pintou de outra cor (perigo, estado): esses seguem lisos.
Widget psFaceDoBotao(
  BuildContext context,
  Set<WidgetState> states,
  Widget? child,
) {
  final filho = child ?? const SizedBox.shrink();
  if (states.contains(WidgetState.disabled)) return filho;
  final botao = context.widget;
  final proprio = botao is ButtonStyleButton ? botao.style : null;
  if (proprio?.backgroundColor?.resolve(states) != null) return filho;
  var raio = PsMedidas.cantoBotao;
  final forma = proprio?.shape?.resolve(states);
  if (forma is RoundedRectangleBorder) {
    raio = forma.borderRadius.resolve(Directionality.of(context)).topLeft.x;
  } else if (forma != null) {
    raio = PsMedidas.botaoPrincipal;
  }
  return PsFaceAcao(
    tocado: states.contains(WidgetState.pressed),
    raio: raio,
    child: filho,
  );
}

/// A troca de página: a que entra desliza um pouco e aparece; a que fica
/// recua de leve. Curta (240 ms) e sem desfoque.
class PsTransicaoPagina extends PageTransitionsBuilder {
  const PsTransicaoPagina({this.parada = false});

  /// Sem movimento nenhum (o alto contraste).
  final bool parada;

  @override
  Duration get transitionDuration =>
      parada ? Duration.zero : PsMedidas.movimentoPagina;

  static final _curva = CurveTween(curve: PsMedidas.curva);
  static final _entra = Tween<Offset>(
    begin: const Offset(0.06, 0),
    end: Offset.zero,
  ).chain(_curva);
  static final _recua = Tween<Offset>(
    begin: Offset.zero,
    end: const Offset(-0.03, 0),
  ).chain(_curva);
  static final _aparece = CurveTween(
    curve: const Interval(0, 0.7, curve: Curves.easeOut),
  );

  @override
  Widget buildTransitions<T>(
    PageRoute<T> route,
    BuildContext context,
    Animation<double> animation,
    Animation<double> secondaryAnimation,
    Widget child,
  ) {
    if (parada || MediaQuery.disableAnimationsOf(context)) return child;
    return SlideTransition(
      position: secondaryAnimation.drive(_recua),
      child: SlideTransition(
        position: animation.drive(_entra),
        child: FadeTransition(opacity: animation.drive(_aparece), child: child),
      ),
    );
  }
}

/// O conteúdo que acabou de chegar sobe de leve até o lugar, em vez de
/// aparecer de uma vez. Só anima quando [gatilho] muda; a primeira montagem
/// já nasce no lugar.
class PsEntrada extends StatefulWidget {
  const PsEntrada({required this.gatilho, required this.child, super.key});

  final Object gatilho;
  final Widget child;

  @override
  State<PsEntrada> createState() => _PsEntradaState();
}

class _PsEntradaState extends State<PsEntrada>
    with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(
    vsync: this,
    duration: PsMedidas.movimentoTroca,
    value: 1,
  );
  late final Animation<Offset> _sobe = _c.drive(
    Tween<Offset>(
      begin: const Offset(0, 0.02),
      end: Offset.zero,
    ).chain(CurveTween(curve: PsMedidas.curva)),
  );

  @override
  void didUpdateWidget(PsEntrada old) {
    super.didUpdateWidget(old);
    if (old.gatilho == widget.gatilho) return;
    final parado =
        context.psCores.altoContraste || context.prefereMenosMovimento;
    if (parado) {
      _c.value = 1;
    } else {
      _c.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      SlideTransition(position: _sobe, child: widget.child);
}
