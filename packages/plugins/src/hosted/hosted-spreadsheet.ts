// SPDX-License-Identifier: BUSL-1.1
import { BatchCellEditCommand, CellEditCommand, SpreadsheetEngine } from '@witqq/spreadsheet';
import type { CellValue, ContextMenuItem, FilterCondition, Selection } from '@witqq/spreadsheet';
import { ConditionalFormattingPlugin } from '../../conditional-format/src/index';
import { createContextMenuPlugin } from '../../context-menu/src/index';
import { DecoratorsPlugin } from '../../decorators/src/index';
import { ExcelPlugin, readExcelSheet } from '../../excel/src/excel-plugin';
import { FormulaPlugin } from '../../formula/src/index';
import { ProgressiveLoaderPlugin } from '../../progressive-loader/src/index';
import { RemoteCursorLayer } from '../collaboration/cursor-layer';
import type {
  HostedSpreadsheetOptions,
  SpreadsheetAddress,
  SpreadsheetCommand,
  SpreadsheetPresence,
  SpreadsheetSnapshot,
  SpreadsheetViewSettings,
} from './types';

function indices(items: readonly { id: string }[]): Map<string, number> {
  const result = new Map<string, number>();
  items.forEach(({ id }, index) => {
    if (!id || result.has(id)) throw new Error('Rows and columns require unique, nonempty IDs');
    result.set(id, index);
  });
  return result;
}

function sourceText(value: CellValue): string {
  return value instanceof Date ? value.toISOString() : String(value ?? '');
}

function filterValue(value: CellValue | undefined) {
  return value instanceof Date ? value.toISOString() : value;
}

function engineValue(text: string | undefined): CellValue {
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && String(n) === text ? n : text;
}

