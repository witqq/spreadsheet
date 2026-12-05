// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * FormulaComputeEngine — self-contained formula evaluation engine.
 *
 * Used inside the Web Worker for off-main-thread formula evaluation.
 * Also used directly for synchronous fallback mode.
 * Maintains its own cell data store and dependency graph.
 */

import { DependencyGraph, cellKey, parseCellKey, extractDependencies } from './dependency-graph';
import { tokenize } from './tokenizer';
import { parse, type ASTNode } from './parser';
import { evaluate } from './evaluator';
import { FormulaError, FormulaErrorType } from './types';
import { FormulaBudget, type FormulaEvaluationOptions, type FormulaLimits } from './budget';

/** Result of formula computation. */
export interface ComputeResult {
  row: number;
  col: number;
  value: string | number | boolean;
  formula: string;
  error?: { type: FormulaErrorType; message: string };
}

// ---- Worker message types (shared between Worker and bridge) ----

export type WorkerRequest =
  | { type: 'configure'; settings: FormulaCalculationSettings }
  | { type: 'setCellValue'; row: number; col: number; value: unknown }
  | { type: 'processFormula'; id: number; row: number; col: number; formula: string }
  | { type: 'cellChanged'; id: number; row: number; col: number; value: unknown }
  | {
      type: 'recalculateAll';
      id: number;
      cells: Array<{ row: number; col: number; value: unknown; formula?: string }>;
    };

export type WorkerResponse =
  | { type: 'ready' }
  | { type: 'results'; id: number; results: ComputeResult[] }
  | { type: 'error'; id: number; error: string };

// ---- Compute Engine ----

export interface FormulaCalculationSettings {
  limits?: Partial<FormulaLimits>;
  numericReferences?: FormulaEvaluationOptions['numericReferences'];
  bounds?: { rows: number; columns: number };
}
type Pass = FormulaEvaluationOptions & { budget: FormulaBudget; evaluated: Set<string> };

export class FormulaComputeEngine {
  readonly graph = new DependencyGraph();
  private cellValues = new Map<string, unknown>();
  private dependencyDepth = new Map<string, number>();
  private hasCircularFormula = false;
  private formulas = new Map<string, { source: string; ast: ASTNode }>();

  constructor(
    private readonly settings: FormulaCalculationSettings = {},
    private readonly readCell?: (row: number, col: number) => unknown,
    private readonly resolveReference?: (row: number, col: number, value: unknown, isFormula: boolean) => unknown,
  ) {}

  setCellValue(row: number, col: number, value: unknown): void {
    this.cellValues.set(cellKey(row, col), value);
  }

  configure(settings: FormulaCalculationSettings): void { Object.assign(this.settings,settings); }

  private context(): Pass {
    return { ...this.settings, budget: new FormulaBudget(this.settings.limits), evaluated: new Set() };
  }

  private register(key: string, source: string, context: FormulaEvaluationOptions & { budget: FormulaBudget }): void {
    let ast: ASTNode;
    this.graph.removeDependencies(key);
    try {
      ast = parse(tokenize(source.slice(1),context.budget,context.numericReferences === 'arithmetic'),context.budget);
      const deps = extractDependencies(ast,context);
      if (!this.graph.setDependencies(key,deps,context.budget)) {
        this.hasCircularFormula = true;
        ast = { type: 'Error', error: new FormulaError(FormulaErrorType.REF, 'Circular reference') };
      }
    } catch (error) {
      ast = { type:'Error', error: error instanceof FormulaError ? error : new FormulaError(FormulaErrorType.VALUE,String(error)) };
    }
    this.formulas.set(key,{source,ast});
  }

  private result(key: string, context: Pass): ComputeResult {
    const {source,ast} = this.formulas.get(key)!;
    let depth = 0;
    const value = evaluate(ast, { getCellValue:(row,col) => {
      const target = cellKey(row,col);
      depth = Math.max(depth, 1 + (this.dependencyDepth.get(target) ?? 0));
      if (depth > context.budget.limits.maxDependencyDepth)
        throw new FormulaError(FormulaErrorType.NUM, 'Formula dependency depth limit exceeded');
      const computed = this.cellValues.get(target);
      const observed = this.readCell && !context.evaluated.has(target) ? this.readCell(row,col) : computed;
      const raw = computed instanceof FormulaError && observed === computed.type ? computed : observed;
      return this.resolveReference ? this.resolveReference(row,col,raw,this.formulas.has(target)) : raw;
    } },context);
    this.cellValues.set(key,value);
    this.dependencyDepth.set(key, depth);
    context.evaluated.add(key);
    return {...parseCellKey(key),value:value instanceof FormulaError ? value.toString() : value,formula:source,
      ...(value instanceof FormulaError ? {error:{type:value.type,message:value.message}} : {})};
  }

  processFormula(row: number, col: number, formula: string): ComputeResult[] {
    const key = cellKey(row,col), context = this.context();
    if (this.hasCircularFormula) return this.rebuildWith(key, formula);
    this.register(key,formula,context);
    return [this.result(key,context), ...this.cascade(key,context)];
  }

  cellChanged(row: number, col: number, value: unknown): ComputeResult[] {
    const key = cellKey(row,col);
    if (this.hasCircularFormula && this.formulas.has(key)) return this.rebuildWith(key, value);
    this.formulas.delete(key);
    this.dependencyDepth.delete(key);
    this.graph.removeDependencies(key);
    this.cellValues.set(key,value);
    return this.cascade(key,this.context());
  }

  recalculateAll(cells: Array<{row:number;col:number;value:unknown;formula?:string}>): ComputeResult[] {
    this.reset();
    const context = this.context();
    for (const cell of cells) {
      const key = cellKey(cell.row,cell.col);
      this.cellValues.set(key,cell.value);
      const source = typeof cell.value === 'string' && cell.value.startsWith('=') ? cell.value : cell.formula;
      if (source) this.register(key,source,context);
    }
    const keys = Array.from(this.formulas.keys());
    return this.graph.getRecalcOrder(keys,true).map(key=>this.result(key,context));
  }

  reset(): void {
    this.hasCircularFormula = false;
    this.graph.clear();
    this.cellValues.clear();
    this.dependencyDepth.clear();
    this.formulas.clear();
  }

  private cascade(key: string, context: Pass): ComputeResult[] {
    return this.graph.getRecalcOrder([key]).map(formula => this.result(formula,context));
  }

  /** Re-register rejected edges when a structural formula change may break a cycle. */
  private rebuildWith(key: string, value: unknown): ComputeResult[] {
    this.cellValues.set(key, value);
    const cells = Array.from(this.cellValues, ([address, current]) => ({
      ...parseCellKey(address),
      value: address === key ? value : this.formulas.get(address)?.source ?? current,
    }));
    return this.recalculateAll(cells);
  }
}
