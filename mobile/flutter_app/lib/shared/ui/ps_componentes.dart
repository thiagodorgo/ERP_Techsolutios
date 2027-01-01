import 'package:flutter/material.dart';

import '../theme/ps_acabamento.dart';
import '../theme/ps_cores.dart';
import '../theme/ps_medidas.dart';
import 'mobile_kit.dart';
import '../theme/ps_letra.dart';

/// COMUM-APP-VISUAL-2412 — os componentes-base das três telas piloto.
///
/// Só o que as três telas (Início, lista de OS e OS aberta) usam: a superfície
/// que responde ao toque, o cartão, a etiqueta de situação, o título de seção,
/// o botão principal e o secundário, o esqueleto, o vazio, o erro e a faixa
/// "Sem internet". Onde `mobile_kit.dart` já tinha a peça (etiqueta =
/// [MobilePill], esqueleto = [MobileSkeletonList]) reusamos em vez de duplicar.
///
/// Toda cor vem de `context.psCores`; toda medida de [PsMedidas]. Nenhum
/// termo técnico nem ícone de recurso inexistente.

// ─────────────────────────────────────────────────────────────────────────────
// Superfície que responde ao toque (o `.toc` do protótipo)
// ─────────────────────────────────────────────────────────────────────────────

/// Uma superfície que encolhe de leve ao toque (0.975) e volta na curva do
/// padrão. O movimento é zero no alto contraste e quando o aparelho pede
/// menos movimento.
class PsTouchSurface extends StatefulWidget {
  const PsTouchSurface({
    this.onTap,
    required this.child,
    this.semanticsLabel,
    this.enabled = true,
    super.key,
  });

  final VoidCallback? onTap;
  final Widget child;
  final String? semanticsLabel;
  final bool enabled;

  @override
  State<PsTouchSurface> createState() => _PsTouchSurfaceState();
}

