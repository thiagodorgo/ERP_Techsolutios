import 'package:flutter/material.dart';

import '../../core/auth/role_labels.dart';
import '../../core/bootstrap/bootstrap_session.dart';
import '../../core/network/connectivity_repository.dart';
import '../../core/sync/sync_models.dart';
import '../../features/expenses/domain/expense_models.dart';
import '../../features/expenses/services/expense_totals_calculator.dart';
import '../theme/ps_cores.dart';
import '../theme/ps_letra.dart';
import 'ps_componentes.dart';

class TenantContextBar extends StatelessWidget {
  const TenantContextBar({required this.session, super.key});

  final BootstrapSession session;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: ListTile(
        leading: const Icon(Icons.business_outlined),
        title: Text(session.activeTenant.displayName),
        subtitle: Text(
          '${roleLabel(session.user.tenantRole)} · ${session.user.email}',
        ),
        trailing: const Icon(Icons.verified_user_outlined),
      ),
    );
  }
}

class SyncStatusBanner extends StatelessWidget {
  const SyncStatusBanner({
    required this.status,
    required this.message,
    this.icon = Icons.sync_outlined,
    super.key,
  });

  final SyncStatus status;
  final String message;

  /// O ícone de sincronizar é o padrão. Um aviso que não fala de fila (por
  /// exemplo, "o aparelho não confirma…") passa o de informação.
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final color = _statusColor(status, context.psCores);
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: context.psCores.fundoDe(color),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: color, width: context.psCores.larguraBorda),
      ),
      child: Row(
        children: [
          Icon(icon, color: context.psCores.textoSobreFundoDe(color)),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(color: context.psCores.textoSobreFundoDe(color)),
            ),
          ),
        ],
      ),
    );
  }
}

/// Faixa de dados desatualizados (§7 do contrato): a tela mostra o que está no
/// aparelho, mas não conseguiu atualizar com o servidor. É o desenho do
/// [NetworkStatusBanner] no tom de atenção, com a ação de atualizar. Nasceu
/// para a seção "Vistorias" da execução do guincho (B-SAN3-14, opção A).
class StaleDataBanner extends StatelessWidget {
  const StaleDataBanner({
    required this.message,
    required this.onRefresh,
    this.refreshLabel = 'Atualizar',
    super.key,
  });

  final String message;

  /// Nulo desabilita "Atualizar" (por exemplo, sem conexão).
  final VoidCallback? onRefresh;
  final String refreshLabel;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12, 4, 4, 4),
      decoration: BoxDecoration(
        color: context.psCores.atencaoFundo,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: context.psCores.atencao),
      ),
      child: Row(
        children: [
          Icon(
            Icons.warning_amber_outlined,
            size: 18,
            color: context.psCores.textoSobreEstado(context.psCores.atencao),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontSize: PsLetra.corpo,
                height: 18 / 13,
                color: context.psCores.textoSobreEstado(
                  context.psCores.atencao,
                ),
              ),
            ),
          ),
          TextButton(
            onPressed: onRefresh,
            style: TextButton.styleFrom(
              minimumSize: const Size(64, 44),
              foregroundColor: context.psCores.textoSobreEstado(
                context.psCores.atencao,
              ),
            ),
            child: Text(refreshLabel),
          ),
        ],
      ),
    );
  }
}

class OperationalStatusChip extends StatelessWidget {
  const OperationalStatusChip({
    required this.label,
    required this.status,
    super.key,
  });

  final String label;
  final String status;

  @override
  Widget build(BuildContext context) {
    final color = switch (status) {
      'success' => context.psCores.sucesso,
      'warning' => context.psCores.atencao,
      'danger' => context.psCores.erro,
      'info' => context.psCores.informacao,
      'local' => context.psCores.noLocal,
      'purple' => context.psCores.pendente,
      _ => context.psCores.pendente,
    };

    return Chip(
      label: Text(label),
      side: BorderSide(color: color, width: context.psCores.larguraBorda),
      backgroundColor: context.psCores.fundoDe(color),
      labelStyle: TextStyle(
        color: context.psCores.textoSobreFundoDe(color),
        fontWeight: FontWeight.w800,
      ),
    );
  }
}

// Chave técnica de permissão (`recurso:acao`): nunca aparece no estado de acesso não permitido
// (B-SAN3-19b, item 48). A checagem roda só em debug e teste; o texto vem do chamador.
final _kChaveTecnica = RegExp(r'\b[a-z][a-z_]*:[a-z][a-z_]*\b');

class PermissionBlockedState extends StatelessWidget {
  const PermissionBlockedState({
    required this.title,
    required this.message,
    super.key,
  });

