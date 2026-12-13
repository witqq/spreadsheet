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
import { formulaBody, literalCellText, tokenize } from './tokenizer';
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
  private requiresRegistration = false;
  private requiresFullCalculation = false;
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
    try {
      this.graph.removeDependencies(key,context.budget);
      ast = parse(tokenize(formulaBody(source),context.budget,context.numericReferences === 'arithmetic'),context.budget);
      const deps = extractDependencies(ast,context);
      if (!this.graph.setDependencies(key,deps,context.budget)) {
        this.requiresRegistration = true;
        ast = { type: 'Error', error: new FormulaError(FormulaErrorType.REF, 'Circular reference') };
      }
    } catch (error) {
      if (error instanceof FormulaError && error.type === FormulaErrorType.NUM) this.requiresRegistration = true;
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
    if (this.requiresRegistration) return this.rebuildWith(key, formula, context);
    this.register(key,formula,context);
    return this.calculate([key],true,context);
  }

  cellChanged(row: number, col: number, value: unknown): ComputeResult[] {
    const key = cellKey(row,col), context = this.context();
    const text = literalCellText(value);
    if (this.requiresRegistration) return this.rebuildWith(key, text ?? value, context, false);
    this.formulas.delete(key);
    this.dependencyDepth.delete(key);
    this.cellValues.set(key,text ?? value);
    try {
      this.graph.removeDependencies(key,context.budget);
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      this.requiresRegistration = true;
      return this.invalidate(error);
    }
    return this.calculate([key],false,context);
  }

  recalculateAll(cells: Array<{row:number;col:number;value:unknown;formula?:string}>): ComputeResult[] {
    this.reset();
    const context = this.context();
    for (const cell of cells) {
      const key = cellKey(cell.row,cell.col);
      this.cellValues.set(key,cell.formula ? cell.value : literalCellText(cell.value) ?? cell.value);
      // Recalculation receives both the authored source and the last computed
      // result. A text result can itself start with a formula marker.
      const source = cell.formula ?? (typeof cell.value === 'string' && cell.value.startsWith('=') ? cell.value : undefined);
      if (source) this.register(key,source,context);
    }
    return this.calculate(this.formulas.keys(),true,context);
  }

  reset(): void {
    this.requiresFullCalculation = false;
    this.requiresRegistration = false;
    this.graph.clear();
    this.cellValues.clear();
    this.dependencyDepth.clear();
    this.formulas.clear();
  }

  private calculate(keys: Iterable<string>, includeChanged: boolean, context: Pass): ComputeResult[] {
    let order: string[];
    try {
      order = this.graph.getRecalcOrder(this.requiresFullCalculation ? this.formulas.keys() : keys,
        this.requiresFullCalculation || includeChanged, context.budget);
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      // Planning stopped before the complete affected set was known. Invalidate cached
      // formula outputs without traversing further edges or reading referenced cells.
      return this.invalidate(error);
    }
    this.requiresFullCalculation = false;
    return order.map(key => this.result(key,context));
  }

  private invalidate(error: FormulaError): ComputeResult[] {
    this.requiresFullCalculation = true;
    return Array.from(this.formulas, ([key, entry]) => {
      this.cellValues.set(key,error);
      return {...parseCellKey(key), formula:entry.source, value:error.type,
        error:{type:error.type,message:error.message}};
    });
  }

  /** Re-register sources after a rejected edge or a cycle. Literal cells need no graph traversal. */
  private rebuildWith(key: string, value: unknown, context: Pass, isFormula = true): ComputeResult[] {
    this.cellValues.set(key, value);
    const newSource = isFormula && typeof value === 'string' ? value : undefined;
    if (newSource === undefined) this.formulas.delete(key);
    this.dependencyDepth.delete(key);
    try {
      context.budget.spend(this.formulas.size);
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      if (newSource !== undefined) this.formulas.set(key,{source:newSource,ast:{type:'Error',error}});
      return this.invalidate(error);
    }
    this.graph.clear();
    this.requiresRegistration = false;
    for (const [address, entry] of this.formulas)
      if (address !== key) this.register(address,entry.source,context);
    if (newSource !== undefined) this.register(key,newSource,context);
    return this.calculate(this.formulas.keys(),true,context);
  }
}
