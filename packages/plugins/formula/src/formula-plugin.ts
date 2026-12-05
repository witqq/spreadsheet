// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

import type { SpreadsheetPlugin, PluginAPI, CellChangeEvent } from '@witqq/spreadsheet';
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
    this.reload();
  }

  destroy(): void {
    const bus=this.api?.engine.getEventBus();
    bus?.off('cellChange',this.change);
    bus?.off('commandUndo',this.reload);
    bus?.off('commandRedo',this.reload);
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
    if (!this.api) return;
    this.configure();
    const cells = Array.from(this.api.engine.getCellStore().entries(), ({row,col,data}) =>
      ({row,col,value:data.value,formula:data.formula}));
    if (this.bridge) {
      if (cells.length) this.receive(this.bridge.recalculateAll(cells));
    } else this.apply(this.calculator.recalculateAll(cells));
  };

  private change = (event: CellChangeEvent): void => {
    if (!this.api) return;
    this.configure();
    const row=this.api.engine.getDataView().getPhysicalRow(event.row), col=event.col, value=event.newValue;
    if (typeof value === 'string' && value.startsWith('=')) {
      if(this.bridge) this.receive(this.bridge.processFormula(row,col,value));
      else this.apply(this.calculator.processFormula(row,col,value));
    } else {
      const store=this.api.engine.getCellStore(), cell=store.get(row,col);
      if (cell?.formula) {
        const {formula:_formula,type:_type,...rest}=cell;
        store.set(row,col,rest);
      }
      if(this.bridge) this.receive(this.bridge.cellChanged(row,col,value));
      else this.apply(this.calculator.cellChanged(row,col,value));
    }
  };

  private receive(request: Promise<ComputeResult[]>): void {
    const current=this.bridge;
    request.then(results => {if(this.api && this.bridge===current)this.apply(results);}, () => {
      if (!this.api || this.bridge!==current) return;
      this.bridge=null;
      current?.destroy();
      this.reload();
    });
  }

  private apply(results: ComputeResult[]): void {
    const engine=this.api?.engine;
    if (!engine || !results.length) return;
    const store=engine.getCellStore();
    for (const {row,col,value,formula} of results)
      store.set(row,col,{...store.get(row,col),value,formula,type:'formula'});
    engine.getDirtyTracker()?.markDirty('cell-update');
    engine.requestRender();
  }
}