class _PsTouchSurfaceState extends State<PsTouchSurface> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final ativo = widget.onTap != null && widget.enabled;
    final semMovimento =
        context.psCores.altoContraste || context.prefereMenosMovimento;
    return Semantics(
      button: true,
      enabled: ativo,
      label: widget.semanticsLabel,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.onTap,
        onTapDown: ativo ? (_) => setState(() => _pressed = true) : null,
        onTapUp: ativo ? (_) => setState(() => _pressed = false) : null,
        onTapCancel: ativo ? () => setState(() => _pressed = false) : null,
        child: AnimatedScale(
          scale: (_pressed && !semMovimento) ? 0.975 : 1.0,
          duration: semMovimento ? Duration.zero : PsMedidas.movimentoToque,
          curve: PsMedidas.curva,
          child: widget.child,
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cartão (o `.ct`; `.ag` é o mesmo com a borda de destaque)
// ─────────────────────────────────────────────────────────────────────────────

class PsCard extends StatelessWidget {
  const PsCard({
    required this.child,
    this.padding,
    this.destacado = false,
    this.onTap,
    this.semanticsLabel,
    super.key,
  });

  final Widget child;

  /// Espaço interno. Sem valor, o cartão não adiciona padding próprio.
  final EdgeInsetsGeometry? padding;

  /// O cartão em destaque: borda de 2 dp na cor de ação (a "próxima OS").
  final bool destacado;

  /// Com `onTap`, o cartão é uma superfície clicável ([PsTouchSurface]).
  final VoidCallback? onTap;
  final String? semanticsLabel;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final decoration = BoxDecoration(
      color: c.superficie,
      borderRadius: BorderRadius.circular(PsMedidas.cantoCartao),
      border: Border.all(
        color: destacado ? c.textoMudo : c.borda,
        width: destacado ? 2 : c.larguraBorda,
      ),
      boxShadow: destacado ? c.sombraNivel2 : c.sombraNivel1,
    );

    final inner = Container(
      width: double.infinity,
      padding: padding,
      decoration: decoration,
      child: child,
    );

    if (onTap == null) return inner;
    return PsTouchSurface(
      onTap: onTap,
      semanticsLabel: semanticsLabel,
      child: inner,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Etiqueta de situação (a pílula de status/prioridade)
// ─────────────────────────────────────────────────────────────────────────────

/// A pílula de situação. Reusa [MobilePill] (que já é a etiqueta do protótipo,
/// com o fundo e o texto de cada tom vindos do tema) e adiciona a borda da
/// maquete na cor do próprio texto da etiqueta — a forma não some no claro nem
/// no alto contraste (CORREÇÕES DA BASE, 24/12).
class PsSituationLabel extends StatelessWidget {
  const PsSituationLabel(this.label, {this.tone = PillTone.neutral, super.key});

  final String label;
  final PillTone tone;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final (_, fg) = MobilePill.colorsFor(tone, c);
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(99),
        border: Border.all(color: fg, width: c.larguraBorda),
      ),
      child: MobilePill(label: label, tone: tone),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Título de seção (o `.sec`: "Seu dia", "Atalhos", "Depois desta")
// ─────────────────────────────────────────────────────────────────────────────

class PsSectionTitle extends StatelessWidget {
  const PsSectionTitle(this.text, {this.trailing, this.padding, super.key});

  final String text;

  /// A ação à direita do título ("Ver todas"), terminando no alvo de toque 48.
  final Widget? trailing;

  final EdgeInsetsGeometry? padding;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Padding(
      padding:
          padding ??
          const EdgeInsets.only(top: 20, bottom: 8, left: 4, right: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: PsLetra.corpo,
                fontWeight: FontWeight.w700,
                color: c.texto,
              ),
            ),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Botões principal e secundário
// ─────────────────────────────────────────────────────────────────────────────

/// O botão principal (`.bt.p1`): fundo na cor de ação, texto sobre ela, canto
/// 12 e altura 52. Desligado vira só o contorno fino e uma nota que diz por
/// quê, com o texto em contraste cheio (não some no alto contraste).
class PsPrimaryButton extends StatelessWidget {
  const PsPrimaryButton({
    required this.label,
    this.onPressed,
    this.icon,
    this.disabledHint,
    super.key,
  }) : _material = false,
       _expand = true;

  const PsPrimaryButton.material({
    required this.label,
    this.onPressed,
    this.icon,
    bool expand = true,
    super.key,
  }) : disabledHint = null,
       _material = true,
       _expand = expand;

  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;
  final bool _material;
  final bool _expand;

  /// Ao desligar, a razão em texto (por que ele não pode ser usado).
  final String? disabledHint;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final ativo = onPressed != null;
    final fg = ativo ? c.sobreAcao : c.texto;
    final bg = ativo ? c.acao : c.superficie2;
    final nota = !ativo ? disabledHint : null;
    final rotulo = Text(
      label,
      maxLines: _material ? null : 1,
      overflow: _material ? null : TextOverflow.ellipsis,
      textAlign: TextAlign.center,
      style: _material
          ? null
          : TextStyle(
              fontSize: PsLetra.corpo,
              fontWeight: FontWeight.w700,
              color: fg,
            ),
    );
    final conteudo = _material && icon == null
        ? rotulo
        : Row(
            mainAxisSize: _material ? MainAxisSize.min : MainAxisSize.max,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              if (icon != null) ...[
                Icon(
                  icon,
                  size: _material ? 20 : 22,
                  color: _material ? null : fg,
                ),
                const SizedBox(width: 8),
              ],
              Flexible(child: rotulo),
            ],
          );
    if (_material) {
      return FilledButton(
        style: FilledButton.styleFrom(
          minimumSize: Size(
            _expand ? double.infinity : PsMedidas.toqueMinimo,
            PsMedidas.botaoPrincipal,
          ),
        ),
        onPressed: onPressed,
        child: conteudo,
      );
    }
    // k01: habilitado, fora do alto contraste, quem pinta é a face (degradê,
    // realce e sombra curta); desligado segue liso, só com o contorno.
    final comFace = ativo && !c.altoContraste;
    final corpo = Container(
      constraints: BoxConstraints(
        minHeight: PsMedidas.botaoPrincipal - (comFace ? PsFaceAcao.folga : 0),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      decoration: comFace
          ? null
          : BoxDecoration(
              color: bg,
              borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
              border: ativo
                  ? null
                  : Border.all(color: c.texto, width: c.larguraBorda),
            ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          conteudo,
          if (nota != null) ...[
            const SizedBox(height: 2),
            Text(
              nota,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: PsLetra.legenda,
                fontWeight: FontWeight.w600,
                color: fg,
              ),
            ),
          ],
        ],
      ),
    );
    return PsTouchSurface(
      onTap: onPressed,
      enabled: ativo,
      child: comFace ? PsFaceAcao(child: corpo) : corpo,
    );
  }
}

/// O botão secundário (`.bt.p2`): contorno na cor do texto, canto 12 e altura
/// mínima de toque 48.
class PsSecondaryButton extends StatelessWidget {
  const PsSecondaryButton({
    required this.label,
    this.onPressed,
    this.icon,
    super.key,
  });

  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final ativo = onPressed != null;
    // Desligado mantém o texto em contraste cheio (não some no alto contraste);
    // o contorno continua, só menos espesso que o do botão ligado.
    final fg = c.texto;
    return PsTouchSurface(
      onTap: onPressed,
      enabled: ativo,
      child: Container(
        constraints: const BoxConstraints(minHeight: PsMedidas.toqueMinimo),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
          border: Border.all(color: fg, width: ativo ? 1.5 : 1),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            if (icon != null) ...[
              Icon(icon, size: 20, color: fg),
              const SizedBox(width: 8),
            ],
            Flexible(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: PsLetra.corpo,
                  fontWeight: FontWeight.w700,
                  color: fg,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Esqueleto (carregando)
// ─────────────────────────────────────────────────────────────────────────────

/// O esqueleto da carga (o `.esq` do protótipo). As barras têm fundo
/// `superficie2` e contorno em `borda` — que no alto contraste já é branco —, e
/// nenhuma animação (CORREÇÕES DA BASE, 24/12: no claro as barras de `fundo`
/// quase sumiam e no alto contraste desapareciam).
class PsSkeleton extends StatelessWidget {
  const PsSkeleton({
    this.rows = 3,
    this.rowHeight = 64,
    this.label = 'Carregando',
    super.key,
  });

  final int rows;
  final double rowHeight;
  final String label;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Semantics(
      label: label,
      excludeSemantics: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < rows; i++)
            Container(
              height: rowHeight,
              margin: const EdgeInsets.only(bottom: 10),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _EsqueletoBarra(c, fator: 0.55, altura: 14),
                  const SizedBox(height: 10),
                  _EsqueletoBarra(c, fator: 0.35, altura: 10),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _EsqueletoBarra extends StatelessWidget {
  const _EsqueletoBarra(this.c, {required this.fator, required this.altura});

  final PsCores c;
  final double fator;
  final double altura;

  @override
  Widget build(BuildContext context) {
    return FractionallySizedBox(
      widthFactor: fator,
      child: Container(
        height: altura,
        decoration: BoxDecoration(
          color: c.superficie2,
          borderRadius: BorderRadius.circular(99),
          border: Border.all(color: c.borda, width: c.larguraBorda),
        ),
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Vazio e erro (os estados `.vz` do protótipo)
// ─────────────────────────────────────────────────────────────────────────────

/// O estado vazio: ícone apagado, título e mensagem centrados e, opcional,
/// uma ação. Todas as medidas do padrão.
class PsEmptyState extends StatelessWidget {
  const PsEmptyState({
    required this.icon,
    required this.title,
    required this.message,
    this.action,
    super.key,
  });

  final IconData icon;
  final String title;
  final String? message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 56),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 52, color: c.textoMudo),
          const SizedBox(height: 12),
          Text(
            title,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: PsLetra.tituloCartao,
              fontWeight: FontWeight.w800,
              color: c.texto,
            ),
          ),
          if (message != null) ...[
            const SizedBox(height: 4),
            Text(
              message!,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: PsLetra.corpo, color: c.textoMudo),
            ),
          ],
          if (action != null) ...[const SizedBox(height: 18), action!],
        ],
      ),
    );
  }
}

/// O estado de erro: o [PsEmptyState] com "Tentar de novo" na ação principal.
class PsErrorState extends StatelessWidget {
  const PsErrorState({required this.message, required this.onRetry, super.key});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return PsEmptyState(
      icon: Icons.cloud_off_outlined,
      title: 'Não foi possível carregar',
      message: message,
      action: PsPrimaryButton(
        label: 'Tentar de novo',
        icon: Icons.refresh,
        onPressed: onRetry,
      ),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Faixa "Sem internet"
// ─────────────────────────────────────────────────────────────────────────────

/// A faixa "Sem internet" (`.fai` do protótipo): rola junto com a tela, num
/// tom de atenção, e diz que nada se perde. Aparece só sem conexão.
class PsOfflineBanner extends StatelessWidget {
  const PsOfflineBanner({
    this.message = 'Sem internet. Pode continuar: nada se perde.',
    super.key,
  });

  final String message;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
      decoration: BoxDecoration(
        color: c.atencaoFundo,
        border: Border(
          bottom: BorderSide(color: c.atencao, width: c.larguraBorda),
        ),
      ),
      child: Row(
        children: [
          Icon(
            Icons.wifi_off_outlined,
            size: 18,
            color: c.textoSobreEstado(c.atencao),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontSize: PsLetra.rotulo,
                fontWeight: FontWeight.w600,
                color: c.textoSobreEstado(c.atencao),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