  final String title;
  final String message;

  @override
  Widget build(BuildContext context) {
    assert(!_kChaveTecnica.hasMatch('$title $message'));
    return EmptyState(icon: Icons.lock_outline, title: title, message: message);
  }
}

/// O vazio da tela inteira: o [PsEmptyState] do padrão, no centro. Rola quando
/// a letra grande não cabe na altura.
class EmptyState extends StatelessWidget {
  const EmptyState({
    required this.icon,
    required this.title,
    required this.message,
    this.action,
    super.key,
  });

  final IconData icon;
  final String title;
  final String message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: SingleChildScrollView(
        child: PsEmptyState(
          icon: icon,
          title: title,
          message: message,
          action: action,
        ),
      ),
    );
  }
}

class ErrorState extends StatelessWidget {
  const ErrorState({required this.message, this.onRetry, super.key});

  final String message;

  /// Lê de novo o que falhou; sem ele, não há o que repetir.
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final onRetry = this.onRetry;
    if (onRetry != null) {
      return Center(
        child: SingleChildScrollView(
          child: PsErrorState(message: message, onRetry: onRetry),
        ),
      );
    }
    return EmptyState(
      icon: Icons.error_outline,
      title: 'Não foi possível carregar',
      message: message,
    );
  }
}

class OfflineState extends StatelessWidget {
  const OfflineState({super.key});

  @override
  Widget build(BuildContext context) {
    return const EmptyState(
      icon: Icons.cloud_off_outlined,
      title: 'Modo offline',
      message:
          'Os dados locais continuam disponíveis e a fila será sincronizada depois.',
    );
  }
}

/// Inline banner showing network connectivity status.
/// Hidden when [status] is [NetworkStatus.online] or [NetworkStatus.unknown].
/// Pass the value of [networkStatusProvider] from the parent widget.
class NetworkStatusBanner extends StatelessWidget {
  const NetworkStatusBanner({
    required this.status,
    this.offlineMessage,
    super.key,
  });

  final NetworkStatus status;

  /// O texto da situação, sem conexão (o que acontece com o que a pessoa
  /// fizer). Com ele, o texto sai em [context.psCores.erro], 13 px, que
  /// passa no AA sobre o fundo da faixa; sem ele, a faixa é a de sempre.
  final String? offlineMessage;

  @override
  Widget build(BuildContext context) {
    final situation = status == NetworkStatus.offline && offlineMessage != null;
    final (Color color, IconData icon, String message) = switch (status) {
      NetworkStatus.offline => (
        context.psCores.erro,
        Icons.wifi_off_outlined,
        offlineMessage ??
            'Modo offline — alterações serão sincronizadas ao reconectar.',
      ),
      NetworkStatus.checking => (
        context.psCores.atencao,
        Icons.sync_outlined,
        'Verificando conexão...',
      ),
      NetworkStatus.online ||
      NetworkStatus.unknown => (context.psCores.semPintura, Icons.wifi, ''),
    };

    if (status == NetworkStatus.online || status == NetworkStatus.unknown) {
      return const SizedBox.shrink();
    }

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: context.psCores.fundoDe(color),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: color, width: context.psCores.larguraBorda),
      ),
      child: Row(
        crossAxisAlignment: situation
            ? CrossAxisAlignment.start
            : CrossAxisAlignment.center,
        children: [
          Padding(
            padding: EdgeInsets.only(top: situation ? 1 : 0),
            child: Icon(
              icon,
              color: context.psCores.textoSobreFundoDe(color),
              size: 18,
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: situation
                  ? TextStyle(
                      fontSize: PsLetra.rotulo,
                      height: 18 / 13,
                      color: context.psCores.textoSobreEstado(
                        context.psCores.erro,
                      ),
                    )
                  : TextStyle(color: context.psCores.textoSobreFundoDe(color)),
            ),
          ),
        ],
      ),
    );
  }
}

class PolicyViolationBanner extends StatelessWidget {
  const PolicyViolationBanner({required this.violations, super.key});

  final List<PolicyViolation> violations;

