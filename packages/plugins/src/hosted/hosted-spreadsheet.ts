// SPDX-License-Identifier: BUSL-1.1
import { BatchCellEditCommand, CellEditCommand, ResizeColumnCommand, SpreadsheetEngine, cellInput, lightTheme, enLocale } from '@witqq/spreadsheet';
import type { CellValue, Command, ContextMenuItem, Selection } from '@witqq/spreadsheet';
import { ConditionalFormattingPlugin } from '../../conditional-format/src/index';
import { createContextMenuPlugin } from '../../context-menu/src/index';
import { DecoratorsPlugin } from '../../decorators/src/index';
import { ExcelPlugin, readExcelSheet } from '../../excel/src/excel-plugin';
import { FormulaPlugin } from '../../formula/src/index';
import { parseCellKey } from '../../formula/src/dependency-graph';
import { parseFormulaNumber } from '../../formula/src/tokenizer';
import { ProgressiveLoaderPlugin } from '../../progressive-loader/src/index';
import { RemoteCursorLayer } from '../collaboration/cursor-layer';
import { checkPresentation, columnWidth, prepareDecorators, prepareSnapshot } from './prepare-snapshot';
import { viewChange, type ViewChange } from './view-change';
import type {
  HostedSpreadsheetOptions,
  HostedSpreadsheetUpdate,
  SpreadsheetAddress,
  SpreadsheetCommand,
  SpreadsheetDraft,
  SpreadsheetPresence,
  SpreadsheetRange,
  SpreadsheetSnapshot,
  SpreadsheetViewSettings,
} from './types';

function sourceText(value: CellValue): string {
  return value instanceof Date ? value.toISOString() : String(value ?? '');
}

function documentId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

function filterValue(value: CellValue | undefined) {
  return value instanceof Date ? value.toISOString() : value;
}

function engineValue(text: string | undefined): CellValue {
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && String(n) === text ? n : text;
}

// Swift dictionaries and JS objects can encode identical settings in a
// different key order. Preserve array order, including sort priorities.
function viewPayload(view: SpreadsheetViewSettings): string {
  return JSON.stringify(view, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const record = value as Record<string,unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key=>[key,record[key]]));
  });
}

interface StableSelection {
  type: Selection['type'];
  active?: SpreadsheetAddress;
  anchor?: SpreadsheetAddress;
  ranges: SpreadsheetRange[];
}

// Sort only the resolved positions. Hidden or deleted records leave holes,
// which must not be filled by extending a rectangle between two endpoints.
function runs(ids: readonly string[], index: (id:string)=>number|undefined) {
  const positions = new Set<number>();
  for (const id of ids) {
    const position = index(id);
    if (position !== undefined) positions.add(position);
  }
  const result: {start:number;end:number}[] = [];
  for (const position of [...positions].sort((a,b)=>a-b)) {
    const last = result.at(-1);
    if (last && last.end + 1 === position) last.end = position;
    else result.push({start:position,end:position});
  }
  return result;
}

interface Interaction extends StableSelection {
  draft?: SpreadsheetDraft;
  caret?: { start:number; end:number; direction:'forward'|'backward'|'none' };
  scroll: { x: number; y: number };
  focused: boolean;
}

interface CellWrite {
  batchId: string;
  key: string;
  rowId: string;
  columnId: string;
  value: string;
  before: CellValue;
  confirmed: string;
}

interface ResizeMove {
  grid: SpreadsheetEngine;
  columnId: string;
  entry: ResizeColumnCommand;
  direction: 'execute'|'undo'|'redo';
}

interface ViewIntent {
  apply: ViewChange;
  base: SpreadsheetViewSettings;
  resize?: ResizeMove;
}

interface WriteBatch {
  grid: SpreadsheetEngine;
  entry?: Command;
  direction: 'execute'|'undo'|'redo';
  edits: CellWrite[];
  rebuild: boolean;
}


