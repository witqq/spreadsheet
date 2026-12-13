// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * Dependency Graph — tracks cell-to-cell dependencies for formula recalculation.
 *
 * Provides topological sort for recalculation order and circular reference detection.
 * Cells are identified by "row:col" string keys.
 */

import { type ASTNode } from './parser';
import { checkAddress, FormulaBudget, visitRange, type FormulaEvaluationOptions } from './budget';
import { FormulaError, FormulaErrorType } from './types';

/** Create a canonical key for a cell position. */
export function cellKey(row: number, col: number): string {
  return `${row}:${col}`;
}

/** Parse a cell key back to row/col. */
export function parseCellKey(key: string): { row: number; col: number } {
  const [r, c] = key.split(':');
  return { row: parseInt(r, 10), col: parseInt(c, 10) };
}

/**
 * Extract all cell references from an AST node (for dependency tracking).
 * Returns an array of cell keys that the formula depends on.
 */
export function extractDependencies(node: ASTNode, options: FormulaEvaluationOptions = {}): string[] {
  const deps: string[] = [];
  const budget = options.budget ?? new FormulaBudget();

  function walk(n: ASTNode): void {
    budget.nested(() => visit(n));
  }
  function visit(n: ASTNode): void {
    switch (n.type) {
      case 'CellRef':
        checkAddress(n.row, n.col, options.bounds);
        budget.reference(1);
        deps.push(cellKey(n.row, n.col));
        break;

      case 'Range': {
        visitRange(n, budget, options.bounds, (row,col) => deps.push(cellKey(row,col)));
        break;
      }

      case 'BinaryOp':
        walk(n.left);
        walk(n.right);
        break;

      case 'UnaryOp':
        walk(n.operand);
        break;

      case 'Percent':
        walk(n.operand);
        break;

      case 'FunctionCall':
        for (const arg of n.args) {
          walk(arg);
        }
        break;

      // Leaf nodes with no dependencies
      case 'Number':
      case 'String':
      case 'Boolean':
      case 'Error':
        break;
    }
  }

  walk(node);
  return deps;
}

export class DependencyGraph {
  private edgeCount = 0;
  constructor(private readonly maxEdges = 1000000) {}
  /** cell → set of cells it depends on (its formula references) */
  private readonly dependsOn = new Map<string, Set<string>>();

  /** cell → set of cells that depend on it (reverse index) */
  private readonly dependedBy = new Map<string, Set<string>>();

  /**
   * Set the dependencies for a formula cell.
   * Replaces any previous dependencies for this cell.
   * Returns true if no circular reference detected, false if circular.
   */
  setDependencies(cell: string, deps: string[], budget = new FormulaBudget()): boolean {
    budget.spend(deps.length);
    const depSet = new Set(deps);
    const nextCount = this.edgeCount - (this.dependsOn.get(cell)?.size ?? 0) + depSet.size;
    if (nextCount > this.maxEdges) throw new FormulaError(FormulaErrorType.NUM, 'Dependency graph limit exceeded');
    // Check for circular reference before committing
    if (this.wouldCreateCycle(cell, depSet, budget)) {
      return false;
    }

    // Remove old dependencies
    this.removeDependencies(cell,budget);

    // Set new dependencies
    this.edgeCount = nextCount;
    this.dependsOn.set(cell, depSet);

    // Update reverse index
    for (const dep of depSet) {
      let set = this.dependedBy.get(dep);
      if (!set) {
        set = new Set();
        this.dependedBy.set(dep, set);
      }
      set.add(cell);
    }

    return true;
  }

  /** Remove all dependencies for a cell (e.g., when formula is deleted). */
  removeDependencies(cell: string, budget?: FormulaBudget): void {
    const oldDeps = this.dependsOn.get(cell);
    if (oldDeps) {
      budget?.spend(oldDeps.size);
      this.edgeCount -= oldDeps.size;
      for (const dep of oldDeps) {
        const set = this.dependedBy.get(dep);
        if (set) {
          set.delete(cell);
          if (set.size === 0) {
            this.dependedBy.delete(dep);
          }
        }
      }
      this.dependsOn.delete(cell);
    }
  }

  /**
   * Get all cells that need recalculation when the given cells change,
   * in correct topological order (dependencies first).
   */
  getRecalcOrder(changedCells: Iterable<string>, includeChanged = false, budget = new FormulaBudget()): string[] {
    // Collect all affected cells (transitive dependents)
    const affected = new Set<string>();
    const queue: string[] = [];
    for (const cell of changedCells) {
      budget.spend();
      queue.push(cell);
      if (includeChanged) affected.add(cell);
    }

    while (queue.length > 0) {
      budget.spend();
      const cell = queue.pop()!;
      const dependents = this.dependedBy.get(cell);
      if (dependents) {
        budget.spend(dependents.size);
        for (const dep of dependents) {
          if (!affected.has(dep)) {
            affected.add(dep);
            queue.push(dep);
          }
        }
      }
    }

    if (affected.size === 0) return [];

    // Topological sort using Kahn's algorithm
    // Build in-degree count for affected cells only
    const inDegree = new Map<string, number>();
    budget.spend(affected.size * 3);
    for (const cell of affected) {
      inDegree.set(cell, 0);
    }

    for (const cell of affected) {
      const deps = this.dependsOn.get(cell);
      if (deps) {
        budget.spend(deps.size);
        for (const dep of deps) {
          if (affected.has(dep)) {
            inDegree.set(cell, (inDegree.get(cell) ?? 0) + 1);
          }
        }
      }
    }

    // Start with cells that have no affected dependencies
    const ready: string[] = [];
    for (const [cell, degree] of inDegree) {
      if (degree === 0) ready.push(cell);
    }

    const order: string[] = [];
    while (ready.length > 0) {
      budget.spend();
      const cell = ready.pop()!;
      order.push(cell);

      const dependents = this.dependedBy.get(cell);
      if (dependents) {
        budget.spend(dependents.size);
        for (const dep of dependents) {
          if (affected.has(dep)) {
            const newDegree = (inDegree.get(dep) ?? 0) - 1;
            inDegree.set(dep, newDegree);
            if (newDegree === 0) ready.push(dep);
          }
        }
      }
    }

    return order;
  }

  /** Get direct dependents of a cell (cells whose formulas reference this cell). */
  getDirectDependents(cell: string): string[] {
    const set = this.dependedBy.get(cell);
    return set ? [...set] : [];
  }

  /** Get direct dependencies of a cell (cells referenced by this cell's formula). */
  getDirectDependencies(cell: string): string[] {
    const set = this.dependsOn.get(cell);
    return set ? [...set] : [];
  }

  /** Check if a cell has any dependents. */
  hasDependents(cell: string): boolean {
    const set = this.dependedBy.get(cell);
    return set !== undefined && set.size > 0;
  }

  /** Clear all tracking data. */
  clear(): void {
    this.edgeCount = 0;
    this.dependsOn.clear();
    this.dependedBy.clear();
  }

  /**
   * Check if setting these dependencies for cell would create a cycle.
   * Uses DFS from each dependency back through the graph.
   */
  private wouldCreateCycle(cell: string, deps: Set<string>, budget: FormulaBudget): boolean {
    // If cell depends on itself directly
    if (deps.has(cell)) return true;

    const seen = new Set<string>();
    const pending = Array.from(deps);
    while (pending.length) {
      budget.spend();
      const current = pending.pop()!;
      if (current === cell) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const dep of this.dependsOn.get(current) ?? []) {
        budget.spend();
        pending.push(dep);
      }
    }

    return false;
  }
}