  @override
  Widget build(BuildContext context) {
    if (violations.isEmpty) {
      return const SizedBox.shrink();
    }

    return Card(
      color: context.psCores.erroFundo,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  Icons.policy_outlined,
                  color: context.psCores.textoSobreEstado(context.psCores.erro),
                ),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Conferir antes de enviar',
                    style: TextStyle(
                      fontWeight: FontWeight.w800,
                      color: context.psCores.textoSobreEstado(
                        context.psCores.erro,
                      ),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            for (final violation in violations)
              Text(
                '- ${_violationLabel(violation.code)}: ${violation.message}',
                style: TextStyle(
                  color: context.psCores.textoSobreEstado(context.psCores.erro),
                ),
              ),
          ],
        ),
      ),
    );
  }

  // Rótulo de negócio da regra, os mesmos rótulos do detalhe da prestação de contas
  // (`expense_report_detail_screen.dart`), aqui acentuados: o código da regra nunca
  // aparece na tela. O mapa do detalhe fica com a P-MOBILE-TITULOS-SEM-ACENTO.
  static String _violationLabel(String code) => switch (code) {
    'category_limit_exceeded' => 'Acima do limite',
    'receipt_required' => 'Recibo obrigatório',
    _ => 'Conferir antes de enviar',
  };
}

class ExpenseReportCard extends StatelessWidget {
  const ExpenseReportCard({
    required this.report,
    required this.totals,
    required this.onTap,
    super.key,
  });

  final ExpenseReport report;
  final ExpenseTotals totals;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: ListTile(
        onTap: onTap,
        leading: const Icon(Icons.receipt_long_outlined),
        title: Text(report.title),
        subtitle: Text(
          [
            'Total ${formatCurrency(totals.total)}',
            if (totals.kind == ExpenseSettlementKind.zero)
              settlementLabel(totals)
            else
              '${settlementLabel(totals)} ${formatCurrency(totals.difference)}',
          ].join(' · '),
        ),
        trailing: OperationalStatusChip(
          label: report.status.label,
          status: report.status.statusTone,
        ),
      ),
    );
  }
}

class ApprovalDecisionCard extends StatelessWidget {
  const ApprovalDecisionCard({
    required this.title,
    required this.message,
    super.key,
  });

  final String title;
  final String message;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: ListTile(
        leading: const Icon(Icons.rule_folder_outlined),
        title: Text(title),
        subtitle: Text(message),
        trailing: const OperationalStatusChip(
          label: 'Em breve',
          status: 'info',
        ),
      ),
    );
  }
}

Color _statusColor(SyncStatus status, PsCores c) {
  return switch (status) {
    SyncStatus.synced => c.sucesso,
    SyncStatus.failed => c.erro,
    SyncStatus.conflict => c.erro,
    SyncStatus.syncing => c.informacao,
    SyncStatus.pending => c.atencao,
    SyncStatus.local => c.pendente,
  };
}

String formatCurrency(double value) {
  return 'R\$ ${value.toStringAsFixed(2).replaceAll('.', ',')}';
}

/// Só o rótulo: quem o usa mostra o valor ao lado.
String settlementLabel(ExpenseTotals totals) {
  return switch (totals.kind) {
    ExpenseSettlementKind.receivable => 'A receber',
    ExpenseSettlementKind.refundable => 'A devolver',
    ExpenseSettlementKind.zero => 'Sem diferença',
  };
}

/// B-APP-TEMAS — o anel de foco de teclado dos controles próprios do app.
///
/// Desenha por fora do controle, com folga de 2 dp, um anel na cor de ação:
/// 3 dp no Alto contraste e 2 dp no Claro e no Escuro. Some quando o foco sai.
class PsFocusRing extends StatefulWidget {
  const PsFocusRing({required this.child, this.radius = 12, super.key});

  final Widget child;
  final double radius;

  @override
  State<PsFocusRing> createState() => _PsFocusRingState();
}

class _PsFocusRingState extends State<PsFocusRing> {
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Focus(
      skipTraversal: true,
      canRequestFocus: false,
      onFocusChange: (value) {
        if (value != _focused) setState(() => _focused = value);
      },
      child: CustomPaint(
        foregroundPainter: _focused
            ? PsFocusRingPainter(
                color: c.texto,
                width: c.altoContraste ? 3 : 2,
                radius: widget.radius,
              )
            : null,
        child: widget.child,
      ),
    );
  }
}

/// O pintor do anel de [PsFocusRing] (exposto para os testes medirem a
/// espessura e a folga).
class PsFocusRingPainter extends CustomPainter {
  const PsFocusRingPainter({
    required this.color,
    required this.width,
    required this.radius,
  });

  /// A folga entre o controle e o anel.
  static const double folga = 2;

  final Color color;
  final double width;
  final double radius;

  @override
  void paint(Canvas canvas, Size size) {
    final inflate = folga + width / 2;
    final rect = (Offset.zero & size).inflate(inflate);
    canvas.drawRRect(
      RRect.fromRectAndRadius(rect, Radius.circular(radius + inflate)),
      Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = width,
    );
  }

  @override
  bool shouldRepaint(covariant PsFocusRingPainter old) =>
      old.color != color || old.width != width || old.radius != radius;
}
