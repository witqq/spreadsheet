// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

import type { SpreadsheetPlugin, PluginAPI, CellChangeEvent } from '@witqq/spreadsheet';
import { BatchCellEditCommand, cellInput } from '@witqq/spreadsheet';
import { literalCellText } from './tokenizer';
import { FormulaWorkerBridge } from './formula-worker-bridge';
import { FormulaComputeEngine, type ComputeResult, type FormulaCalculationSettings } from './formula-compute-engine';
import type { FormulaLimits } from './budget';

export const FORMULA_PLUGIN_NAME = 'formula';

export interface FormulaPluginOptions {
  worker?: Worker;
  syncOnly?: boolean;
  limits?: Partial<FormulaLimits>;
  numericReferences?: FormulaCalculationSettings['numericReferences'];
  boundToSheet?: boolean;
  /** A host-specific reference policy runs on the main thread. */
  resolveReference?: (row: number, col: number, value: unknown, isFormula: boolean) => unknown;
}

/** Synchronizes the grid with the same bounded calculator used in the worker. */
export class FormulaPlugin implements SpreadsheetPlugin {
  readonly name = FORMULA_PLUGIN_NAME;
  readonly version = '1.0.0';
  private api?: PluginAPI;
  private bridge: FormulaWorkerBridge | null = null;
  private settings: FormulaCalculationSettings = {};
  private calculator = new FormulaComputeEngine();
  private unsubscribeBatch?: () => void;
  private generation = 0;

  constructor(private readonly options: FormulaPluginOptions = {}) {}

  install(api: PluginAPI): void {
    this.api = api;
    this.settings = { limits:this.options.limits, numericReferences:this.options.numericReferences };
    this.calculator = new FormulaComputeEngine(this.settings, (r,c) => api.engine.getCellStore().get(r,c)?.value,
      this.options.resolveReference);
    if (!this.options.syncOnly && !this.options.resolveReference && this.options.worker)
      this.bridge = new FormulaWorkerBridge(this.options.worker);
    const bus = api.engine.getEventBus();
    bus.on('cellChange',this.change);
    bus.on('commandUndo',this.reload);
    bus.on('commandRedo',this.reload);
    // Paste and autofill update a complete range without a cellChange event.
    this.unsubscribeBatch = api.engine.getCommandManager().subscribe((command,direction) => {
      if (direction === 'execute' && 'kind' in command && command.kind === BatchCellEditCommand.kind)
        this.reload();
    });
    this.reload();
  }

  destroy(): void {
    const bus=this.api?.engine.getEventBus();
    bus?.off('cellChange',this.change);
    bus?.off('commandUndo',this.reload);
    bus?.off('commandRedo',this.reload);
    this.unsubscribeBatch?.();
    this.unsubscribeBatch = undefined;
    this.api=undefined;
    this.bridge?.destroy();
    this.bridge=null;
    this.calculator.reset();
  }

  isUsingWorker(): boolean { return !!this.bridge; }
  getDependencyGraph() { return this.calculator.graph; }

  private configure(): void {
    if (this.api && this.options.boundToSheet)
      this.settings.bounds={rows:this.api.engine.getRowCount(),columns:this.api.engine.getConfig().columns.length};
    if (this.settings.bounds || this.settings.limits || this.settings.numericReferences)
      this.bridge?.configure(this.settings);
  }

  private reload = (): void => {
    void this.recalculate();
  };

  /** Rebuild dependencies after a bulk replacement. Await worker results before export. */
  recalculate(): Promise<void> | void {
    if (!this.api) return;
    this.generation++;
    this.configure();
    const store = this.api.engine.getCellStore();
    const cells = Array.from(store.entries(), ({row,col,data}) => {
      const value = data.literalSource ?? data.value;
      if (!data.formula && !data.literalSource) this.displayLiteral(row,col,value);
      return {row,col,value,formula:data.formula};
    });
    if (this.bridge) return this.receive(this.bridge.recalculateAll(cells));
    this.apply(this.calculator.recalculateAll(cells));
  }

  private displayLiteral(row: number, col: number, source: unknown): void {
    if (!this.api || typeof source !== 'string') return;
    const store = this.api.engine.getCellStore();
    if (literalCellText(source) !== undefined && store.get(row,col)?.literalSource !== source)
      store.setInput(row,col,source);
  }

  private change = (event: CellChangeEvent): void => {
    if (!this.api) return;
    this.configure();
    const row=this.api.engine.getDataView().getPhysicalRow(event.row), col=event.col, value=event.newValue;
    if (typeof value === 'string' && value.startsWith('=')) {
      if(this.bridge) this.receive(this.bridge.processFormula(row,col,value));
      else this.apply(this.calculator.processFormula(row,col,value));
    } else {
      const store=this.api.engine.getCellStore(), cell=store.get(row,col);
      if (cell?.formula || cell?.literalSource !== undefined && cell.literalSource !== value)
        store.setInput(row,col,value);
      else this.displayLiteral(row,col,value);
      if(this.bridge) this.receive(this.bridge.cellChanged(row,col,value));
      else this.apply(this.calculator.cellChanged(row,col,value));
    }
  };

  private receive(request: Promise<ComputeResult[]>): Promise<void> {
    const current=this.bridge, generation=this.generation;
    return request.then(results => {
      if(this.api && this.bridge===current && this.generation===generation)this.apply(results);
    }, () => {
      if (!this.api || this.bridge!==current || this.generation!==generation) return;
      this.bridge=null;
      current?.destroy();
      this.reload();
    });
  }

  private apply(results: ComputeResult[]): void {
    const engine=this.api?.engine;
    if (!engine || !results.length) return;
    const store=engine.getCellStore();
    for (const {row,col,value,formula} of results) {
      const current = store.get(row,col);
      // Partial replies contain only dependents. Keep unrelated results of
      // an earlier recalculation, but never restore a replaced source.
      if (this.bridge && cellInput(current) !== formula) continue;
      store.set(row,col,{...current,value,formula,literalSource:undefined,type:'formula'});
    }
    engine.getDirtyTracker()?.markDirty('cell-update');
    engine.requestRender();
  }
}