/** A grid whose application owns persistent content, identity and transport. */
export class HostedSpreadsheet {
  private grid!: SpreadsheetEngine;
  private snapshot!: SpreadsheetSnapshot;
  private rowIndices = new Map<string, number>();
  private columnIndices = new Map<string, number>();
  private cursorLayer = new RemoteCursorLayer();
  private cursors: readonly SpreadsheetPresence[] = [];
  private excel = new ExcelPlugin();
  private loading = false;
  private applying = false;
  private disposed = false;
  private readonly pending = new Map<string, SpreadsheetCommand>();
  private readonly scheduled = new Set<string>();
  private readonly inFlight = new Set<string>();
  private readonly deliveries = new Set<Promise<boolean>>();
  private readonly batches = new Map<string,WriteBatch>();
  private readonly optimisticCells = new Map<string, CellWrite[]>();
  // A row may not exist in the engine yet when its command settles.
  private readonly settledDuringLoad = new Map<string,CellValue>();
  private cellDelivery?: Promise<boolean>;
  // The host persists complete views. Only materialize a dependent command
  // after its predecessor settles, so a failed sort cannot hitch a ride on a filter.
  private readonly viewChanges: ViewIntent[] = [];
  private readonly viewIntents = new WeakMap<SpreadsheetCommand,ViewIntent>();
  private viewDelivery?: string;
  private acceptedView?: SpreadsheetViewSettings;
  private readonly failed = new Map<string,{entry:Command;direction:'undo'|'redo'}|undefined>();
  private readonly localRows = new Set<string>();
  private selection?: StableSelection;
  private view: SpreadsheetViewSettings = {};
  private generation = 0;
  private restoring?: Interaction;
  private draftAddress?: SpreadsheetAddress;
  private prepared!: ReturnType<typeof prepareSnapshot>;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: HostedSpreadsheetOptions,
  ) {
    this.options = { ...options };
    this.applyProjection(options);
    container.addEventListener('input', this.input);
  }

  private input = () => {
    const editor = this.grid.getInlineEditor();
    if (!editor?.isEditing || editor.draftText === undefined) return;
    const address = this.draftAddress;
    if (address) this.options.onDraftChange?.({ ...address, value: editor.draftText,
      originalValue:sourceText(editor.input!.originalValue) });
  };

  get engine(): SpreadsheetEngine {
    return this.grid;
  }
  get isLoading(): boolean {
    return this.loading;
  }
  /** Includes unsent and failed deliveries until the host accepts them. */
  get pendingCommands(): ReadonlyMap<string, SpreadsheetCommand> {
    return this.pending;
  }

  private address(row: number, col: number): SpreadsheetAddress | undefined {
    const rowId = this.snapshot.rows[row]?.id;
    const columnId = this.snapshot.columns[col]?.id;
    return rowId && columnId ? { rowId, columnId } : undefined;
  }

  private logicalAddress(row: number, col: number): SpreadsheetAddress | undefined {
    return this.address(this.grid.getDataView().getPhysicalRow(row), col);
  }

  private location(address: SpreadsheetAddress) {
    const physical = this.rowIndices.get(address.rowId);
    const col = this.columnIndices.get(address.columnId);
    if (physical === undefined || col === undefined) return;
    const row = this.grid.getDataView().getLogicalRow(physical);
    if (row !== undefined) return { row, col };
  }

  private send(command: SpreadsheetCommand, historyEntry?: Command, direction?: 'execute'|'undo'|'redo'): void {
    // View gestures were admitted before the reload. Their delivery depends
    // on the writer's previous answer, not on completion of canvas painting.
    if (!this.options.editable || this.disposed || (command.type !== 'setView' && (this.applying || this.loading))) return;
    // Finish the engine's gesture before a synchronous host can apply its acknowledgement.
    const id = documentId();
    this.pending.set(id, command);
    if (command.type === 'setCells') this.startBatch(id,command,historyEntry,direction);
    if (command.type === 'setView') {
      this.viewDelivery = id;
      this.viewIntents.set(command,this.viewChanges[0]);
    }
    this.schedule(id);
    this.options.onPending?.(command, id);
  }

  private schedule(id: string): Promise<boolean> {
    this.scheduled.add(id);
    const cells = this.pending.get(id)?.type === 'setCells';
    const previous = cells ? this.cellDelivery : undefined;
    const request = this.trackDelivery((previous ?? Promise.resolve()).then(()=>this.deliver(id)));
    if (cells) {
      this.cellDelivery = request;
      const done = () => { if (this.cellDelivery === request) this.cellDelivery = undefined; };
      request.then(done,done);
    }
    return request;
  }

  private trackDelivery(request: Promise<boolean>): Promise<boolean> {
    this.deliveries.add(request);
    const done = () => this.deliveries.delete(request);
    request.then(done,done);
    return request;
  }

  /** Wait until all scheduled writes and dependent gestures have settled. */
  async flush(): Promise<void> {
    while (this.deliveries.size) await Promise.all([...this.deliveries]);
    if (this.pending.size) throw new Error('Pending spreadsheet commands require acknowledgement');
  }

  retryCommand(id: string): Promise<boolean> {
    if (!this.pending.has(id) || this.scheduled.has(id) || this.inFlight.has(id) || this.disposed || !this.options.editable)
      return Promise.resolve(false);
    const command = this.pending.get(id)!;
    // A retry needs a fresh undo basis. Before onReady the physical row
    // may not exist yet, even if its ID is already present in the snapshot.
    if (command.type === 'setCells' && this.loading) return Promise.resolve(false);
    const failed = this.failed.get(id);
    if (command.type === 'setView') {
      if (this.viewDelivery) return Promise.resolve(false);
      const base = this.confirmedView;
      const change = this.viewIntents.get(command);
      // Reusing an operation ID requires exactly the original payload. A
      // newer setting owned by another user must survive this retry too.
      if (!change || viewPayload(change.base) !== viewPayload(base) ||
          viewPayload(change.apply(base)) !== viewPayload(command.view)) return Promise.resolve(false);
      if (change.resize) {
        if (change.resize.grid !== this.grid) return Promise.resolve(false);
        const {entry,direction} = change.resize;
        const manager = this.grid.getCommandManager();
        if (direction === 'execute') manager.recordApplied(entry,true);
        else if (!manager.resumeMove(entry,direction)) return Promise.resolve(false);
        manager.hold(entry,direction);
      }
      this.viewChanges.push(change);
      this.viewDelivery = id;
      this.failed.delete(id);
      this.refreshView(base);
    }
    if (command.type === 'setCells' && this.failed.has(id)) {
      const move = failed;
      if (move && !this.grid.getCommandManager().resumeMove(move.entry,move.direction)) return Promise.resolve(false);
      this.failed.delete(id);
      this.startBatch(id,command,move?.entry,move?.direction);
    }
    return this.schedule(id);
  }

  private async deliver(id: string): Promise<boolean> {
    this.scheduled.delete(id);
    const command = this.pending.get(id);
    if (!command || this.inFlight.has(id) || this.disposed || !this.options.editable) return false;
    this.inFlight.add(id);
    try {
      await this.options.onCommand(command, id);
    } catch (error) {
      this.failed.set(id,undefined);
      this.finishDelivery(command,id,true);
      this.options.onCommandError?.(error, command, id);
      return false;
    } finally {
      this.inFlight.delete(id);
    }
    this.failed.delete(id);
    this.pending.delete(id);
    this.finishDelivery(command,id,false);
    return true;
  }

  setEditable(editable: boolean): void {
    this.applyProjection({editable});
  }

  setTheme(theme?: HostedSpreadsheetOptions['theme']): void {
    this.applyProjection({theme});
  }

  setDefaultColumnWidth(width = 128): void {
    columnWidth(width);
    this.options.defaultColumnWidth = width;
    const saved = new Set(this.view.widths?.map(item => item.columnId));
    const updates = new Map<number, number>();
    this.snapshot.columns.forEach((column, i) => { if (!saved.has(column.id)) updates.set(i,width); });
    this.grid.applyColumnWidths(updates);
    if (this.draftAddress) this.grid.getInlineEditor()?.relocate(this.location(this.draftAddress));
  }

  setEditOnTap(enabled: boolean): void {
    this.applyProjection({editOnTap:enabled});
  }

  /** Discard a failed or unsent operation. A delivery already in flight must settle first. */
  discardCommand(id: string): boolean {
    const command = this.pending.get(id);
    if (!command || this.inFlight.has(id)) return false;
    this.pending.delete(id);
    if (!this.failed.delete(id)) {
      // onPending can cancel a write while the engine is still publishing
      // that gesture to history, formula and tracking subscribers. Withdraw
      // delivery immediately, then roll back after those observers finish.
      queueMicrotask(() => this.finishDelivery(command,id,true));
    }
    return true;
  }

  private startBatch(id: string, command: Extract<SpreadsheetCommand,{type:'setCells'}>, entry?: Command, direction: 'execute'|'undo'|'redo' = 'execute'): void {
    const store = this.grid.getCellStore();
    const changes = entry instanceof CellEditCommand || entry instanceof BatchCellEditCommand ? entry.affectedCells : [];
    const edits = command.edits.flatMap((edit,index)=>{
      const row = this.rowIndices.get(edit.rowId), col = this.columnIndices.get(edit.columnId);
      if (row === undefined || col === undefined) return [];
      const key = JSON.stringify([edit.rowId,edit.columnId]);
      const change = changes[index];
      const before = change
        ? engineValue(sourceText(direction === 'undo' ? change.newValue : change.oldValue))
        : cellInput(store.get(row,col));
      const write = {...edit,batchId:id,key,before,confirmed:this.snapshot.rows[row].cells[col] ?? ''};
      this.localRows.add(edit.rowId);
      const queue = this.optimisticCells.get(key) ?? [];
      queue.push(write);
      this.optimisticCells.set(key,queue);
      return [write];
    });
    const manager = this.grid.getCommandManager();
    if (!entry && edits.length) {
      // Reserve the retry's position now, before another gesture can arrive.
      entry = new BatchCellEditCommand(store,edits.map(edit=>({
        row:this.rowIndices.get(edit.rowId)!, col:this.columnIndices.get(edit.columnId)!,
        oldValue:edit.before, newValue:engineValue(edit.value),
      })));
      manager.recordApplied(entry,true);
    }
    if (entry) manager.hold(entry,direction);
    this.batches.set(id,{grid:this.grid,entry,direction,edits,rebuild:false});
  }

  private invalidateHistory(cells: Set<string>): void {
    if (!cells.size) return;
    const waiting = new Set([...this.batches.values()].map(batch=>batch.entry));
    this.grid.getCommandManager().discardWhere(command =>
      !waiting.has(command) &&
      (command instanceof CellEditCommand || command instanceof BatchCellEditCommand) &&
      command.affectedCells.some(({row,col})=>cells.has(row+':'+col)));
  }

  private get confirmedView(): SpreadsheetViewSettings {
    return this.acceptedView ?? this.snapshot.view ?? {};
  }

  // A queued gesture can hide a remote width from the layout. Compare the
  // confirmed settings, including when a filter or sort was in flight.
  private changedWidths(expected: SpreadsheetViewSettings, actual: SpreadsheetViewSettings): Set<string> {
    const changed = new Set<string>();
    if (expected.widths === actual.widths) return changed;
    const before = new Map(expected.widths?.map(item=>[item.columnId,item.pixels]));
    for (const {columnId,pixels} of actual.widths ?? []) {
      if (before.get(columnId) !== pixels) changed.add(columnId);
      before.delete(columnId);
    }
    for (const id of before.keys()) changed.add(id);
    return changed;
  }

  private reconcileWidths(expected: SpreadsheetViewSettings, actual: SpreadsheetViewSettings): Set<string> {
    const changed = this.changedWidths(expected,actual);
    if (!changed.size) return changed;

    // Discard obsolete history moves. A new drag still has a valid target,
    // and acquires its actual starting width when it reaches the writer.
    const queued = new Set<ResizeColumnCommand>();
    for (let i=this.viewChanges.length-1;i>=0;i--) {
      const resize = this.viewChanges[i].resize;
      if (!resize || !changed.has(resize.columnId)) continue;
      if (resize.direction === 'execute') queued.add(resize.entry);
      else this.viewChanges.splice(i,1);
    }
    this.grid.getCommandManager().discardWhere(cmd => cmd instanceof ResizeColumnCommand &&
      changed.has(this.snapshot.columns[cmd.colIndex].id) && !queued.has(cmd));
    return changed;
  }

  private finishView(command: Extract<SpreadsheetCommand,{type:'setView'}>, rollback: boolean): void {
    const {apply,resize,base:sentFrom} = this.viewChanges.shift()!;
    // Keep the delivery reserved while release() can synchronously initiate
    // a deferred undo. Only the outer transition may start the next write.
    const latest = this.confirmedView;
    if (!rollback) this.acceptedView = viewChange(sentFrom,latest)(apply(latest));
    const base = this.confirmedView;
    const changed = this.reconcileWidths(rollback ? sentFrom : command.view,base);
    if (rollback || viewPayload(this.projectView(base)) !== viewPayload(this.view)) this.refreshView(base);
    if (resize?.grid === this.grid) {
      const manager = this.grid.getCommandManager();
      if (rollback && !changed.has(resize.columnId)) manager.reject(resize.entry);
      else manager.release(resize.entry);
    }
    this.viewDelivery = undefined;
    this.sendNextView();
  }

  private finishDelivery(command: SpreadsheetCommand, id: string, rollback: boolean): void {
    if (command.type === 'setView' && this.viewDelivery === id && !this.disposed && this.options.editable)
      this.finishView(command,rollback);
    if (command.type !== 'setCells') return;
    const batch = this.batches.get(id);
    if (!batch) return;
    this.batches.delete(id);
    const invalid = new Set<string>();
    const settled = new Map<string,CellValue>();
    const edits = [];
    const manager = this.grid.getCommandManager();
    if (rollback && batch.entry) {
      manager.reject(batch.entry);
      // Rebuilding a grid or retiring a branch can remove the entry. A
      // rejected history move must still pass resumeMove on every retry.
      if (batch.direction !== 'execute' && this.failed.has(id))
        this.failed.set(id,{entry:batch.entry,direction:batch.direction});
    }
    for (const edit of batch.edits) {
      const queue = this.optimisticCells.get(edit.key)!;
      const index = queue.indexOf(edit);
      const successor = queue[index+1];
      const previous = queue[index-1];
      queue.splice(index,1);
      if (!queue.length) this.optimisticCells.delete(edit.key);
      const row = this.rowIndices.get(edit.rowId), col = this.columnIndices.get(edit.columnId);
      if (row === undefined || col === undefined || this.disposed || !this.options.editable) continue;
      const confirmed = this.snapshot.rows[row].cells[col] ?? '';
      const external = !previous && confirmed !== edit.confirmed && confirmed !== edit.value &&
        confirmed !== sourceText(edit.before);
      const next = previous ? engineValue(previous.value) :
        external ? engineValue(confirmed) : rollback ? edit.before : engineValue(edit.value);
      const address = row+':'+col;
      if (external) invalid.add(address);
      if (!successor) {
        this.localRows.add(edit.rowId);
        settled.set(address,next);
        if (rollback || external) this.grid.getChangeTracker().resetCell(row,col);
      } else {
        // Only the immediate successor inherits this result. A third gesture
        // is based on the second one, even if all three share a single cell.
        successor.confirmed = confirmed;
        if (external || sourceText(successor.before) !== sourceText(next)) {
          successor.before = next;
          this.batches.get(successor.batchId)!.rebuild = true;
        }
      }
      edits.push({row,col,oldValue:edit.before,newValue:next});
    }
    this.invalidateHistory(invalid);
    if (this.loading) {
      for (const [address,value] of settled) this.settledDuringLoad.set(address,value);
    } else if (settled.size) this.updateCells(this.snapshot,settled);
    if (!rollback && !invalid.size && batch.grid === this.grid && edits.length && batch.entry) {
      const replacement = batch.rebuild ? new BatchCellEditCommand(this.grid.getCellStore(),edits) : batch.entry;
      manager.release(batch.entry,replacement);
    }
  }

  setLocale(locale?: HostedSpreadsheetOptions['locale']): void {
    this.applyProjection({locale});
  }

  /** Render a confirmed snapshot without recording it as a new user edit. */
  applySnapshot(snapshot: SpreadsheetSnapshot): void {
    this.applyProjection({snapshot});
  }

  applyProjection(update: HostedSpreadsheetUpdate): void {
    if (this.disposed) throw new Error('Spreadsheet has been destroyed');
    checkPresentation(update);
    const editable = update.editable ?? this.options.editable;
    const snapshot = update.snapshot === undefined ? this.snapshot : update.snapshot;
    const requestedWidth = 'defaultColumnWidth' in update
      ? columnWidth(update.defaultColumnWidth === undefined ? 128 : update.defaultColumnWidth) : undefined;
    const width = requestedWidth !== (this.options.defaultColumnWidth ?? 128) ? requestedWidth : undefined;
    // A write can be accepted before its snapshot is published. Even the
    // same input object is then a new confirmation against that basis.
    const validating = snapshot !== this.snapshot || editable !== this.options.editable ||
      !!(update.snapshot && this.acceptedView);
    // Validate the actual host document before a pending change can mask any of its settings.
    const confirmed = validating ? prepareSnapshot(snapshot,this.options.resolveImage) : undefined;
    const view = editable ? this.projectView(snapshot.view ?? {}) : snapshot.view ?? {};
    const prepared = editable && this.viewChanges.length && validating
      ? prepareSnapshot({...snapshot,view},this.options.resolveImage)
      : confirmed ?? (update.snapshot && JSON.stringify(this.view) !== JSON.stringify(view)
          ? prepareSnapshot(snapshot,this.options.resolveImage)
          : update.snapshot && this.localRows.size ? this.prepared : undefined);
    // A host can revoke or replace image URLs without changing the document.
    // Reuse the validated row and column indices when the snapshot is unchanged.
    const decorators = update.snapshot && (!prepared || prepared === this.prepared) &&
      view.decorators?.some(item => item.imageUrl)
      ? prepareDecorators(view,this.rowIndices,this.columnIndices,this.options.resolveImage)
      : undefined;
    // All document and configuration inputs have been prepared. Start the visible update here.
    this.options.editable = editable;
    if (!editable) {
      this.viewChanges.length = 0;
      this.viewDelivery = undefined;
      this.acceptedView = undefined;
    }
    if (width !== undefined) this.options.defaultColumnWidth = width;
    if (update.editOnTap !== undefined) this.options.editOnTap = update.editOnTap;
    const replaced = update.snapshot && this.viewChanges.length
      ? this.changedWidths(this.confirmedView,snapshot.view ?? {}) : undefined;
    if (update.snapshot) {
      this.acceptedView = undefined;
      this.settledDuringLoad.clear();
    }
    if (decorators) this.prepared.decorators = decorators;
    if (prepared) this.renderSnapshot(snapshot,prepared,view,replaced);
    if (!this.loading && (prepared || decorators)) this.refreshImages();
    if (width !== undefined) this.setDefaultColumnWidth(width);
    if ('theme' in update && update.theme !== this.options.theme) {
      this.options.theme = update.theme;
      this.grid.setTheme(update.theme ?? lightTheme);
    }
    if ('locale' in update && update.locale !== this.options.locale) {
      this.options.locale = update.locale;
      this.grid.setLocale(update.locale ?? enLocale);
      for (const item of this.menuItems()) this.grid.registerContextMenuItem(item);
    }
    if (update.presence !== undefined) this.renderPresence(update.presence);
  }

  private renderSnapshot(snapshot: SpreadsheetSnapshot, prepared: ReturnType<typeof prepareSnapshot>,
                         view: SpreadsheetViewSettings, replaced?: Set<string>): void {
    this.prepared = prepared;
    if (this.grid && this.sameShape(snapshot)) {
      this.updateCells(snapshot,undefined,view,replaced);
      return;
    }
    if (this.grid && !this.loading) this.restoring = this.captureInteraction();
    this.applying = true;
    const generation = ++this.generation;
    this.grid?.destroy();
    this.snapshot = snapshot;
    this.localRows.clear();
    this.settledDuringLoad.clear();
    if (this.options.editable) {
      for (const writes of this.optimisticCells.values()) this.localRows.add(writes[0].rowId);
    }
    this.view = view;
    this.rowIndices = prepared.rows;
    this.columnIndices = prepared.columns;
    const columns = snapshot.columns.map(({ id, title }, col) => ({
      key: id,
      title,
      compactHeader: true,
      width: prepared.widths.get(col) ?? this.options.defaultColumnWidth ?? 128,
    }));
    this.loading = snapshot.rows.length >= 1000;
    const grid = new SpreadsheetEngine({
      columns,
      rowCount: this.loading ? 0 : snapshot.rows.length,
      editable: this.options.editable,
      sortable: true,
      theme: this.options.theme,
      locale: this.options.locale,
    });
    this.grid = grid;
    grid.mount(this.container);
    this.bindEditor(grid);
    grid.getScrollContainer()!.inert = this.loading;
    grid.installPlugin(this.excel);
    grid.installPlugin(new DecoratorsPlugin());
    grid.installPlugin(createContextMenuPlugin(this.menuItems()));
    this.cursorLayer = new RemoteCursorLayer();
    grid.addRenderLayer(this.cursorLayer);

    const rowData = (index: number) => {
      const row = this.snapshot.rows[index];
      const local = this.localRows.has(row.id);
      return Object.fromEntries(columns.map(({ key }, col) => {
        const pending = local ? this.optimisticCells.get(JSON.stringify([row.id,key]))?.at(-1) : undefined;
        return [key,engineValue(pending?.value ?? row.cells[col])];
      }));
    };
    const finish = () => {
      if (this.disposed || generation !== this.generation) return;
      this.applying = true;
      if (this.loading) this.restoreWidths();
      this.loading = false;
      for (const [address,value] of this.settledDuringLoad) {
        const [row,col] = address.split(':').map(Number);
        grid.getCellStore().setInput(row,col,value);
      }
      this.settledDuringLoad.clear();
      grid.getScrollContainer()!.inert = false;
      this.installFormulas();
      this.applyView();
      if (this.restoring) this.restoreInteraction(this.restoring);
      else this.selection = this.captureSelection();
      this.restoring = undefined;
      this.renderPresence(this.cursors);
      this.applying = false;
      grid.requestRender();
      this.options.onReady?.(grid);
    };
    this.observe();
    const keys = columns.map((c) => c.key);
    if (this.loading) {
      const loader = new ProgressiveLoaderPlugin({
        totalRows: snapshot.rows.length,
        columnKeys: keys,
        generateRow: rowData,
        onComplete: finish,
      });
      grid.installPlugin(loader);
      loader.start();
    } else {
      grid.getCellStore().bulkGenerate(0, snapshot.rows.length, keys, rowData);
      finish();
    }
  }

  private sameShape(next: SpreadsheetSnapshot): boolean {
    const prior = this.snapshot;
    return (
      this.grid.getConfig().editable === this.options.editable &&
      prior.rows.length === next.rows.length &&
      prior.columns.length === next.columns.length &&
      prior.rows.every((row, i) => row.id === next.rows[i].id) &&
      prior.columns.every(
        (column, i) => column.id === next.columns[i].id && column.title === next.columns[i].title,
      )
    );
  }

  private captureSelection() {
    const selection = this.grid.getSelection();
    const active = selection.activeCell,
      anchor = selection.anchorCell;
    return {
      type: selection.type,
      active: this.logicalAddress(active.row, active.col),
      anchor: this.logicalAddress(anchor.row, anchor.col),
      ranges: selection.ranges.flatMap(({startRow,endRow,startCol,endCol}) => {
        const rowIds: string[] = [];
        for (let row=startRow; row<=endRow; row++) {
          const record = this.snapshot.rows[this.grid.getDataView().getPhysicalRow(row)];
          if (record) rowIds.push(record.id);
        }
        const columnIds = this.snapshot.columns.slice(startCol,endCol+1).map(column=>column.id);
        return rowIds.length && columnIds.length ? [{rowIds,columnIds}] : [];
      }),
    };
  }

  private captureInteraction(): Interaction {
    const editor = this.grid.getInlineEditor();
    const address = editor?.isEditing && this.draftAddress;
    const active = this.container.ownerDocument.activeElement;
    const menuFocused = this.grid.getContextMenuManager()?.hasFocus ?? false;
    const focused = menuFocused || this.container.contains(active);
    const caret = address && focused && (menuFocused || active instanceof HTMLTextAreaElement)
      ? editor.draftSelection : undefined;
    const scroll = this.grid.getScrollManager();
    return {
      ...this.captureSelection(),
      caret,
      draft: address ? { ...address, value: editor!.draftText ?? '',originalValue:sourceText(editor!.input!.originalValue) } : undefined,
      scroll: { x: scroll?.scrollX ?? 0, y: scroll?.scrollY ?? 0 },
      focused,
    };
  }

  private visibleRanges(ranges: readonly SpreadsheetRange[]) {
    const view = this.grid.getDataView();
    return ranges.flatMap(range=>{
      const rows = runs(range.rowIds,id=>{
        const physical=this.rowIndices.get(id);
        return physical === undefined ? undefined : view.getLogicalRow(physical);
      });
      const columns = runs(range.columnIds,id=>this.columnIndices.get(id));
      return rows.flatMap(({start:startRow,end:endRow})=>columns.map(({start:startCol,end:endCol})=>
        ({startRow,endRow,startCol,endCol})));
    });
  }

  private restoreSelection(state: StableSelection): void {
    const { grid } = this;
    const ranges = this.visibleRanges(state.ranges);
    const first = ranges[0];
    const activeCell = (state.active && this.location(state.active)) ??
      (first && {row:first.startRow,col:first.startCol});
    const anchorCell = (state.anchor && this.location(state.anchor)) ?? activeCell;
    if (activeCell && anchorCell) {
      grid.getSelectionManager().restore({ activeCell, anchorCell, ranges, type: state.type });
    } else if (grid.getDataView().visibleRowCount && this.snapshot.columns.length) {
      const position = grid.getSelection().activeCell;
      grid.getSelectionManager().selectCell(position.row,position.col);
    } else {
      grid.getSelectionManager().restore({...grid.getSelection(),ranges:[]});
    }
    this.selection = this.captureSelection();
    if (JSON.stringify(this.selection.active) !== JSON.stringify(state.active) ||
        JSON.stringify(this.selection.anchor) !== JSON.stringify(state.anchor) ||
        JSON.stringify(this.selection.ranges) !== JSON.stringify(state.ranges)) this.reportSelection();
  }

  private restoreInteraction(state: Interaction): void {
    const { grid } = this;
    // A draft can stay open while the user types elsewhere. A progressive
    // reload may also have yielded focus to another control since capture.
    const doc = this.container.ownerDocument;
    const active = doc.activeElement;
    const restoreFocus = state.focused && (!active || active === doc.body || active === grid.getScrollContainer());
    this.restoreSelection(state);
    const scroll = grid.getScrollManager();
    if (scroll && (scroll.scrollX !== state.scroll.x || scroll.scrollY !== state.scroll.y)) {
      grid.scrollTo(state.scroll.x, state.scroll.y);
    }
    const draft = state.draft;
    const editor = grid.getInlineEditor();
    if (draft) {
      const pos = this.location(draft);
      if (this.rowIndices.has(draft.rowId) && this.columnIndices.has(draft.columnId) && this.options.editable) {
        this.draftAddress = {rowId:draft.rowId,columnId:draft.columnId};
        if (!editor?.isEditing) {
          editor?.open(pos?.row ?? 0,pos?.col ?? 0,draft.value,draft.originalValue,restoreFocus && !!state.caret);
          const field = doc.activeElement;
          if (state.caret && field instanceof HTMLTextAreaElement && this.container.contains(field)) {
            field.setSelectionRange(state.caret.start,state.caret.end,state.caret.direction);
          }
        }
        editor?.relocate(pos);
      } else {
        editor?.cancelAndClose('programmatic');
        this.draftAddress=undefined;
        this.options.onDetachedDraft?.(draft);
      }
    } else if (restoreFocus) {
      grid.focus();
    }
  }

  private updateCells(next: SpreadsheetSnapshot, settled?: Map<string,CellValue>, view = this.view, replaced?: Set<string>): void {
    const previous = this.snapshot;
    const widths = this.changedWidths(this.view,view);
    const viewChanged = JSON.stringify(this.view) !== JSON.stringify(view);
    const ordered = !!(this.view.sort?.length || this.view.filter || this.view.filters?.length);
    const interaction =
      !this.loading && (viewChanged || ordered) ? this.captureInteraction() : undefined;
    this.applying = true;
    const store = this.grid.getCellStore();
    const loaded = this.loading ? this.grid.getRowCount() : next.rows.length;
    let changed = false;
    const inputsChanged = this.localRows.size > 0;
    const invalid = new Set<string>();
    for (let row = 0; row < loaded; row++) {
      const prior = previous.rows[row].cells,
        cells = next.rows[row].cells;
      const local = this.localRows.has(next.rows[row].id);
      if (!local && prior === cells) continue;
      let outstanding = false;
      for (let col = 0; col < next.columns.length; col++) {
        if (!local && prior[col] === cells[col]) continue;
        if (settled && !settled.has(row+':'+col)) continue;
        const old = store.get(row, col);
        const current = cellInput(old);
        if (!settled && local && this.optimisticCells.size &&
            this.optimisticCells.has(JSON.stringify([next.rows[row].id,next.columns[col].id]))) {
          outstanding = true;
          continue;
        }
        const value = settled ? settled.get(row+':'+col)! : engineValue(cells[col]);
        if (current === value) continue;
        if (!settled && sourceText(current) !== sourceText(value)) {
          invalid.add(row+':'+col);
          this.grid.getChangeTracker().resetCell(row,col);
        }
        store.setInput(row,col,value);
        changed = true;
      }
      if (!settled && !outstanding) this.localRows.delete(next.rows[row].id);
    }
    this.invalidateHistory(invalid);
    this.snapshot = next;
    this.view = view;
    if (this.loading) return; // The active loader reads remaining rows from this.snapshot.
    if (changed || JSON.stringify(previous.calculation) !== JSON.stringify(next.calculation)) {
      for (const address of previous.calculation?.errors ?? []) {
        const r = this.rowIndices.get(address.rowId), c = this.columnIndices.get(address.columnId);
        if (r === undefined || c === undefined) continue;
        const cell = store.get(r,c);
        if (cell?.displayValue !== undefined) store.set(r,c,{...cell,displayValue:undefined});
      }
      this.grid.removePlugin('formula');
      this.installFormulas();
    }
    // An optimistic view can mask an external width until its writer replies.
    // End a superseded drag now, before mouseup can enqueue another command.
    if (widths.size || replaced?.size) this.restoreWidths(!settled,widths,replaced);
    if (viewChanged || (ordered && (changed || inputsChanged || previous.calculation !== next.calculation))) {
      for (const cell of previous.view?.decorators ?? []) {
        const r = this.rowIndices.get(cell.rowId),
          c = this.columnIndices.get(cell.columnId);
        if (r !== undefined && c !== undefined)
          store.setMetadata(r, c, {
            progress: undefined,
            imageUrl: undefined,
            link: undefined,
            sortDirection: undefined,
            treeLevel: undefined,
            treeExpanded: undefined,
          });
      }
      this.grid.removePlugin('conditional-format');
      this.applyView();
      if (interaction) this.restoreInteraction(interaction);
      this.renderPresence(this.cursors);
    }
    this.applying = false;
    this.grid.requestRender();
  }

  private installFormulas(): void {
    const policy = this.snapshot.calculation;
    const errors = this.prepared.errors;
    for (const [key,error] of errors) {
      const {row,col} = parseCellKey(key);
      const store = this.grid.getCellStore();
      store.set(row, col, { value: null, ...store.get(row,col), displayValue: error.type });
    }
    this.grid.installPlugin(new FormulaPlugin({
      boundToSheet:true, limits:this.prepared.limits, numericReferences:policy?.numericReferences,
      resolveReference: (r,c,v,isFormula) => {
        const error = errors.get(r + ':' + c);
        if (error) return error;
        if (!isFormula && typeof v === 'string') {
          if (policy?.numericReferences) return parseFormulaNumber(v) ?? engineValue(v);
          return engineValue(v);
        }
        return v;
      },
    }));
  }

  private bindEditor(grid: SpreadsheetEngine): void {
    grid.getInlineEditor()?.setHooks({
      exactText: true, keepOnScroll: true,
      label: input => {
        const address = this.draftAddress ?? this.logicalAddress(input.row,input.col);
        return address && this.options.getEditorLabel?.(address);
      },
      open: input => {
        if (this.applying) return;
        this.draftAddress = this.logicalAddress(input.row,input.col);
        if (this.draftAddress) this.options.onDraftOpen?.({...this.draftAddress,originalValue:sourceText(input.originalValue),value:input.value});
      },
      beforeCommit: (input,reason) => {
        const address = this.draftAddress;
        if (!address || !this.options.editable || this.disposed) return false;
        const draft = {...address,originalValue:sourceText(input.originalValue),value:input.value,reason};
        if (this.options.beforeCommit?.(draft) === false) return false;
        if (!this.location(address)) {
          this.send({type:'setCells',edits:[{...address,value:input.value}]});
          return 'handled';
        }
        return true;
      },
      close: (input,reason) => {
        if (this.applying || this.disposed) return;
        const address = this.draftAddress;
        this.draftAddress=undefined;
        if (!address) return;
        const draft = {...address,originalValue:sourceText(input.originalValue),value:input.value};
        if (reason==='escape') this.options.onDraftCancel?.(draft);
        this.options.onDraftClose?.(draft,reason);
      },
    });
    grid.on('cellClick', event => {
      if (event.inputType==='touch' && this.options.editOnTap && this.options.editable && !event.hitZone && !this.loading)
        grid.getInlineEditor()?.open(event.row,event.col);
    });
  }

  private reportSelection(): void {
    const address = this.selection?.active, anchor = this.selection?.anchor;
    const multiple = address && anchor && (address.rowId !== anchor.rowId || address.columnId !== anchor.columnId);
    const ranges = this.selection?.ranges ?? [];
    const includeRanges = ranges.length > 1 || ranges.some(r => r.rowIds.length > 1 || r.columnIds.length > 1);
    this.options.onSelectionChange?.(address ? {
      ...address,
      ...(multiple ? {endRowId:anchor.rowId,endColumnId:anchor.columnId} : {}),
      ...(includeRanges ? {ranges} : {}),
    } : null);
  }

  private remapSelection(): void {
    // The engine publishes sort/filter events after it has replaced the row mapping.
    this.applying = true;
    try {
      if (this.selection) this.restoreSelection(this.selection);
      if (this.draftAddress) this.grid.getInlineEditor()?.relocate(this.location(this.draftAddress));
      this.renderPresence(this.cursors);
    } finally { this.applying = false; }
  }

  private observe(): void {
    const grid = this.grid;
    grid.getCommandManager().subscribe((cmd, direction) => {
      if (cmd instanceof ResizeColumnCommand) {
        const columnId = this.snapshot.columns[cmd.colIndex]?.id;
        if (!columnId) return;
        const pixels = direction === 'undo' ? cmd.oldWidth : cmd.newWidth;
        const widths = (this.view.widths ?? []).filter(w=>w.columnId !== columnId);
        this.changeView({...this.view,widths:[...widths,{columnId,pixels}]},{grid,columnId,entry:cmd,direction});
        return;
      }
      if (!(cmd instanceof CellEditCommand || cmd instanceof BatchCellEditCommand)) return;
      const edits = cmd.affectedCells.flatMap(({ row, col, oldValue, newValue }) => {
        const address = this.address(row, col);
        return address
          ? [{ ...address, value: sourceText(direction === 'undo' ? oldValue : newValue) }]
          : [];
      });
      if (edits.length) this.send({ type: 'setCells', edits },cmd,direction);
    });
    grid.on('selectionChange', () => {
      if (this.applying) return;
      this.selection = this.captureSelection();
      this.reportSelection();
    });
    grid.on('sortChange', ({ sortColumns }) => {
      if (this.applying) return;
      this.remapSelection();
      const sort = sortColumns.map(({col,direction})=>({columnId:this.snapshot.columns[col].id,direction}));
      this.changeView({...this.view,sort});
    });
    grid.on('filterChange', () => {
      if (this.applying) return;
      this.remapSelection();
      const filters = grid
        .getFilterEngine()
        .conditions.map(({ col, operator, value, valueTo, values }) => ({
          columnId: this.snapshot.columns[col].id,
          operator,
          value: filterValue(value),
          valueTo: filterValue(valueTo),
          values: values?.map((v) => filterValue(v) ?? null),
        }));
      const {filter: _filter,...other} = this.view;
      this.changeView({...other,filters});
    });
    grid.on('linkClick', (...args) => {
      const cell = args[0] as { row: number; col: number };
      const address = this.logicalAddress(cell.row, cell.col);
      const link = this.view.decorators?.find(
        (d) => d.rowId === address?.rowId && d.columnId === address?.columnId,
      )?.link;
      if (link) this.options.onLink?.(link.url);
    });
  }

  private projectView(base: SpreadsheetViewSettings): SpreadsheetViewSettings {
    return this.viewChanges.reduce((view,change)=>change.apply(view),base);
  }

  private restoreWidths(external = true, changed?: Set<string>, replaced?: Set<string>): void {
    // The displayed layout can be a live drag preview. Compare document
    // widths instead, so a change in B does not cancel a drag in A.
    const confirmed = new Map(this.snapshot.view?.widths?.map(item=>[item.columnId,item.pixels]));
    const widths = new Map<number,number>();
    this.snapshot.columns.forEach((column,col)=>{
      const pixels = this.prepared.widths.get(col);
      const superseded = replaced?.has(column.id) && confirmed.get(column.id) !== pixels;
      if (!changed || changed.has(column.id) || superseded)
        widths.set(col,pixels ?? this.options.defaultColumnWidth ?? 128);
    });
    if (external) this.grid.getCommandManager().discardWhere(cmd =>
      cmd instanceof ResizeColumnCommand && (!changed || changed.has(this.snapshot.columns[cmd.colIndex].id)));
    if (widths.size) this.grid.applyColumnWidths(widths);
  }

  private refreshView(base: SpreadsheetViewSettings): void {
    const view = this.projectView(base);
    this.prepared = prepareSnapshot({...this.snapshot,view},this.options.resolveImage);
    this.updateCells(this.snapshot,new Map(),view);
  }

  private sendNextView(): void {
    const change = this.viewChanges[0];
    if (!change || this.viewDelivery) return;
    const base = this.confirmedView;
    change.base = base;
    const resize = change.resize;
    if (resize?.grid === this.grid && resize.direction === 'execute') {
      const columnId = this.snapshot.columns[resize.entry.colIndex].id;
      const before = base.widths?.find(item=>item.columnId===columnId)?.pixels ?? this.options.defaultColumnWidth ?? 128;
      if (before !== resize.entry.oldWidth) {
        const manager = this.grid.getCommandManager();
        const rebased = resize.entry.withPreviousWidth(before);
        manager.hold(rebased);
        manager.release(resize.entry,rebased);
        resize.entry = rebased;
      }
    }
    this.send({type:'setView',view:change.apply(base)});
  }

  private changeView(next: SpreadsheetViewSettings, resize?: ResizeMove): void {
    const base = this.view;
    const change = viewChange(base,next);
    this.view = change(base);
    this.prepared = prepareSnapshot({...this.snapshot,view:this.view},this.options.resolveImage);
    if (!this.options.editable || this.applying || this.loading || this.disposed) return;
    if (resize) this.grid.getCommandManager().hold(resize.entry,resize.direction);
    this.viewChanges.push({apply:change,resize,base});
    this.sendNextView();
  }

  private menuItems(): ContextMenuItem[] {
    const result: ContextMenuItem[] = [];
    for (const [id, item] of this.grid.getContextMenuManager()?.getItems() ?? []) {
      if (id.startsWith('insert-row-') || id === 'delete-row') {
        result.push({
          ...item,
          isDisabled: () => !this.options.editable || this.loading,
          action: ({ engine, row, physicalRow }) => {
            if (engine !== this.grid) return;
            const mapping = engine.getDataView();
            const target = physicalRow ?? mapping.getPhysicalRow(row);
            if (mapping.getLogicalRow(target) === undefined) return;
            const rowId = this.snapshot.rows[target]?.id;
            if (rowId)
              this.send(
                id === 'delete-row'
                  ? { type: 'deleteRow', rowId }
                  : {
                      type: 'insertRow',
                      rowId,
                      position: id === 'insert-row-above' ? 'before' : 'after',
                    },
              );
          },
        });
      } else if (id === 'paste' || id === 'cut') {
        result.push({
          ...item,
          isDisabled: (ctx) => !this.options.editable || this.loading || !!item.isDisabled?.(ctx),
        });
      }
    }
    const labels = this.grid.getLocale().contextMenu;
    result.push({id:'filter-column', label:labels.filterColumn!, contexts:['header'],
      isDisabled:()=>!this.options.editable || this.loading, action:({col})=>this.grid.openFilterPanel(col)});
    for (const [id, label] of [
      ['insert-column-before', labels.insertColumnBefore!],
      ['insert-column-after', labels.insertColumnAfter!],
      ['delete-column', labels.deleteColumn!],
    ]) {
      result.push({
        id,
        label,
        contexts: ['header'],
        isDisabled: () => !this.options.editable || this.loading,
        action: ({ col }) => {
          const columnId = this.snapshot.columns[col]?.id;
          if (columnId)
            this.send(
              id === 'delete-column'
                ? { type: 'deleteColumn', columnId }
                : {
                    type: 'insertColumn',
                    columnId,
                    position: id === 'insert-column-before' ? 'before' : 'after',
                  },
            );
        },
      });
    }
    return result;
  }

  private refreshImages(): void {
    const store = this.grid.getCellStore();
    let changed = false;
    for (const {row,col,metadata} of this.prepared.decorators) {
      const imageUrl = metadata.imageUrl;
      if (store.get(row,col)?.metadata?.imageUrl === imageUrl) continue;
      store.setMetadata(row,col,{imageUrl});
      changed = true;
    }
    if (changed) this.grid.requestRender();
  }

  private applyView(): void {
    const grid = this.grid;
    const format = new ConditionalFormattingPlugin();
    grid.installPlugin(format);
    for (const rule of this.prepared.rules) format.addRule(rule);
    for (const {row,col,metadata} of this.prepared.decorators)
      grid.getCellStore().setMetadata(row,col,metadata);
    grid.sortBy(this.prepared.sort);
    // Do not announce a filter reset when mounting a sheet with only a sort.
    if (this.prepared.filters.size || grid.getFilterEngine().conditions.length) {
      grid.setFilterConditions([...this.prepared.filters.values()].flat());
    }
  }

  selectCell(address: SpreadsheetAddress): void {
    const pos = this.location(address);
    if (pos) this.grid.getSelectionManager().selectCell(pos.row, pos.col);
  }

  /** Restore a host-saved draft in its original logical cell. */
  editCell(address: SpreadsheetAddress, value?: string, original?: string): boolean {
    const pos = this.location(address);
    if (!this.rowIndices.has(address.rowId) || !this.columnIndices.has(address.columnId) || this.loading ||
      !this.options.editable || this.disposed) return false;
    const editor = this.grid.getInlineEditor();
    if (!editor || (editor.isEditing && !editor.commitAndClose('programmatic'))) return false;
    if (pos) this.grid.selectCell(pos.row, pos.col);
    this.draftAddress=address;
    if (pos) editor.open(pos.row, pos.col, value,original);
    else {
      const source = this.snapshot.rows[this.rowIndices.get(address.rowId)!].cells[this.columnIndices.get(address.columnId)!] ?? '';
      this.applying=true;
      try {editor.open(0,0,value ?? source,original ?? source);editor.relocate();}
      finally {this.applying=false;}
      this.options.onDraftOpen?.({...address,originalValue:original ?? source,value:value ?? source});
    }
    return true;
  }

  commitEditing(): boolean { return this.grid.getInlineEditor()?.commitAndClose('programmatic') ?? true; }

  setPresence(cursors: readonly SpreadsheetPresence[]): void {
    this.applyProjection({presence:cursors});
  }

  private renderPresence(cursors: readonly SpreadsheetPresence[]): void {
    this.cursors = cursors;
    for (const prior of this.cursorLayer.getCursors())
      this.cursorLayer.removeCursor(prior.clientId);
    for (const cursor of cursors) {
      const areas = cursor.ranges && this.visibleRanges(cursor.ranges);
      if (areas && !areas.length) continue;
      const pos = this.location(cursor) ?? (areas && {row:areas[0].startRow,col:areas[0].startCol});
      const end = cursor.endRowId && cursor.endColumnId
        ? this.location({rowId:cursor.endRowId, columnId:cursor.endColumnId}) : undefined;
      if (pos) this.cursorLayer.setCursor(cursor.clientId, { ...cursor, ...pos, areas, endRow:end?.row, endCol:end?.col });
    }
    this.grid.requestRender();
  }

  async exportExcel(): Promise<ArrayBuffer> {
    if (this.loading) throw new Error('Wait for the spreadsheet to finish loading');
    return this.excel.exportExcel();
  }

  async importExcel(data: ArrayBuffer, maxCells = 1000000): Promise<void> {
    if (!this.options.editable || this.loading || this.disposed)
      throw new Error('Spreadsheet cannot be edited');
    const generation = this.generation;
    const sheet = await readExcelSheet(data);
    if (generation !== this.generation || this.disposed)
      throw new Error('Spreadsheet changed during import');
    if (sheet.rowCount * sheet.columns.length > maxCells)
      throw new RangeError('Workbook exceeds the import cell limit');
    const columns = sheet.columns.map((col) => ({ id: documentId(), title: col.title }));
    const rows = Array.from({ length: sheet.rowCount }, () => ({
      id: documentId(),
      cells: Array<string>(columns.length).fill(''),
    }));
    for (const { row, col, value, literalSource } of sheet.cells)
      rows[row].cells[col] = literalSource ?? String(value);
    this.send({
      type: 'replaceTable',
      snapshot: {
        columns,
        rows,
        view: {
          widths: sheet.columns.map((col, i) => ({ columnId: columns[i].id, pixels: col.width })),
        },
      },
    });
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.container.removeEventListener('input', this.input);
    this.grid.destroy();
    this.options.onSelectionChange?.(null);
  }
}
