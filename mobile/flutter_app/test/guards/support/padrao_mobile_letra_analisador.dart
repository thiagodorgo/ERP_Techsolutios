// Analyzer já integra as dependências transitivas do pacote.
// ignore_for_file: depend_on_referenced_packages

import 'package:analyzer/dart/ast/ast.dart';
import 'package:analyzer/dart/ast/visitor.dart';
import 'package:analyzer/dart/analysis/utilities.dart';
import 'package:analyzer/source/line_info.dart';

class OcorrenciaLetra {
  const OcorrenciaLetra(this.linha, this.categoria);

  final int linha;
  final String categoria;
}

List<OcorrenciaLetra> analisarLetra(String fonte) {
  final resultado = parseString(content: fonte, throwIfDiagnostics: false);
  final visitante = _VisitanteLetra(resultado.lineInfo);
  resultado.unit.accept(visitante);
  return visitante.ocorrencias;
}

class _VisitanteLetra extends RecursiveAstVisitor<void> {
  _VisitanteLetra(this.linhas);

  final LineInfo linhas;
  final ocorrencias = <OcorrenciaLetra>[];
  static const degraus = {
    'tituloTela',
    'tituloCartao',
    'corpo',
    'rotulo',
    'legenda',
  };

  void _declaracao(String? nome, int offset) {
    if (nome != null &&
        (nome.contains('fontSize') || nome.contains('FontSize'))) {
      ocorrencias.add(
        OcorrenciaLetra(linhas.getLocation(offset).lineNumber, 'L2'),
      );
    }
  }

  @override
  void visitNamedExpression(NamedExpression node) {
    if (node.parent is ArgumentList && node.name.label.name == 'fontSize') {
      final valor = node.expression;
      if (valor is! PrefixedIdentifier ||
          valor.prefix.name != 'PsLetra' ||
          !degraus.contains(valor.identifier.name)) {
        ocorrencias.add(
          OcorrenciaLetra(linhas.getLocation(node.offset).lineNumber, 'L1'),
        );
      }
    }
    super.visitNamedExpression(node);
  }

  @override
  void visitDeclaredVariablePattern(DeclaredVariablePattern node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitDeclaredVariablePattern(node);
  }

  @override
  void visitVariableDeclaration(VariableDeclaration node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitVariableDeclaration(node);
  }

  @override
  void visitSimpleFormalParameter(SimpleFormalParameter node) {
    _declaracao(node.name?.lexeme, node.name?.offset ?? node.offset);
    super.visitSimpleFormalParameter(node);
  }

  @override
  void visitFieldFormalParameter(FieldFormalParameter node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitFieldFormalParameter(node);
  }

  @override
  void visitSuperFormalParameter(SuperFormalParameter node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitSuperFormalParameter(node);
  }

  @override
  void visitFunctionTypedFormalParameter(FunctionTypedFormalParameter node) {
    _declaracao(node.name.lexeme, node.name.offset);
    super.visitFunctionTypedFormalParameter(node);
  }
}