interface Interaction {
  type: Selection['type'];
  active?: SpreadsheetAddress;
  anchor?: SpreadsheetAddress;
  ranges: { start: SpreadsheetAddress; end: SpreadsheetAddress }[];
  draft?: SpreadsheetAddress & { value: string };
  scroll: { x: number; y: number };
  focused: boolean;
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
  private readonly inFlight = new Set<string>();
  private view: SpreadsheetViewSettings = {};
  private generation = 0;
  private restoring?: Interaction;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: HostedSpreadsheetOptions,
  ) {
    this.options = { ...options };
    this.applySnapshot(options.snapshot);
    container.addEventListener('input', this.input);
  }

  private input = () => {
    const editor = this.grid.getInlineEditor();
    if (!editor?.isEditing || editor.draftText === undefined) return;
    const address = this.logicalAddress(editor.editingRow, editor.editingCol);
    if (address) this.options.onDraftChange?.({ ...address, value: editor.draftText });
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

  private send(command: SpreadsheetCommand): void {
    if (!this.options.editable || this.applying || this.loading || this.disposed) return;
    // Finish the engine's gesture before a synchronous host can apply its acknowledgement.
    const id = crypto.randomUUID();
    this.pending.set(id, command);
    this.options.onPending?.(command, id);
    queueMicrotask(() => {
      void this.retryCommand(id);
    });
  }

  async retryCommand(id: string): Promise<boolean> {
    const command = this.pending.get(id);
    if (!command || this.inFlight.has(id) || this.disposed || !this.options.editable) return false;
    this.inFlight.add(id);
    try {
      await this.options.onCommand(command, id);
      this.pending.delete(id);
      return true;
    } catch (error) {
      this.options.onCommandError?.(error, command, id);
      return false;
    } finally {
      this.inFlight.delete(id);
    }
  }

  setEditable(editable: boolean): void {
    if (this.options.editable === editable) return;
    this.options.editable = editable;
    this.applySnapshot(this.snapshot);
  }

  /** Render a confirmed snapshot without recording it as a new user edit. */
  applySnapshot(snapshot: SpreadsheetSnapshot): void {
    if (this.disposed) throw new Error('Spreadsheet has been destroyed');
    const rowIndices = indices(snapshot.rows);
    const columnIndices = indices(snapshot.columns);
    if (this.grid && this.sameShape(snapshot)) {
      this.updateCells(snapshot);
      return;
    }
    if (this.grid && !this.loading) this.restoring = this.captureInteraction();
    this.applying = true;
    const generation = ++this.generation;
    this.grid?.destroy();
    this.snapshot = snapshot;
    this.view = snapshot.view ?? {};
    this.rowIndices = rowIndices;
    this.columnIndices = columnIndices;
    const widths = new Map(this.view.widths?.map(({ columnId, pixels }) => [columnId, pixels]));
    const columns = snapshot.columns.map(({ id, title }) => ({
      key: id,
      title,
      width: widths.get(id) ?? 128,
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
    grid.getScrollContainer()!.inert = this.loading;
    grid.installPlugin(this.excel);
    grid.installPlugin(new DecoratorsPlugin());
    grid.installPlugin(createContextMenuPlugin(this.menuItems()));
    this.cursorLayer = new RemoteCursorLayer();
    grid.addRenderLayer(this.cursorLayer);

    const rowData = (index: number) =>
      Object.fromEntries(
        columns.map(({ key }, col) => [key, engineValue(this.snapshot.rows[index].cells[col])]),
      );
    const finish = () => {
      if (this.disposed || generation !== this.generation) return;
      this.applying = true;
      this.loading = false;
      grid.getScrollContainer()!.inert = false;
      grid.getScrollContainer()!.setAttribute('aria-rowcount', String(snapshot.rows.length));
      grid.installPlugin(new FormulaPlugin());
      this.applyView();
      if (this.restoring) this.restoreInteraction(this.restoring);
      this.restoring = undefined;
      this.setPresence(this.cursors);
      this.applying = false;
      grid.requestRender();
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
      ) &&
      JSON.stringify(prior.view?.widths) === JSON.stringify(next.view?.widths)
    );
  }

  private captureInteraction(): Interaction {
    const selection = this.grid.getSelection();
    const editor = this.grid.getInlineEditor();
    const address = editor?.isEditing && this.logicalAddress(editor.editingRow, editor.editingCol);
    const scroll = this.grid.getScrollManager();
    const active = selection.activeCell,
      anchor = selection.anchorCell;
    return {
      type: selection.type,
      active: this.logicalAddress(active.row, active.col),
      anchor: this.logicalAddress(anchor.row, anchor.col),
      ranges: selection.ranges.flatMap((r) => {
        const start = this.logicalAddress(r.startRow, r.startCol);
        const end = this.logicalAddress(r.endRow, r.endCol);
        return start && end ? [{ start, end }] : [];
      }),
      draft: address ? { ...address, value: editor!.draftText ?? '' } : undefined,
      scroll: { x: scroll?.scrollX ?? 0, y: scroll?.scrollY ?? 0 },
      focused: this.container.contains(document.activeElement),
    };
  }

  private restoreInteraction(state: Interaction): void {
    const { grid } = this;
    const activeCell = state.active && this.location(state.active);
    const anchorCell = state.anchor && this.location(state.anchor);
    if (activeCell && anchorCell) {
      const ranges = state.ranges.flatMap((r) => {
        const start = this.location(r.start),
          end = this.location(r.end);
        return start && end
          ? [{ startRow: start.row, startCol: start.col, endRow: end.row, endCol: end.col }]
          : [];
      });
      grid.getSelectionManager().restore({ activeCell, anchorCell, ranges, type: state.type });
    }
    const scroll = grid.getScrollManager();
    if (scroll && (scroll.scrollX !== state.scroll.x || scroll.scrollY !== state.scroll.y)) {
      grid.scrollTo(state.scroll.x, state.scroll.y);
    }
    const draft = state.draft;
    const editor = grid.getInlineEditor();
    if (draft) {
      const pos = this.location(draft);
      if (pos && this.options.editable) {
        if (!editor?.isEditing || editor.editingRow !== pos.row || editor.editingCol !== pos.col) {
          editor?.cancelAndClose();
          editor?.open(pos.row, pos.col, draft.value);
        }
      } else {
        editor?.cancelAndClose();
        this.options.onDetachedDraft?.(draft);
      }
    } else if (state.focused) {
      grid.getScrollContainer()?.focus({ preventScroll: true });
    }
  }

  private updateCells(next: SpreadsheetSnapshot): void {
    const previous = this.snapshot;
    const viewChanged = JSON.stringify(this.view) !== JSON.stringify(next.view ?? {});
    const ordered = !!(this.view.sort?.length || this.view.filter || this.view.filters?.length);
    const interaction =
      !this.loading && (viewChanged || ordered) ? this.captureInteraction() : undefined;
    this.applying = true;
    const store = this.grid.getCellStore();
    const loaded = this.loading ? this.grid.getRowCount() : next.rows.length;
    let changed = false;
    for (let row = 0; row < loaded; row++) {
      const prior = previous.rows[row].cells,
        cells = next.rows[row].cells;
      if (prior === cells) continue;
      for (let col = 0; col < next.columns.length; col++) {
        if (prior[col] === cells[col]) continue;
        const old = store.get(row, col);
        store.set(row, col, { value: engineValue(cells[col]), metadata: old?.metadata });
        changed = true;
      }
    }
    this.snapshot = next;
    this.view = next.view ?? {};
    if (this.loading) return; // The active loader reads remaining rows from this.snapshot.
    if (changed) {
      this.grid.removePlugin('formula');
      this.grid.installPlugin(new FormulaPlugin());
    }
    if (viewChanged || (ordered && changed)) {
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
      this.grid.clearFilters();
      this.applyView();
      if (interaction) this.restoreInteraction(interaction);
      this.setPresence(this.cursors);
    }
    this.applying = false;
    this.grid.requestRender();
  }

  private observe(): void {
    const grid = this.grid;
    grid.getCommandManager().subscribe((cmd, direction) => {
      if (!(cmd instanceof CellEditCommand || cmd instanceof BatchCellEditCommand)) return;
      const edits = cmd.affectedCells.flatMap(({ row, col, oldValue, newValue }) => {
        const address = this.address(row, col);
        return address
          ? [{ ...address, value: sourceText(direction === 'undo' ? oldValue : newValue) }]
          : [];
      });
      if (edits.length) this.send({ type: 'setCells', edits });
    });
    grid.on('selectionChange', ({ selection }) => {
      if (!this.applying)
        this.options.onSelectionChange?.(
          this.logicalAddress(selection.activeCell.row, selection.activeCell.col) ?? null,
        );
    });
    grid.on('sortChange', ({ sortColumns }) => {
      if (this.applying) return;
      this.changeView({
        ...this.view,
        sort: sortColumns.map(({ col, direction }) => ({
          columnId: this.snapshot.columns[col].id,
          direction,
        })),
      });
      this.setPresence(this.cursors);
    });
    grid.on('columnResizeEnd', ({ colIndex, newWidth }) => {
      const columnId = this.snapshot.columns[colIndex]?.id;
      if (!columnId) return;
      const widths = (this.view.widths ?? []).filter((w) => w.columnId !== columnId);
      this.changeView({ ...this.view, widths: [...widths, { columnId, pixels: newWidth }] });
    });
    grid.on('filterChange', () => {
      if (this.applying) return;
      const { filter: _filter, filters: _filters, ...other } = this.view;
      const filters = grid
        .getFilterEngine()
        .conditions.map(({ col, operator, value, valueTo, values }) => ({
          columnId: this.snapshot.columns[col].id,
          operator,
          value: filterValue(value),
          valueTo: filterValue(valueTo),
          values: values?.map((v) => filterValue(v) ?? null),
        }));
      const first = filters[0];
      if (
        filters.length === 1 &&
        first.operator === 'contains' &&
        typeof first.value === 'string'
      ) {
        this.changeView({ ...other, filter: { columnId: first.columnId, text: first.value } });
      } else {
        this.changeView({ ...other, filters });
      }
      this.setPresence(this.cursors);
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

  private changeView(view: SpreadsheetViewSettings): void {
    this.view = view;
    this.send({ type: 'setView', view });
  }

  private menuItems(): ContextMenuItem[] {
    const result: ContextMenuItem[] = [];
    for (const [id, item] of this.grid.getContextMenuManager()?.getItems() ?? []) {
      if (id.startsWith('insert-row-') || id === 'delete-row') {
        result.push({
          ...item,
          isDisabled: () => !this.options.editable || this.loading,
          action: ({ row }) => {
            const rowId = this.snapshot.rows[this.grid.getDataView().getPhysicalRow(row)]?.id;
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

  private applyView(): void {
    const grid = this.grid;
    const format = new ConditionalFormattingPlugin();
    grid.installPlugin(format);
    for (const rule of this.view.conditionalFormatting ?? []) {
      const startRow = this.rowIndices.get(rule.range.startRowId);
      const endRow = this.rowIndices.get(rule.range.endRowId);
      const startCol = this.columnIndices.get(rule.range.startColumnId);
      const endCol = this.columnIndices.get(rule.range.endColumnId);
      if (
        startRow === undefined ||
        endRow === undefined ||
        startCol === undefined ||
        endCol === undefined
      )
        continue;
      format.addRule({ ...rule, range: { startRow, endRow, startCol, endCol } });
    }
    for (const { rowId, columnId, expanded, link, imageUrl, ...metadata } of this.view.decorators ??
      []) {
      const row = this.rowIndices.get(rowId);
      const col = this.columnIndices.get(columnId);
      if (row !== undefined && col !== undefined)
        grid.getCellStore().setMetadata(row, col, {
          ...metadata,
          treeExpanded: expanded,
          link: link && { url: link.url, label: link.title },
          imageUrl: imageUrl && this.options.resolveImage?.(imageUrl),
        });
    }
    const sort = (this.view.sort ?? []).flatMap(({ columnId, direction }) => {
      const col = this.columnIndices.get(columnId);
      return col === undefined ? [] : [{ col, direction }];
    });
    grid.sortBy(sort);
    const simple = this.view.filter;
    const filters =
      this.view.filters ??
      (simple
        ? [{ columnId: simple.columnId, operator: 'contains' as const, value: simple.text }]
        : []);
    const byColumn = new Map<number, FilterCondition[]>();
    for (const { columnId, ...condition } of filters) {
      const col = this.columnIndices.get(columnId);
      if (col === undefined) continue;
      const conditions = byColumn.get(col) ?? [];
      conditions.push({ ...condition, col });
      byColumn.set(col, conditions);
    }
    for (const [col, conditions] of byColumn) grid.setColumnFilter(col, conditions);
  }

  selectCell(address: SpreadsheetAddress): void {
    const pos = this.location(address);
    if (pos) this.grid.getSelectionManager().selectCell(pos.row, pos.col);
  }

  /** Restore a host-saved draft in its original logical cell. */
  editCell(address: SpreadsheetAddress, value?: string): boolean {
    const pos = this.location(address);
    if (!pos || this.loading || !this.options.editable || this.disposed) return false;
    this.grid.selectCell(pos.row, pos.col);
    this.grid.getInlineEditor()?.open(pos.row, pos.col, value);
    return true;
  }

  setPresence(cursors: readonly SpreadsheetPresence[]): void {
    this.cursors = cursors;
    for (const prior of this.cursorLayer.getCursors())
      this.cursorLayer.removeCursor(prior.clientId);
    for (const cursor of cursors) {
      const pos = this.location(cursor);
      if (pos) this.cursorLayer.setCursor(cursor.clientId, { ...cursor, ...pos });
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
    const columns = sheet.columns.map((col) => ({ id: crypto.randomUUID(), title: col.title }));
    const rows = Array.from({ length: sheet.rowCount }, () => ({
      id: crypto.randomUUID(),
      cells: Array<string>(columns.length).fill(''),
    }));
    for (const { row, col, value } of sheet.cells) rows[row].cells[col] = String(value);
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
