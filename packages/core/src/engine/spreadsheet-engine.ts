// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * SpreadsheetEngine — main entry point for the spreadsheet engine.
 *
 * Framework-agnostic. Use directly or via framework wrappers.
 */

import type {
  CellData,
  CellValue,
  CellRange,
  CellMetadata,
  Selection,
  ColumnDef,
} from '../types/interfaces';
import { CanvasManager } from '../renderer/canvas-manager';
import { GridRenderer } from '../renderer/grid-renderer';
import { LayoutEngine } from '../renderer/layout-engine';
import { ViewportManager } from '../renderer/viewport-manager';
import { RenderScheduler } from '../renderer/render-scheduler';
import { DirtyTracker } from '../renderer/dirty-tracker';
import type { DirtyRect } from '../renderer/dirty-tracker';
import { ScrollManager } from '../renderer/scroll-manager';
import type { RenderMode } from '../renderer/render-layer';
import { CellStore, cellInput } from '../model/cell-store';
import { RowStore } from '../model/row-store';
import { EventBus } from '../events/event-bus';
import { EventTranslator } from '../events/event-translator';
import { SelectionManager } from '../selection/selection-manager';
import { KeyboardNavigator } from '../selection/keyboard-navigator';
import { InlineEditor } from '../editing/inline-editor';
import type { EditorCloseReason } from '../editing/inline-editor';
import { CellTypeRegistry } from '../types/cell-type-registry';
import type { SpreadsheetEvents } from '../events/event-types';
import type { CellEvent } from '../events/event-types';
import type { GridMouseEvent, GridKeyboardEvent } from '../events/event-types';
import type { SpreadsheetTheme } from '../themes/theme-types';
import { lightTheme } from '../themes/built-in-themes';
import { CommandManager } from '../commands/command-manager';
import { ResizeColumnCommand } from '../commands/resize-column-command';
import { ResizeRowCommand } from '../commands/resize-row-command';
import type { Command } from '../commands/command';
import { CellEditCommand } from '../commands/cell-edit-command';
import { MergeCellsCommand, UnmergeCellsCommand } from '../commands/merge-commands';
import { ClipboardManager } from '../clipboard/clipboard-manager';
import { ColumnResizeManager } from '../resize/column-resize-manager';
import { RowResizeManager } from '../resize/row-resize-manager';
import { ChangeTracker } from '../tracking/change-tracker';
import { ValidationEngine } from '../validation/validation-engine';
import type { SpreadsheetValidationRule } from '../validation/validation-engine';
import { TooltipManager } from '../tooltip/tooltip-manager';
import { AutofillManager } from '../autofill/autofill-manager';
import { FillHandleLayer } from '../renderer/layers/fill-handle-layer';
import { AriaManager } from '../aria/aria-manager';
import { DataView } from '../dataview/data-view';
import { SortEngine } from '../sort/sort-engine';
import { FilterEngine } from '../filter/filter-engine';
import type { FilterCondition } from '../filter/filter-engine';
import { FilterPanel } from '../filter/filter-panel';
import type { SortColumn, SortDirection } from '../sort/sort-engine';
import { MergeManager } from '../merge/merge-manager';
import type { MergedRegion } from '../types/interfaces';
import { ContextMenuManager } from '../context-menu/context-menu-manager';
import type { ContextMenuItem } from '../context-menu/context-menu-manager';
import { PrintManager } from '../print/print-manager';
import type { SpreadsheetPlugin, PluginAPI } from '../plugins/plugin-types';
import { createDefaultMenuItems } from '../context-menu/default-items';
import { RowGroupManager } from '../grouping/row-group-manager';
import type { RowGroupDef, ColumnAggregate } from '../grouping/row-group-manager';
import { RowGroupToggleLayer } from '../renderer/layers/row-group-toggle-layer';
import { AutoRowSizeManager } from '../auto-row-size/auto-row-size-manager';
import type { AutoRowSizeConfig } from '../auto-row-size/auto-row-size-manager';
import { CellTextLayer } from '../renderer/layers/cell-text-layer';
import { ColumnStretchManager } from '../resize/column-stretch-manager';
import { CellEditorRegistry } from '../editing/cell-editor-registry';
import { DatePickerEditor } from '../editing/date-picker-editor';
import { DateTimeEditor } from '../editing/date-time-editor';
import { SelectEditor } from '../editing/select-editor';
import type { CellEditor, CellEditorCommit, CellEditorContext } from '../editing/cell-editor';
import type { SpreadsheetLocale } from '../locale/locale-types';
import { resolveLocale } from '../locale/resolve-locale';
import type { ResolvedLocale } from '../locale/resolve-locale';
import { ImageManager } from '../renderer/image-manager';

// Plugin API implementation for per-plugin state isolation
class SpreadsheetPluginAPI implements PluginAPI {
  readonly engine: SpreadsheetEngine;
  private state = new Map<string, unknown>();

  constructor(engine: SpreadsheetEngine) {
    this.engine = engine;
  }

  getPluginState<T>(key: string): T | undefined {
    return this.state.get(key) as T | undefined;
  }

  setPluginState<T>(key: string, value: T): void {
    this.state.set(key, value);
  }

  /** Clear all state on plugin removal. */
  clearState(): void {
    this.state.clear();
  }
}

/**
 * Configuration for creating a {@link SpreadsheetEngine} instance.
 *
 * @example
 * ```ts
 * const engine = new SpreadsheetEngine({
 *   columns: [
 *     { key: 'name', title: 'Name', width: 200 },
 *     { key: 'age', title: 'Age', width: 80, type: 'number' },
 *   ],
 *   rowCount: 1000,
 *   editable: true,
 * });
 * engine.mount(document.getElementById('grid')!);
 * ```
 */
export interface SpreadsheetEngineConfig {
  /** Column definitions (required). */
  columns: ColumnDef[];
  /** Initial row data keyed by column key. */
  data?: Record<string, unknown>[];
  /** Total row count (default: data.length or 0). */
  rowCount?: number;
  /** Container width (pixels or CSS string). */
  width?: number | string;
  /** Container height (pixels or CSS string). */
  height?: number | string;
  /** Enable inline cell editing (default: false). */
  editable?: boolean;
  /** Enable column header click-to-sort (default: false). */
  sortable?: boolean;
  /** Number of rows frozen at top. */
  frozenRows?: number;
  /** Number of columns frozen at left. */
  frozenColumns?: number;
  /** Default row height in pixels. */
  rowHeight?: number;
  /** Header row height in pixels. */
  headerHeight?: number;
  /** Show grid lines between cells (default: true). */
  showGridLines?: boolean;
  /** Show row number column at left edge (default: true). */
  showRowNumbers?: boolean;
  /** Show column header row at top edge (default: true). */
  showColumnHeaders?: boolean;
  /** Clip grid lines to the last data row/column boundary instead of extending to canvas edges (default: false). */
  clipGridLinesToData?: boolean;
  /** Visual theme (default: lightTheme). */
  theme?: SpreadsheetTheme;
  /** Enable automatic row height based on cell content (default: false). */
  autoRowHeight?: boolean | AutoRowSizeConfig;
  /** Stretch columns to fill container width. 'all' distributes evenly, 'last' stretches last column. */
  stretchColumns?: 'all' | 'last';
  /** Locale for built-in UI strings. Defaults to English. */
  locale?: SpreadsheetLocale;
}

export class SpreadsheetEngine {
  private config: SpreadsheetEngineConfig;
  private canvasManager: CanvasManager | null = null;
  private gridRenderer: GridRenderer | null = null;
  private layoutEngine: LayoutEngine | null = null;
  private viewportManager: ViewportManager | null = null;
  private renderScheduler: RenderScheduler | null = null;
  private imageManager: ImageManager;
  private dirtyTracker: DirtyTracker | null = null;
  private scrollManager: ScrollManager | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private eventBus: EventBus;
  private eventTranslator: EventTranslator | null = null;
  private selectionManager: SelectionManager;
  private keyboardNavigator: KeyboardNavigator | null = null;
  private inlineEditor: InlineEditor | null = null;
  private cellStore: CellStore;
  private rowStore: RowStore;
  private cellTypeRegistry: CellTypeRegistry;
  private commandManager: CommandManager;
  private clipboardManager: ClipboardManager | null = null;
  private columnResizeManager: ColumnResizeManager | null = null;
  private rowResizeManager: RowResizeManager | null = null;
  private changeTracker: ChangeTracker;
  private validationEngine: ValidationEngine;
  private dataView: DataView;
  private sortEngine: SortEngine;
  private filterEngine: FilterEngine;
  private filterPanel: FilterPanel | null = null;
  private tooltipManager: TooltipManager | null = null;
  private autofillManager: AutofillManager | null = null;
  private mergeManager: MergeManager;
  private rowGroupManager: RowGroupManager;
  private contextMenuManager: ContextMenuManager | null = null;
  private ariaManager: AriaManager | null = null;
  private printManager: PrintManager | null = null;
  private autoRowSizeManager: AutoRowSizeManager | null = null;
  private columnStretchManager: ColumnStretchManager | null = null;
  private cellEditorRegistry: CellEditorRegistry = new CellEditorRegistry();
  // Editors are reused by the registry. Bind callbacks to one opening, not
  // just the editor object or the current occupant of a logical row.
  private activeOverlay: {
    editor: CellEditor;
    row: number;
    col: number;
    physicalRow: number;
    target?: HTMLElement;
  } | null = null;
  /** Guard against infinite measure→render→measure loops. */
  private _inAutoMeasure = false;
  private readonly plugins = new Map<string, SpreadsheetPlugin>();
  private readonly pluginAPIs = new Map<string, SpreadsheetPluginAPI>();
  private _isDraggingSelection = false;
  private mounted = false;
  private currentTheme: SpreadsheetTheme;
  private resolvedLocale: ResolvedLocale;

  constructor(config: SpreadsheetEngineConfig) {
    this.config = config;
    this.currentTheme = config.theme ?? lightTheme;
    this.resolvedLocale = resolveLocale(config.locale);
    this.cellStore = new CellStore();
    this.rowStore = new RowStore();
    this.eventBus = new EventBus();
    this.cellTypeRegistry = new CellTypeRegistry();

    // Create ImageManager for async image loading
    this.imageManager = new ImageManager({
      onLoad: () => {
        if (this.renderScheduler) this.renderScheduler.requestRender();
      },
    });

    // Create DataView for logical↔physical row mapping
    const rowCount = config.rowCount ?? config.data?.length ?? 0;
    this.dataView = new DataView({ totalRowCount: rowCount });

    // Create SortEngine for column sorting
    this.sortEngine = new SortEngine({
      cellStore: this.cellStore,
      totalRowCount: rowCount,
    });

    // Create FilterEngine for row filtering
    this.filterEngine = new FilterEngine({
      cellStore: this.cellStore,
      totalRowCount: rowCount,
    });

    // Create MergeManager for merged cells
    this.mergeManager = new MergeManager();

    // Create RowGroupManager for row grouping
    this.rowGroupManager = new RowGroupManager();
    this.rowGroupManager.setCellStore(this.cellStore);
    this.rowGroupManager.setLocale(this.resolvedLocale);

    // Apply format locale to cell type registry
    if (this.resolvedLocale.formatLocale) {
      this.cellTypeRegistry.setFormatLocale(this.resolvedLocale.formatLocale);
    }

    // Create change tracker and validation engine early (before commands)
    this.changeTracker = new ChangeTracker({
      cellStore: this.cellStore,
      eventBus: this.eventBus,
    });
    this.validationEngine = new ValidationEngine({
      cellStore: this.cellStore,
      eventBus: this.eventBus,
    });

    this.commandManager = new CommandManager({
      historyLimit: 100,
      onAfterExecute: (command) => {
        this.changeTracker.handleCommandExecute(command);
        this.runValidationAfterCommand(command);
      },
      onAfterUndo: (command) => {
        this.changeTracker.handleCommandUndo(command);
        this.runValidationAfterCommand(command);
      },
      onAfterRedo: (command) => {
        this.changeTracker.handleCommandRedo(command);
        this.runValidationAfterCommand(command);
      },
      onHistoryApplied: (command, direction) => {
        if (command instanceof ResizeColumnCommand) this.columnResizeManager?.cancelReplacedWidth(command.colIndex);
        if (command instanceof ResizeRowCommand) this.rowResizeManager?.cancelReplacedHeight(command.rowIndex);
        // Hosts record the restored input before plugins recalculate its value.
        const event = direction === 'undo' ? 'commandUndo' : 'commandRedo';
        this.eventBus.emit(event, { description: command.description });
        this.syncResizedGrid();
      },
    });

    const visibleColumns = config.columns.filter((c) => !c.hidden);
    this.selectionManager = new SelectionManager({
      rowCount,
      colCount: visibleColumns.length,
      onChange: (selection, previousSelection) => {
        this.eventBus.emit('selectionChange', { selection, previousSelection });
        if (this.dirtyTracker) {
          this.dirtyTracker.markDirty('full');
        }
        if (this.renderScheduler) {
          this.renderScheduler.requestRender();
        }
      },
    });
  }

  mount(container: HTMLElement): void {
    if (this.mounted) {
      this.destroy();
    }

    this.mounted = true;

    const theme = this.config.theme ?? lightTheme;
    const data = this.config.data ?? [];
    const showRowNumbers = this.config.showRowNumbers ?? true;
    const showColumnHeaders = this.config.showColumnHeaders ?? true;
    const rowCount = this.config.rowCount ?? data.length;

    // Populate CellStore from data array
    if (data.length > 0) {
      const columnKeys = this.config.columns.map((col) => col.key);
      this.cellStore.bulkLoad(data, columnKeys);
    }

    // Capture baseline for change tracking after initial data load
    this.changeTracker.captureBaseline();

    // Extract validation rules from column definitions
    for (let colIdx = 0; colIdx < this.config.columns.length; colIdx++) {
      const col = this.config.columns[colIdx];
      if (col.validation && col.validation.length > 0) {
        this.validationEngine.setColumnRules(colIdx, col.validation);
      }
    }
    // Run initial validation on all loaded data
    if (data.length > 0 && this.validationEngine.hasAnyRules()) {
      this.validationEngine.validateAll(rowCount);
    }

    // Create layout computation layer
    this.layoutEngine = new LayoutEngine({
      columns: this.config.columns,
      rowCount,
      rowHeight: theme.dimensions.rowHeight,
      headerHeight: showColumnHeaders ? theme.dimensions.headerHeight : 0,
      rowNumberWidth: showRowNumbers ? theme.dimensions.rowNumberWidth : 0,
      rowStore: this.rowStore,
    });

    this.viewportManager = new ViewportManager(this.layoutEngine);

    // Create single canvas
    this.canvasManager = new CanvasManager({
      container,
    });

    // Re-render on browser zoom (devicePixelRatio change)
    this.canvasManager.setDprChangeCallback(() => {
      this.handleResize();
    });

    // Create render scheduler and dirty tracker
    this.dirtyTracker = new DirtyTracker();
    this.renderScheduler = new RenderScheduler((ts?: number) => this.executeRender(ts));

    // Wire animation loop to animated decorator presence
    this.cellTypeRegistry.setAnimatedChangeCallback((hasAnimated) => {
      if (this.renderScheduler) {
        this.renderScheduler.setAnimationLoop(hasAnimated);
      }
    });

    this.gridRenderer = new GridRenderer({
      columns: this.config.columns,
      cellStore: this.cellStore,
      dataView: this.dataView,
      rowCount,
      theme,
      showRowNumbers,
      showColumnHeaders,
      showGridLines: this.config.showGridLines ?? true,
      clipGridLinesToData: this.config.clipGridLinesToData ?? false,
      selectionManager: this.selectionManager,
      cellTypeRegistry: this.cellTypeRegistry,
      rowPositions: this.layoutEngine.getRowPositions(),
      rowHeights: this.layoutEngine.getRowHeightsArray(),
    });

    // Wire merge manager into render pipeline
    this.gridRenderer.setMergeManager(this.mergeManager);
    this.gridRenderer.setLocale(this.resolvedLocale);

    // Create auto row size manager if enabled
    if (this.config.autoRowHeight) {
      const autoConfig =
        typeof this.config.autoRowHeight === 'object' ? this.config.autoRowHeight : {};
      this.autoRowSizeManager = new AutoRowSizeManager(
        {
          ...autoConfig,
          minRowHeight: autoConfig.minRowHeight ?? theme.dimensions.rowHeight,
        },
        (updates) => this.setAutoRowHeights(updates),
      );

      // Register render layers that can measure heights
      const cellTextLayer = this.gridRenderer.getLayer(CellTextLayer);
      if (cellTextLayer) {
        this.autoRowSizeManager.setLayers([cellTextLayer]);
      }
    }

    // Create scroll manager for native scrollbar behavior
    this.scrollManager = new ScrollManager({
      container,
      totalWidth: this.layoutEngine.totalWidth,
      totalHeight: this.layoutEngine.totalHeight,
      onScroll: (_scrollX, _scrollY) => {
        if (this.dirtyTracker) {
          this.dirtyTracker.markDirty('viewport-change');
        }
        if (this.renderScheduler) {
          this.renderScheduler.requestRender();
        }
      },
    });

    // Create event translator for DOM-to-spreadsheet event mapping
    this.eventTranslator = new EventTranslator({
      getHeaderState: col => ({
        sorted: this.sortEngine.sortColumns.some(item => item.col === col),
        filtered: !!this.filterEngine.getColumnFilters(col)?.length,
      }),
      scrollContainer: this.scrollManager.getElement(),
      layoutEngine: this.layoutEngine,
      scrollManager: this.scrollManager,
      eventBus: this.eventBus,
      cellStore: this.cellStore,
      dataView: this.dataView,
      columns: this.config.columns,
      rowGroupManager: this.rowGroupManager,
      cellTypeRegistry: this.cellTypeRegistry,
      getTheme: () => this.currentTheme,
    });
    this.eventTranslator.attach();
    this.eventTranslator.setFrozenConfig(
      this.config.frozenRows ?? 0,
      this.config.frozenColumns ?? 0,
    );

    // Create tooltip manager for error cell hover
    this.tooltipManager = new TooltipManager({
      container,
      eventBus: this.eventBus,
      cellStore: this.cellStore,
      dataView: this.dataView,
      layoutEngine: this.layoutEngine,
      scrollManager: this.scrollManager,
      theme,
    });

    // Create keyboard navigator for arrow/tab/enter/page navigation
    this.keyboardNavigator = new KeyboardNavigator({
      selectionManager: this.selectionManager,
      getVisibleRowCount: () => {
        if (!this.canvasManager || !this.layoutEngine) return 10;
        const viewportHeight = this.canvasManager.getCssHeight();
        const frozenRows = this.config.frozenRows ?? 0;
        const frozenH = frozenRows > 0 ? this.layoutEngine.getFrozenRowsHeight(frozenRows) : 0;
        return Math.floor(
          (viewportHeight - this.layoutEngine.headerHeight - frozenH) / this.layoutEngine.rowHeight,
        );
      },
    });

    // Create inline editor for cell editing
    this.inlineEditor = new InlineEditor({
      isCellEditable: (row, col) => this.isCellEditable(row, col),
      columnTitle: col => this.config.columns.filter(column => !column.hidden)[col]?.title,
      unavailableMessage: () => this.resolvedLocale.aria.editUnavailable,
      container,
      scrollContainer: this.scrollManager.getElement(),
      layoutEngine: this.layoutEngine,
      scrollManager: this.scrollManager,
      cellStore: this.cellStore,
      dataView: this.dataView,
      theme,
      frozenRows: this.config.frozenRows ?? 0,
      frozenColumns: this.config.frozenColumns ?? 0,
      onCommit: this.commitEditorValue,
      onClose: (reason: EditorCloseReason) => {
        // A teardown still notifies draft observers, but must never focus
        // the scroll container that is about to be removed.
        const editor = this.inlineEditor;
        if (editor) this.handleEditorClose(reason, { row: editor.editingRow, col: editor.editingCol });
      },
    });

    // Register built-in DatePicker editor for date columns via CellEditorRegistry
    const datePickerEditor = new DatePickerEditor();
    this.cellEditorRegistry.registerForType(datePickerEditor, 'date', 0);
    const dateTimeEditor = new DateTimeEditor();
    this.cellEditorRegistry.registerForType(dateTimeEditor, 'datetime', 0);
    const selectEditor = new SelectEditor();
    this.cellEditorRegistry.registerForType(selectEditor, 'select', 0);
    this.cellEditorRegistry.setLocale(this.resolvedLocale);

    // Wire merge manager into selection, keyboard navigator, and inline editor
    this.selectionManager.setMergeManager(this.mergeManager);
    this.keyboardNavigator.setMergeManager(this.mergeManager);
    this.inlineEditor.setMergeManager(this.mergeManager);

    // Wire selection and editing events
    this.eventBus.on('gridMouseDown', this.handleGridMouseDown);
    this.eventBus.on('gridMouseMove', this.handleGridMouseMove);
    this.eventBus.on('gridMouseUp', this.handleGridMouseUp);
    this.eventBus.on('gridMouseHover', this.handleGridMouseHover);
    this.eventBus.on('gridKeyDown', this.handleGridKeyDown);
    this.eventBus.on('cellDoubleClick', this.handleCellDoubleClick);
    this.eventBus.on('gridContextMenu', this.handleGridContextMenu);

    // Create filter panel for column filtering UI
    this.filterPanel = new FilterPanel({
      onReturnFocus: () => this.focus(),
      onPointerDismiss: this.resumeAfterPanel,
      frozenColumns: this.config.frozenColumns,
      container,
      scrollContainer: this.scrollManager.getElement(),
      layoutEngine: this.layoutEngine,
      scrollManager: this.scrollManager,
      theme,
      onApply: (col, operator, value, valueTo) => {
        const previous = this.filterEngine.getColumnFilters(col);
        const prior = previous.length === 1 && previous[0].operator === operator ? previous[0] : undefined;
        // A text field must not coerce the unchanged bound of a typed range.
        const next: FilterCondition = { col, operator };
        if (operator !== 'isEmpty' && operator !== 'isNotEmpty') {
          next.value = prior && String(prior.value ?? '') === value ? prior.value : value;
          if (operator === 'between') {
            next.valueTo = prior && String(prior.valueTo ?? '') === (valueTo ?? '') ? prior.valueTo : valueTo;
          }
        }
        this.setColumnFilter(col, [next]);
      },
      onClear: (col) => {
        this.removeColumnFilter(col);
      },
    });
    this.filterPanel.setLocale(this.resolvedLocale);

    // Create clipboard manager for copy/cut/paste
    this.clipboardManager = new ClipboardManager({
      cellStore: this.cellStore,
      dataView: this.dataView,
      selectionManager: this.selectionManager,
      commandManager: this.commandManager,
      eventBus: this.eventBus,
      isEditing: () => this.isEditing,
      isExactText: () => this.inlineEditor?.exactText ?? false,
      isCellEditable: (row: number, col: number) => this.isCellEditable(row, col),
      onDataChange: () => {
        if (this.dirtyTracker) this.dirtyTracker.markDirty('cell-update');
        if (this.renderScheduler) this.renderScheduler.requestRender();
      },
    });
    this.clipboardManager.attach(this.scrollManager.getElement());

    // Create context menu manager for right-click menus
    this.contextMenuManager = new ContextMenuManager({
      onPointerDismiss: this.resumeAfterPanel,
      container,
      engine: this,
      eventBus: this.eventBus,
      theme,
    });
    for (const item of createDefaultMenuItems(this.resolvedLocale)) {
      this.contextMenuManager.registerItem(item);
    }

    // Create ARIA accessibility manager for screen readers
    this.ariaManager = new AriaManager({
      container,
      scrollContainer: this.scrollManager.getElement(),
      eventBus: this.eventBus,
      cellStore: this.cellStore,
      dataView: this.dataView,
      columns: this.config.columns,
      rowCount,
    });
    this.ariaManager.attach();
    this.ariaManager.setLocale(this.resolvedLocale);

    // Create print manager for @media print support
    this.printManager = new PrintManager({
      container,
      cellStore: this.cellStore,
      dataView: this.dataView,
      columns: this.config.columns,
      rowStore: this.rowStore,
      theme: this.currentTheme,
    });
    this.printManager.attach();
    this.printManager.setLocale(this.resolvedLocale);

    // Create column resize manager for drag-to-resize columns
    this.columnResizeManager = new ColumnResizeManager({
      layoutEngine: this.layoutEngine,
      gridGeometry: this.gridRenderer.getGeometry(),
      scrollManager: this.scrollManager,
      commandManager: this.commandManager,
      eventBus: this.eventBus,
      columns: this.config.columns,
      container,
      onResize: () => this.syncResizedGrid(),
    });
    this.columnResizeManager.attach(this.scrollManager.getElement());

    // Hook column resize end into stretch manager
    this.eventBus.on('columnResizeEnd', (event) => {
      if (this.columnStretchManager) {
        this.columnStretchManager.markManualResize(event.colIndex);
        this.applyColumnStretch();
        if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
        if (this.renderScheduler) this.renderScheduler.requestRender();
      }
    });

    // Create row resize manager for drag-to-resize rows
    this.rowResizeManager = new RowResizeManager({
      layoutEngine: this.layoutEngine,
      scrollManager: this.scrollManager,
      commandManager: this.commandManager,
      eventBus: this.eventBus,
      container,
      onResize: () => this.syncResizedGrid(),
    });
    this.rowResizeManager.attach(this.scrollManager.getElement());

    // Create autofill manager for drag-to-fill
    const visibleCols = this.config.columns.filter((c) => !c.hidden);
    this.autofillManager = new AutofillManager({
      cellStore: this.cellStore,
      dataView: this.dataView,
      selectionManager: this.selectionManager,
      layoutEngine: this.layoutEngine,
      scrollManager: this.scrollManager,
      commandManager: this.commandManager,
      eventBus: this.eventBus,
      dirtyTracker: this.dirtyTracker,
      renderScheduler: this.renderScheduler,
      container,
      colCount: visibleCols.length,
      mergeManager: this.mergeManager,
      isCellEditable: (row: number, col: number) => this.isCellEditable(row, col),
    });
    this.autofillManager.attach(this.scrollManager.getElement());

    // Add fill handle layer to render pipeline (after selection overlay)
    this.gridRenderer.addLayer(new FillHandleLayer(this.autofillManager));

    // Add row group toggle layer to render pipeline
    this.gridRenderer.addLayer(new RowGroupToggleLayer(this.rowGroupManager, this.dataView));

    // Observe container resizes to update canvas dimensions
    this.resizeObserver = new ResizeObserver(() => {
      this.handleResize();
    });
    this.resizeObserver.observe(container);

    // Set up column stretch manager if configured
    if (this.config.stretchColumns) {
      this.columnStretchManager = new ColumnStretchManager(
        { mode: this.config.stretchColumns },
        (updates) => {
          if (!this.layoutEngine || !this.gridRenderer) return;
          this.applyColumnWidths(updates);
        },
      );
    }

    // Apply column stretch before first render (needs container width from syncSize)
    this.applyColumnStretch();

    // Initial render
    this.dirtyTracker.markDirty('full');
    this.executeRender();

    this.eventBus.emit('ready');

    // Install any plugins that were registered before mount
    for (const [name, plugin] of this.plugins) {
      const api = this.pluginAPIs.get(name)!;
      plugin.install(api);
    }

    // Start async measurement sweep for off-screen rows
    if (this.autoRowSizeManager) {
      this.startAutoMeasureSweep();

      // Column resize: mark all rows dirty for wrap-enabled columns
      this.eventBus.on('columnResize', (event) => {
        if (!this.autoRowSizeManager) return;
        const col = this.config.columns[event.colIndex];
        if (col?.wrapText) {
          this.autoRowSizeManager.markAllDirty();
          this.startDirtyMeasureSweep();
        }
      });

      // Row manual resize: row now has manual override, auto height is suppressed
      // No action needed — RowStore.setHeight marks it as manual, and
      // measureViewport/startAsyncMeasurement skip manual rows via isManual()
    }
  }

  /**
   * Handle container resize: sync canvas sizes and re-render.
   */
  private handleResize(): void {
    if (!this.mounted || !this.canvasManager) return;

    this.canvasManager.syncSize();

    this.applyColumnStretch();
    this.inlineEditor?.positionTextarea();

    if (this.dirtyTracker) {
      this.dirtyTracker.markDirty('full');
    }

    this.executeRender();
  }

  /** Recalculate column stretch distribution based on current container width. */
  private applyColumnStretch(): void {
    if (!this.columnStretchManager || !this.layoutEngine || !this.canvasManager) return;

    const showRowNumbers = this.config.showRowNumbers ?? true;
    const rowNumberWidth = showRowNumbers ? this.currentTheme.dimensions.rowNumberWidth : 0;
    const containerWidth = this.canvasManager.getCssWidth() - rowNumberWidth;

    this.columnStretchManager.recalculate(
      this.config.columns,
      containerWidth,
      this.config.frozenColumns ?? 0,
      (colIndex) => this.layoutEngine!.getColumnWidth(colIndex),
    );
  }

  /** Handle mouse click for selection. */
  private handleGridMouseDown = (event: GridMouseEvent): void => {
    // Ignore right-click for selection (contextmenu handles it)
    if (event.originalEvent.button === 2) return;

    // If editor is open, commit and close before processing the click
    if (this.inlineEditor?.isEditing) {
      if (!this.inlineEditor.commitAndClose('blur')) { event.originalEvent.preventDefault(); return; }
    }
    // Close overlay editor (date picker, etc.) on grid click
    if (this.activeOverlay?.editor.isOpen) {
      this.activeOverlay.editor.close('blur');
    }

    const { region, row, col, shiftKey, ctrlKey } = event;

    if (region === 'cell') {
      if (shiftKey) {
        this.selectionManager.extendSelection(row, col);
      } else if (ctrlKey) {
        this.selectionManager.addRange(row, col);
      } else {
        this.selectionManager.selectCell(row, col);
      }
      // Start drag selection on cell mousedown
      this._isDraggingSelection = true;
    } else if (region === 'row-number' && row >= 0) {
      this.selectionManager.selectRow(row);
    } else if (region === 'row-group-toggle' && row >= 0) {
      this.handleRowGroupToggle(row);
    } else if (region === 'header-sort-icon' && col >= 0) {
      this.handleHeaderSort(col, event.shiftKey);
    } else if (region === 'header-filter-icon' && col >= 0) {
      this.openFilterPanel(col);
      // Do not move focus back to the grid after the panel chose its control.
      event.originalEvent.preventDefault();
    } else if (region === 'header' && col >= 0) {
      // Plain header click: no sort, no selection (icons handle actions)
    } else if (region === 'corner') {
      this.selectionManager.selectAll();
    }
  };

  /** Handle mouse move for drag selection. */
  private handleGridMouseMove = (event: GridMouseEvent): void => {
    if (!this._isDraggingSelection) return;
    if (event.region !== 'cell' || event.row < 0 || event.col < 0) return;

    this.selectionManager.extendSelection(event.row, event.col);
    this.scrollCellIntoView(event.row, event.col);
  };

  /** Handle mouse up to end drag selection. */
  private handleGridMouseUp = (_event: GridMouseEvent): void => {
    this._isDraggingSelection = false;
  };

  /** Handle mouse hover for cursor changes on header icons and sub-cell hit zones. */
  private handleGridMouseHover = (event: GridMouseEvent): void => {
    const el = this.scrollManager?.getElement();
    if (!el) return;
    if (
      event.region === 'header-sort-icon' ||
      event.region === 'header-filter-icon' ||
      event.region === 'row-group-toggle'
    ) {
      el.style.cursor = 'pointer';
    } else if (event.hitZoneCursor) {
      el.style.cursor = event.hitZoneCursor;
    } else {
      el.style.cursor = '';
    }
  };

  // A pointerdown inside the grid can start a resize, a hold, a selection
  // or nothing. Give the keyboard back before handling the gesture.
  // Only the gesture handler knows whether it chose a new target.
  private resumeAfterPanel = (event: MouseEvent): void => {
    const grid = this.getScrollContainer();
    if (grid && event.composedPath().includes(grid)) this.focus();
  };

  /** Handle right-click — context menu manager handles this via eventBus subscription. */
  private handleGridContextMenu = (_event: GridMouseEvent): void => {
    // Context menu is handled by ContextMenuManager (subscribed to gridContextMenu).
    // Close filter panel if open.
    this.filterPanel?.close();
  };

  /** Handle keyboard navigation and selection shortcuts. */
  private handleGridKeyDown = (event: GridKeyboardEvent): void => {
    // The active cell editor handles its own keyboard events.
    if (this.isEditing) return;

    const keyLower = event.key.toLowerCase();

    // Undo: Ctrl+Z (without Shift)
    if (event.ctrlKey && keyLower === 'z' && !event.shiftKey) {
      event.originalEvent.preventDefault();
      this.commandManager.undo();
      return;
    }

    // Redo: Ctrl+Y or Ctrl+Shift+Z
    if (
      (event.ctrlKey && keyLower === 'y' && !event.shiftKey) ||
      (event.ctrlKey && keyLower === 'z' && event.shiftKey)
    ) {
      event.originalEvent.preventDefault();
      this.commandManager.redo();
      return;
    }

    if (!this.dataView.visibleRowCount) return;

    // F2 opens editor on active cell
    if (event.key === 'F2') {
      event.originalEvent.preventDefault();
      const { row, col } = this.selectionManager.getSelection().activeCell;
      this.openCellEditor(row, col);
      return;
    }

    if (!this.keyboardNavigator) return;

    const newCell = this.keyboardNavigator.handleKeyDown(event);
    if (newCell) {
      this.scrollCellIntoView(newCell.row, newCell.col);
      return;
    }

    // Type-to-edit: printable character (not Ctrl+key) opens editor with that character
    // Overlay editors (date picker, etc.) use structured input, not free-text
    if (!event.ctrlKey && event.key.length === 1 && this.inlineEditor) {
      const { row, col } = this.selectionManager.getSelection().activeCell;
      if (!this.isCellEditable(row, col)) return;
      event.originalEvent.preventDefault();
      const visibleCols = this.config.columns.filter((c) => !c.hidden);
      const column = visibleCols[col];
      const physRow = this.dataView.getPhysicalRow(row);
      const cellData = this.cellStore.get(physRow, col);
      const value = cellData?.value ?? null;
      if (column && this.cellEditorRegistry.resolve(column, value)) {
        this.openCellEditor(row, col);
      } else {
        this.inlineEditor.open(row, col, event.key);
      }
    }
  };

  /** Handle double-click to open editor. */
  private handleCellDoubleClick = (event: CellEvent): void => {
    if (event.hitZone) return;
    this.openCellEditor(event.row, event.col);
  };

  private commitEditorValue: CellEditorCommit = (row, col, oldValue, newValue) => {
    // The editor and cellChange retain the opening value for conflict checks.
    // Undo must restore the actual input displaced by this commit.
    const physicalRow = this.dataView.getPhysicalRow(row);
    const previous = cellInput(this.cellStore.get(physicalRow, col));
    const command = new CellEditCommand(this.cellStore, physicalRow, col, previous, newValue);
    this.commandManager.execute(command);
    this.eventBus.emit('commandExecute', { description: command.description });

    const column = this.config.columns.filter((c) => !c.hidden)[col];
    if (column) {
      this.eventBus.emit('cellChange', {
        row,
        col,
        value: newValue,
        column,
        oldValue,
        newValue,
        source: 'edit',
      });
    }
    this.dirtyTracker?.markCellDirty(row, col);
    this.renderScheduler?.requestRender();
  };

  /** Handle editor close: navigate and refocus based on close reason. */
  private handleEditorClose(
    reason: EditorCloseReason,
    origin = this.selectionManager.getSelection().activeCell,
  ): void {
    // A scroll can finish editing while a menu, filter or external field
    // owns the keyboard. Only replace focus lost with the removed editor.
    const grid = this.scrollManager?.getElement();
    if (grid && grid.ownerDocument.activeElement === grid.ownerDocument.body) {
      grid.focus({ preventScroll: true });
    }

    const { row, col } = origin;

    // Compute next cell based on reason
    let nextRow = row;
    let nextCol = col;
    switch (reason) {
      case 'enter':
        nextRow = row + 1;
        break;
      case 'shift-enter':
        nextRow = row - 1;
        break;
      case 'tab':
        nextCol = col + 1;
        break;
      case 'shift-tab':
        nextCol = col - 1;
        break;
      default:
        return;
    }

    // Skip over hidden cells in merged regions
    const region = this.mergeManager.getMergedRegion(nextRow, nextCol);
    if (region && (region.startRow !== nextRow || region.startCol !== nextCol)) {
      switch (reason) {
        case 'enter':
          nextRow = region.endRow + 1;
          break;
        case 'shift-enter':
          nextRow = region.startRow - 1;
          break;
        case 'tab':
          nextCol = region.endCol + 1;
          break;
        case 'shift-tab':
          nextCol = region.startCol - 1;
          break;
      }
    }

    this.selectionManager.selectCell(nextRow, nextCol);
    this.scrollCellIntoView(nextRow, nextCol);
  }

  /**
   * Determine whether a cell is editable based on the priority chain:
   * CellData.readOnly > ColumnDef.editable > config.editable.
   */
  isCellEditable(row: number, col: number): boolean {
    if (!Number.isInteger(row) || row < 0 || row >= this.dataView.visibleRowCount) return false;
    const globalEditable = this.config.editable ?? false;
    const visibleCols = this.config.columns.filter((c) => !c.hidden);
    const column = visibleCols[col];
    if (!column) return false;
    const columnEditable = column.editable ?? globalEditable;

    const physRow = this.dataView.getPhysicalRow(row);
    const cellData = this.cellStore.get(physRow, col);
    if (cellData?.readOnly !== undefined) {
      return !cellData.readOnly;
    }

    return columnEditable;
  }

  /**
   * Open the appropriate editor for a cell — overlay editor from registry, or InlineEditor fallback.
   */
  private openCellEditor(row: number, col: number): void {
    // Check editability before opening any editor
    if (!this.isCellEditable(row, col)) return;

    // Close any active editor first
    if (this.inlineEditor?.isEditing) {
      if (!this.inlineEditor.commitAndClose('programmatic')) return;
    }
    if (this.activeOverlay?.editor.isOpen) {
      this.activeOverlay.editor.close('programmatic');
    }

    const visibleCols = this.config.columns.filter((c) => !c.hidden);
    const column = visibleCols[col];
    if (!column) return;

    const physRow = this.dataView.getPhysicalRow(row);
    const cellData = this.cellStore.get(physRow, col);
    const value = cellData?.value ?? null;

    const editor = this.cellEditorRegistry.resolve(column, value);
    if (editor) {
      if (!this.scrollManager || !this.layoutEngine) return;
      const container = this.scrollManager.getElement().parentElement;
      if (!container) return;

      const context: CellEditorContext = {
        row,
        col,
        value,
        column,
        container,
        scrollContainer: this.scrollManager.getElement(),
        layoutEngine: this.layoutEngine,
        scrollManager: this.scrollManager,
        cellStore: this.cellStore,
        dataView: this.dataView,
        theme: this.currentTheme,
        locale: this.resolvedLocale,
        mergeManager: this.mergeManager,
        frozenRows: this.config.frozenRows ?? 0,
        frozenColumns: this.config.frozenColumns ?? 0,
      };

      const opening: NonNullable<typeof this.activeOverlay> = { editor, row, col, physicalRow: physRow };
      this.activeOverlay = opening;
      editor.open(context, (targetRow, targetCol, oldValue, newValue) => {
        if (this.activeOverlay !== opening || targetRow !== row || targetCol !== col) return;
        if (!this.isCellEditable(row, col) || this.dataView.getPhysicalRow(row) !== physRow) return;
        this.commitEditorValue(row, col, oldValue, newValue);
      }, reason => {
        if (this.activeOverlay !== opening) return;
        this.activeOverlay = null;
        this.handleEditorClose(reason, { row, col });
      });
      const target = container.ownerDocument.activeElement;
      if (target instanceof HTMLElement && container.contains(target) && target !== context.scrollContainer) {
        opening.target = target;
      }
    } else {
      // Fallback: InlineEditor (textarea)
      this.inlineEditor?.open(row, col);
    }
  }

  private syncResizedGrid(): void {
    this.syncScrollDimensions();
    this.requestRender();
  }

  /** Keep the overlay and scrolling area on the same layout as the canvas. */
  private syncScrollDimensions(): void {
    if (this.scrollManager && this.layoutEngine) {
      this.scrollManager.updateContentSize(
        this.layoutEngine.totalWidth,
        this.layoutEngine.totalHeight,
      );
    }
    this.inlineEditor?.positionTextarea();
  }

  /**
   * Scroll the viewport so that the given cell is fully visible.
   * Frozen cells are always visible and don't trigger scrolling on their axis.
   */
  private scrollCellIntoView(row: number, col: number): void {
    if (!this.scrollManager || !this.layoutEngine || !this.canvasManager) return;

    const frozenRows = this.config.frozenRows ?? 0;
    const frozenCols = this.config.frozenColumns ?? 0;

    const scrollX = this.scrollManager.scrollX;
    const scrollY = this.scrollManager.scrollY;
    const viewportWidth = this.canvasManager.getCssWidth();
    const viewportHeight = this.canvasManager.getCssHeight();

    const { headerHeight, rowNumberWidth } = this.layoutEngine;

    let newScrollY = scrollY;
    let newScrollX = scrollX;

    // Vertical: skip if cell is in frozen rows (always visible)
    if (row >= frozenRows) {
      const frozenH = frozenRows > 0 ? this.layoutEngine.getFrozenRowsHeight(frozenRows) : 0;
      const cellTop = this.layoutEngine.getRowY(row);
      const cellBottom = cellTop + this.layoutEngine.getRowHeight(row);
      // Scrollable area starts after frozen rows
      const visibleTop = scrollY + frozenH;
      const visibleBottom = scrollY + (viewportHeight - headerHeight);

      if (cellTop < visibleTop) {
        newScrollY = cellTop - frozenH;
      } else if (cellBottom > visibleBottom) {
        newScrollY = cellBottom - (viewportHeight - headerHeight);
      }
    }

    // Horizontal: skip if cell is in frozen columns (always visible)
    if (col >= frozenCols) {
      const frozenW = frozenCols > 0 ? this.layoutEngine.getFrozenColsWidth(frozenCols) : 0;
      const colX = this.layoutEngine.getColumnX(col);
      const colW = this.layoutEngine.getColumnWidth(col);
      const cellLeft = colX;
      const cellRight = colX + colW;
      // Scrollable area starts after frozen columns
      const visibleLeft = scrollX + frozenW;
      const visibleRight = scrollX + (viewportWidth - rowNumberWidth);

      if (cellLeft < visibleLeft) {
        newScrollX = cellLeft - frozenW;
      } else if (cellRight > visibleRight) {
        newScrollX = cellRight - (viewportWidth - rowNumberWidth);
      }
    }

    if (newScrollX !== scrollX || newScrollY !== scrollY) {
      this.scrollManager.scrollTo(newScrollX, newScrollY);
    }
  }

  /** Run validation on cells affected by a command. */
  private runValidationAfterCommand(command: Command): void {
    if (!('affectedCells' in command)) return;
    const cells = (command as { affectedCells: ReadonlyArray<{ row: number; col: number }> })
      .affectedCells;
    for (const { row, col } of cells) {
      if (this.validationEngine.hasRules(row, col)) {
        this.validationEngine.validateCell(row, col);
      }
    }
  }

  destroy(): void {
    // Destroy plugins in reverse installation order
    const pluginNames = Array.from(this.plugins.keys()).reverse();
    for (const name of pluginNames) {
      const plugin = this.plugins.get(name)!;
      plugin.destroy?.();
      const api = this.pluginAPIs.get(name);
      api?.clearState();
    }
    this.plugins.clear();
    this.pluginAPIs.clear();

    this.commandManager.clear();
    this.eventBus.emit('destroy');

    // Destroy auto row size manager
    if (this.autoRowSizeManager) {
      this.autoRowSizeManager.destroy();
      this.autoRowSizeManager = null;
    }

    if (this.columnStretchManager) {
      this.columnStretchManager.destroy();
      this.columnStretchManager = null;
    }

    // Destroy clipboard manager
    if (this.clipboardManager) {
      this.clipboardManager.detach();
      this.clipboardManager = null;
    }

    // Destroy context menu manager
    if (this.contextMenuManager) {
      this.contextMenuManager.destroy();
      this.contextMenuManager = null;
    }

    // Destroy ARIA manager
    if (this.ariaManager) {
      this.ariaManager.detach();
      this.ariaManager = null;
    }

    // Destroy print manager
    if (this.printManager) {
      this.printManager.detach();
      this.printManager = null;
    }

    // Destroy column resize manager
    if (this.columnResizeManager) {
      this.columnResizeManager.detach();
      this.columnResizeManager = null;
    }

    // Destroy row resize manager
    if (this.rowResizeManager) {
      this.rowResizeManager.detach();
      this.rowResizeManager = null;
    }

    // Destroy tooltip manager
    if (this.tooltipManager) {
      this.tooltipManager.destroy();
      this.tooltipManager = null;
    }

    // Destroy autofill manager
    if (this.autofillManager) {
      this.autofillManager.detach();
      this.autofillManager = null;
    }

    // Destroy inline editor
    const inlineEditor = this.inlineEditor;
    this.inlineEditor = null;
    inlineEditor?.destroy();

    // Destroy cell editor registry (all registered editors)
    this.activeOverlay = null;
    this.cellEditorRegistry.destroy();

    // Destroy filter panel
    if (this.filterPanel) {
      this.filterPanel.destroy();
      this.filterPanel = null;
    }

    // Unsubscribe event handlers
    this.eventBus.off('gridMouseDown', this.handleGridMouseDown);
    this.eventBus.off('gridMouseMove', this.handleGridMouseMove);
    this.eventBus.off('gridMouseUp', this.handleGridMouseUp);
    this.eventBus.off('gridKeyDown', this.handleGridKeyDown);
    this.eventBus.off('cellDoubleClick', this.handleCellDoubleClick);
    this.eventBus.off('gridContextMenu', this.handleGridContextMenu);

    if (this.eventTranslator) {
      this.eventTranslator.detach();
      this.eventTranslator = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.renderScheduler) {
      this.renderScheduler.cancel();
      this.renderScheduler = null;
    }
    if (this.scrollManager) {
      this.scrollManager.destroy();
      this.scrollManager = null;
    }
    if (this.canvasManager) {
      this.canvasManager.destroy();
      this.canvasManager = null;
    }

    // Clean up image manager cache
    this.imageManager.clear();

    // Disconnect animated decorator callback to avoid stale references
    this.cellTypeRegistry.setAnimatedChangeCallback(null);

    this.gridRenderer = null;
    this.layoutEngine = null;
    this.viewportManager = null;
    this.dirtyTracker = null;
    this.keyboardNavigator = null;
    this.eventBus.destroy();
    this.mounted = false;
  }

  // Data API
  getCell(row: number, col: number): CellData | undefined {
    return this.cellStore.get(this.dataView.getPhysicalRow(row), col);
  }

  setCell(row: number, col: number, value: CellValue): void {
    this.cellStore.setValue(this.dataView.getPhysicalRow(row), col, value);
    if (this.dirtyTracker) {
      this.dirtyTracker.markCellDirty(row, col);
    }
    // Mark row dirty for auto row height re-measurement
    if (this.autoRowSizeManager) {
      this.autoRowSizeManager.markDirtyRows([row]);
    }
    if (this.renderScheduler) {
      this.renderScheduler.requestRender();
    }
  }

  getCellStore(): CellStore {
    return this.cellStore;
  }

  /**
   * Bulk load complete CellData objects from a 2D array.
   * Position `[i][j]` maps to row `(startRow + i)`, column `j`.
   * Stores value, type, style, metadata, and custom fields in one pass.
   * Null/undefined entries are skipped (sparse data supported).
   *
   * @param data - 2D array of CellData objects (rows × columns)
   * @param startRow - Row offset for the first row of data (default: 0)
   */
  bulkLoadCellData(
    data: ReadonlyArray<ReadonlyArray<CellData | null | undefined>>,
    startRow = 0,
  ): void {
    this.invalidateRowTargets(startRow, startRow + data.length);
    this.cellStore.bulkLoadCellData(data, startRow);
    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.autoRowSizeManager) {
      const rows: number[] = [];
      for (let i = 0; i < data.length; i++) {
        rows.push(startRow + i);
      }
      this.autoRowSizeManager.markDirtyRows(rows);
    }
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  getRowStore(): RowStore {
    return this.rowStore;
  }

  /**
   * Set the height of a specific row. Updates layout and triggers re-render.
   */
  setRowHeight(row: number, height: number): void {
    this.rowResizeManager?.cancelReplacedHeight(row);
    this.rowStore.setHeight(row, height);
    if (this.layoutEngine) {
      this.layoutEngine.setRowHeight(row, height);
    }
    this.syncScrollDimensions();
    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  /**
   * Set auto-measured row heights in batch. Only updates rows without manual overrides.
   * Uses batch layout update for O(n) instead of O(n²) position recomputation.
   * Applies scroll compensation when heights change above the viewport.
   */
  setAutoRowHeights(updates: Map<number, number>): void {
    const changed = this.rowStore.setAutoHeightsBatch(updates, this.layoutEngine?.rowHeight ?? 28);
    if (changed.size === 0) return;

    // Scroll compensation: record position of top visible row before layout change
    const scrollY = this.scrollManager?.scrollY ?? 0;
    let anchorRow = -1;
    let anchorOldY = 0;
    if (this.layoutEngine && this.viewportManager && scrollY > 0) {
      anchorRow = this.layoutEngine.getRowAtY(scrollY);
      if (anchorRow >= 0) {
        anchorOldY = this.layoutEngine.getRowY(anchorRow);
      }
    }

    if (this.layoutEngine) {
      // Build layout updates from changed rows (effective heights)
      const layoutUpdates = new Map<number, number>();
      for (const row of changed) {
        layoutUpdates.set(row, this.rowStore.getHeight(row, this.layoutEngine.rowHeight));
      }
      this.rowResizeManager?.cancelReplacedHeight(layoutUpdates);
      this.layoutEngine.setRowHeightsBatch(layoutUpdates);
    }
    this.syncScrollDimensions();

    // Scroll compensation: adjust scroll position if anchor row shifted
    if (anchorRow >= 0 && this.layoutEngine && this.scrollManager) {
      const anchorNewY = this.layoutEngine.getRowY(anchorRow);
      const delta = anchorNewY - anchorOldY;
      if (Math.abs(delta) > 0.5) {
        this.scrollManager.scrollTo(this.scrollManager.scrollX, scrollY + delta);
      }
    }

    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  /**
   * Start async row height measurement sweep for all off-screen rows.
   * Uses requestIdleCallback to avoid blocking the main thread.
   */
  private startAutoMeasureSweep(): void {
    if (!this.autoRowSizeManager || !this.gridRenderer || !this.layoutEngine) return;

    const totalRows = this.layoutEngine.rowCount;
    this.autoRowSizeManager.startAsyncMeasurement(
      totalRows,
      this.buildAutoMeasureContext(),
      this.rowStore,
    );
  }

  /**
   * Start async measurement only for dirty rows.
   * More efficient than full sweep when a few rows changed (e.g. cell edit).
   */
  private startDirtyMeasureSweep(): void {
    if (!this.autoRowSizeManager || !this.gridRenderer || !this.layoutEngine) return;

    if (this.autoRowSizeManager.isAllDirty) {
      // Full sweep needed (e.g. theme/font change)
      this.startAutoMeasureSweep();
      return;
    }

    if (!this.autoRowSizeManager.hasDirtyRows) return;

    this.autoRowSizeManager.startDirtyMeasurement(this.buildAutoMeasureContext(), this.rowStore);
  }

  /** Build a RenderContext factory for auto row height measurement. */
  private buildAutoMeasureContext(): (
    startRow: number,
    endRow: number,
  ) => import('../renderer/render-layer').RenderContext | null {
    const geometry = this.gridRenderer!.getGeometry();
    const visibleColCount = this.config.columns.filter((c) => !c.hidden).length;

    return (startRow: number, endRow: number) => {
      if (!this.canvasManager || !this.gridRenderer) return null;
      const ctx = this.canvasManager.getContext();
      const viewport: import('../renderer/viewport-manager').ViewportRange = {
        startRow,
        endRow,
        startCol: 0,
        endCol: visibleColCount - 1,
        visibleRowCount: endRow - startRow + 1,
        visibleColCount,
      };
      return {
        ctx,
        geometry,
        theme: this.currentTheme,
        canvasWidth: this.canvasManager.getCssWidth(),
        canvasHeight: this.canvasManager.getCssHeight(),
        viewport,
        scrollX: 0,
        scrollY: 0,
        renderMode: 'full' as import('../renderer/render-layer').RenderMode,
        paneRegion: 'full' as import('../renderer/render-layer').PaneRegion,
        mergeManager: this.mergeManager,
      };
    };
  }

  /**
   * Notify auto row size manager that specific rows need re-measurement.
   * Triggers async dirty measurement if auto row height is enabled.
   */
  markAutoRowHeightDirty(rows: number[]): void {
    if (!this.autoRowSizeManager || rows.length === 0) return;
    this.autoRowSizeManager.markDirtyRows(rows);
    this.startDirtyMeasureSweep();
  }

  /**
   * Notify auto row size manager that all rows need re-measurement.
   * Used for theme/font changes that affect all row heights.
   */
  markAllAutoRowHeightDirty(): void {
    if (!this.autoRowSizeManager) return;
    this.autoRowSizeManager.markAllDirty();
    this.startAutoMeasureSweep();
  }

  /** Get the auto row size manager instance (null if autoRowHeight is disabled). */
  getAutoRowSizeManager(): AutoRowSizeManager | null {
    return this.autoRowSizeManager;
  }

  // Command API
  getCommandManager(): CommandManager {
    return this.commandManager;
  }

  // Selection API
  getSelection(): Selection {
    return this.selectionManager.getSelection();
  }

  selectCell(row: number, col: number): void {
    this.selectionManager.selectCell(row, col);
  }

  getSelectionManager(): SelectionManager {
    return this.selectionManager;
  }

  getKeyboardNavigator(): KeyboardNavigator | null {
    return this.keyboardNavigator;
  }

  // Resize API
  resize(): void {
    this.handleResize();
  }

  // Scroll API
  scrollTo(x: number, y: number): void {
    if (this.scrollManager) {
      this.scrollManager.scrollTo(x, y);
    }
  }

  getVisibleRange(): CellRange {
    if (!this.viewportManager || !this.canvasManager) {
      return { startRow: 0, startCol: 0, endRow: 0, endCol: 0 };
    }

    const scrollX = this.scrollManager?.scrollX ?? 0;
    const scrollY = this.scrollManager?.scrollY ?? 0;

    const range = this.viewportManager.computeVisibleRange(
      scrollX,
      scrollY,
      this.canvasManager.getCssWidth(),
      this.canvasManager.getCssHeight(),
    );

    return {
      startRow: range.startRow,
      startCol: range.startCol,
      endRow: range.endRow,
      endCol: range.endCol,
    };
  }

  /**
   * Request a render on the next animation frame.
   * Multiple calls are coalesced into a single render.
   */
  render(): void {
    if (!this.mounted) return;

    if (this.dirtyTracker) {
      this.dirtyTracker.markDirty('full');
    }

    if (this.renderScheduler) {
      this.renderScheduler.requestRender();
    } else {
      this.executeRender();
    }
  }

  /**
   * Execute the actual render. Called by RenderScheduler or directly.
   */
  private executeRender(timestamp?: number): void {
    if (!this.mounted || !this.canvasManager || !this.gridRenderer || !this.viewportManager) return;

    // Flush dirty cells before flushing regions (flushCells reads region state)
    let dirtyCells: import('../renderer/dirty-tracker').DirtyCell[] | null = null;
    if (this.dirtyTracker) {
      dirtyCells = this.dirtyTracker.flushCells();
      const dirtyRegions = this.dirtyTracker.flush();
      if (dirtyRegions.has('full') || dirtyRegions.has('cell-update')) {
        this.gridRenderer.invalidateFrozenCache();
      }
    }

    const width = this.canvasManager.getCssWidth();
    const height = this.canvasManager.getCssHeight();

    // Get current scroll position
    const scrollX = this.scrollManager?.scrollX ?? 0;
    const scrollY = this.scrollManager?.scrollY ?? 0;

    // Compute visible cell range from actual scroll position
    const viewport = this.viewportManager.computeVisibleRange(scrollX, scrollY, width, height);

    // Always render in full mode (ScrollVelocityTracker removed — benchmark showed <0.3% FPS difference)
    const renderMode: RenderMode = 'full';

    // Set frozen pane config if applicable
    const frozenRows = this.config.frozenRows ?? 0;
    const frozenColumns = this.config.frozenColumns ?? 0;

    if ((frozenRows > 0 || frozenColumns > 0) && this.layoutEngine) {
      const frozenRanges = this.viewportManager.computeFrozenRanges(
        scrollX,
        scrollY,
        width,
        height,
        frozenRows,
        frozenColumns,
      );
      this.gridRenderer.setFrozenConfig({
        frozenRows,
        frozenColumns,
        layoutEngine: this.layoutEngine,
        frozenRanges,
      });
    } else {
      this.gridRenderer.setFrozenConfig(undefined);
    }

    // Pass single canvas context
    const ctx = this.canvasManager.getContext();

    // Partial render if only specific cells changed (no scroll/resize/theme)
    if (dirtyCells && this.gridRenderer) {
      const dirtyRects = this.computeDirtyRects(dirtyCells, scrollX, scrollY);
      if (dirtyRects.length > 0) {
        this.gridRenderer.renderPartial(
          ctx,
          viewport,
          width,
          height,
          scrollX,
          scrollY,
          dirtyRects,
          renderMode,
          timestamp,
        );
        return;
      }
    }

    this.gridRenderer.render(ctx, viewport, width, height, scrollX, scrollY, renderMode, timestamp);

    // Post-render: measure visible rows for auto row height
    this.autoMeasureViewport(ctx, viewport, width, height, scrollX, scrollY);
  }

  /**
   * Measure visible row heights after render and apply auto heights.
   * Uses a guard flag to prevent infinite measure→render→measure loops.
   */
  private autoMeasureViewport(
    ctx: CanvasRenderingContext2D,
    viewport: import('../renderer/viewport-manager').ViewportRange,
    canvasWidth: number,
    canvasHeight: number,
    scrollX: number,
    scrollY: number,
  ): void {
    if (!this.autoRowSizeManager || this._inAutoMeasure || !this.gridRenderer) return;

    this._inAutoMeasure = true;
    try {
      const geometry = this.gridRenderer.getGeometry();
      const rc: import('../renderer/render-layer').RenderContext = {
        ctx,
        geometry,
        theme: this.currentTheme,
        canvasWidth,
        canvasHeight,
        viewport,
        scrollX,
        scrollY,
        renderMode: 'full',
        paneRegion: 'full',
        mergeManager: this.mergeManager,
      };
      this.autoRowSizeManager.measureViewport(rc, this.rowStore);
    } finally {
      this._inAutoMeasure = false;
    }
  }

  /**
   * Convert dirty cell coordinates to pixel rectangles for partial rendering.
   * Each cell rect includes 1px padding for grid lines on all sides.
   */
  private computeDirtyRects(
    cells: import('../renderer/dirty-tracker').DirtyCell[],
    scrollX: number,
    scrollY: number,
  ): DirtyRect[] {
    if (!this.gridRenderer) return [];

    const geometry = this.gridRenderer.getGeometry();
    const headerHeight = geometry.headerHeight;
    const rnWidth = geometry.rowNumberWidth;
    const colRects = geometry.computeColumnRects();
    const rects: DirtyRect[] = [];

    for (const { row, col } of cells) {
      if (col < 0 || col >= colRects.length) continue;

      const cr = colRects[col];
      const rowY = geometry.getRowY(row);
      const rowH = geometry.getRowHeight(row);

      // Compute pixel position with scroll offset, padded by 1px for grid lines
      const x = Math.max(rnWidth, cr.x - scrollX - 1);
      const y = Math.max(headerHeight, headerHeight + rowY - scrollY - 1);
      const right = cr.x + cr.width - scrollX + 1;
      const bottom = headerHeight + rowY + rowH - scrollY + 1;

      if (right <= rnWidth || bottom <= headerHeight) continue; // off-screen
      rects.push({ x, y, width: right - x, height: bottom - y });
    }

    return rects;
  }

  // Event API
  on<K extends keyof SpreadsheetEvents>(event: K, handler: SpreadsheetEvents[K]): void;
  on(event: string, handler: (...args: unknown[]) => void): void;
  on(event: string, handler: (...args: unknown[]) => void): void {
    this.eventBus.on(event, handler);
  }

  off<K extends keyof SpreadsheetEvents>(event: K, handler: SpreadsheetEvents[K]): void;
  off(event: string, handler: (...args: unknown[]) => void): void;
  off(event: string, handler: (...args: unknown[]) => void): void {
    this.eventBus.off(event, handler);
  }

  getEventBus(): EventBus {
    return this.eventBus;
  }

  getConfig(): SpreadsheetEngineConfig {
    return this.config;
  }

  getCanvasElement(): HTMLCanvasElement | null {
    return this.canvasManager?.getCanvas() ?? null;
  }

  getLayoutEngine(): LayoutEngine | null {
    return this.layoutEngine;
  }

  /** Project host layout without adding a resize command to local history. */
  applyColumnWidths(widths: Map<number, number>): void {
    if (!this.layoutEngine || !this.gridRenderer) return;
    this.columnResizeManager?.cancelReplacedWidth(widths);
    this.layoutEngine.setColumnWidthsBatch(widths);
    for (const [col, width] of widths) this.gridRenderer.getGeometry().setColumnWidth(col, width);
    this.syncResizedGrid();
  }

  getViewportManager(): ViewportManager | null {
    return this.viewportManager;
  }

  getDirtyTracker(): DirtyTracker | null {
    return this.dirtyTracker;
  }

  getScrollManager(): ScrollManager | null {
    return this.scrollManager;
  }

  /**
   * Convenience method that returns the scroll container DOM element directly.
   * Equivalent to `getScrollManager()?.getElement() ?? null`.
   */
  getScrollContainer(): HTMLDivElement | null {
    return this.scrollManager?.getElement() ?? null;
  }

  /** Resume the open draft, or return keyboard input to the grid. */
  focus(): void {
    if (this.inlineEditor?.isEditing) return this.inlineEditor.focus();
    const overlay = this.activeOverlay;
    if (overlay?.editor.isOpen) {
      const target = overlay.editor.keyboardTarget ?? overlay.target;
      if (target?.isConnected) {
        // Some controls select their whole value on focus. A temporary
        // panel should leave the caret where the user was editing.
        const input = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
        const start = input?.selectionStart;
        const end = input?.selectionEnd;
        const direction = input?.selectionDirection;
        target.focus({ preventScroll: true });
        if (target.ownerDocument.activeElement === target) {
          if (input && start != null && end != null) input.setSelectionRange(start, end, direction ?? 'none');
          return;
        }
      }
      // A custom editor may have removed the control that received focus.
      // Do not leave an unreachable dialog blocking grid keyboard commands.
      this.discardOverlay();
    }
    this.getScrollContainer()?.focus({ preventScroll: true });
  }

  getInlineEditor(): InlineEditor | null {
    return this.inlineEditor;
  }

  /** Whether an inline or overlay editor is open on the current grid. */
  get isEditing(): boolean {
    return !!(this.inlineEditor?.isEditing || this.activeOverlay?.editor.isOpen);
  }

  // Change Tracking API

  /**
   * Set cell status externally (for saving/saved transitions during persistence).
   */
  setCellStatus(
    row: number,
    col: number,
    status: CellMetadata['status'],
    errorMessage?: string,
  ): void {
    const physRow = this.dataView.getPhysicalRow(row);
    this.changeTracker.setCellStatus(physRow, col, status, errorMessage);
    if (this.dirtyTracker) this.dirtyTracker.markCellDirty(row, col);
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  /** Get current status of a cell. */
  getCellStatus(row: number, col: number): CellMetadata['status'] | undefined {
    return this.changeTracker.getCellStatus(this.dataView.getPhysicalRow(row), col);
  }

  /** Get all cells currently marked as changed. */
  getChangedCells(): Array<{ row: number; col: number }> {
    return this.changeTracker.getChangedCells();
  }

  /** Clear all change tracking (call after save). */
  clearChanges(): void {
    this.changeTracker.clearChanges();
    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  /** Get the change tracker instance. */
  getChangeTracker(): ChangeTracker {
    return this.changeTracker;
  }

  // Validation API

  /** Set validation rules for an entire column. */
  setColumnValidation(col: number, rules: SpreadsheetValidationRule[]): void {
    this.validationEngine.setColumnRules(col, rules);
  }

  /** Set validation rules for a specific cell. */
  setCellValidation(row: number, col: number, rules: SpreadsheetValidationRule[]): void {
    this.validationEngine.setCellRules(this.dataView.getPhysicalRow(row), col, rules);
  }

  /** Remove validation rules for a column. */
  removeColumnValidation(col: number): void {
    this.validationEngine.removeColumnRules(col);
  }

  /** Remove validation rules for a specific cell. */
  removeCellValidation(row: number, col: number): void {
    this.validationEngine.removeCellRules(this.dataView.getPhysicalRow(row), col);
  }

  /** Get the validation engine instance. */
  getValidationEngine(): ValidationEngine {
    return this.validationEngine;
  }

  /** Get the data view for logical↔physical row mapping. */
  getDataView(): DataView {
    return this.dataView;
  }

  // --- Sort API ---

  /** Handle header click sort toggle. */
  private handleHeaderSort(col: number, multiColumn: boolean): void {
    const visibleCols = this.config.columns.filter((c) => !c.hidden);
    const colDef = visibleCols[col];
    if (colDef && colDef.sortable === false) return;

    if (this.mergeManager.hasAnyRegions()) {
      this.eventBus.emit('sortRejected', { reason: 'merged-regions-exist' });
      return;
    }

    this.sortEngine.toggleColumn(col, multiColumn);
    this.applyFilterAndSortToDataView();

    this.eventBus.emit('sortChange', { sortColumns: this.sortEngine.sortColumns });

    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Apply filter + sort + row groups pipeline to DataView. Filter first, then sort, then hide collapsed. */
  private applyFilterAndSortToDataView(): void {
    const filtered = this.filterEngine.computeVisibleRows();
    const sorted = this.sortEngine.computeSortedIndices(filtered ?? undefined);

    let indices = sorted ?? filtered;

    // Apply row group collapse filtering
    if (indices && this.rowGroupManager.hasGroups()) {
      indices = this.rowGroupManager.filterCollapsed(indices);
    } else if (!indices && this.rowGroupManager.hasGroups()) {
      // No filter/sort but groups exist — create identity indices, then filter
      const total = this.dataView.totalRowCount;
      const identity: number[] = [];
      for (let i = 0; i < total; i++) identity.push(i);
      indices = this.rowGroupManager.filterCollapsed(identity);
    }

    if (indices) {
      this.dataView.recompute(indices);
    } else {
      this.dataView.reset();
    }

    // Update header sort indicators
    const sortState = new Map<number, SortDirection>();
    for (const sc of this.sortEngine.sortColumns) {
      sortState.set(sc.col, sc.direction);
    }
    this.gridRenderer?.setSortState(sortState);

    // Update header filter indicators
    this.gridRenderer?.setFilterState(this.filterEngine.getFilteredColumns());

    // Update selection bounds for visible row count (after all pipeline stages)
    const visibleRows = this.dataView.visibleRowCount;
    this.selectionManager?.setRowCount(visibleRows);

    // Update layout and scroll dimensions for visible row count
    if (this.layoutEngine) {
      this.layoutEngine.setRowCount(visibleRows);
      this.scrollManager?.updateContentSize(
        this.layoutEngine.totalWidth,
        this.layoutEngine.totalHeight,
      );
    }
    const editor = this.inlineEditor;
    const overlay = this.activeOverlay;
    if (overlay && (overlay.row >= visibleRows || this.dataView.getPhysicalRow(overlay.row) !== overlay.physicalRow)) {
      this.discardOverlay();
    }
    const row = editor?.refreshRow();
    if (editor && row !== undefined) {
      // The active cell anchors subsequent Enter/Tab navigation. Keep a
      // single-cell selection on the draft when the same record moves.
      const selection = this.selectionManager.getSelection();
      if (selection.type === 'cell' && selection.ranges.length <= 1 &&
          (selection.activeCell.row !== row || selection.activeCell.col !== editor.editingCol)) {
        this.selectionManager.selectCell(row, editor.editingCol);
      }
    }
  }

  /** Sort by columns programmatically. */
  sortBy(columns: SortColumn[]): void {
    if (this.mergeManager.hasAnyRegions()) {
      this.eventBus.emit('sortRejected', { reason: 'merged-regions-exist' });
      return;
    }
    this.sortEngine.setSortColumns(columns);
    this.applyFilterAndSortToDataView();
    this.eventBus.emit('sortChange', { sortColumns: this.sortEngine.sortColumns });
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Clear all sorting. */
  clearSort(): void {
    this.sortEngine.clearSort();
    this.applyFilterAndSortToDataView();
    this.eventBus.emit('sortChange', { sortColumns: [] });
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Get current sort columns. */
  getSortColumns(): readonly SortColumn[] {
    return this.sortEngine.sortColumns;
  }

  /** Get the sort engine instance. */
  getSortEngine(): SortEngine {
    return this.sortEngine;
  }

  // ─── Filter API ────────────────────────────────────────────

  /** Set filter conditions for a column. Replaces any existing conditions. */
  setColumnFilter(col: number, conditions: FilterCondition[]): void {
    this.updateFilters(() => this.filterEngine.setColumnFilter(col, conditions));
  }

  /** Apply one complete filter configuration without exposing intermediate states. */
  setFilterConditions(conditions: FilterCondition[]): void {
    this.updateFilters(() => this.filterEngine.setConditions(conditions));
  }

  /** Remove filter from a specific column. */
  removeColumnFilter(col: number): void {
    this.updateFilters(() => this.filterEngine.removeColumnFilter(col));
  }

  /** Clear all filters. */
  clearFilters(): void {
    this.updateFilters(() => this.filterEngine.clearFilters());
  }

  private updateFilters(change: () => void): void {
    const column = this.filterPanel?.currentCol ?? -1;
    const before = column < 0 ? undefined : this.filterEngine.getColumnFilters(column);
    change();
    if (before) {
      // Only a replacement of the condition being edited invalidates its draft.
      const after = this.filterEngine.getColumnFilters(column);
      if (before.length !== after.length || before.some((a,i) => {
        const b = after[i];
        return a.operator !== b.operator || a.value !== b.value || a.valueTo !== b.valueTo ||
          a.values?.length !== b.values?.length || a.values?.some((value,j) => value !== b.values?.[j]);
      })) this.closeFilterPanel();
    }
    this.applyFilterAndSortToDataView();
    this.emitFilterChange();
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Get count of visible (non-filtered) rows. */
  getFilteredRowCount(): number {
    return this.filterEngine.getVisibleRowCount();
  }

  /** Get the filter engine instance. */
  getFilterEngine(): FilterEngine {
    return this.filterEngine;
  }

  /** Open the filter panel for a column. */
  openFilterPanel(col: number): void {
    this.filterPanel?.open(col, this.filterEngine.getColumnFilters(col));
  }

  /** Close the filter panel if open. */
  closeFilterPanel(): void {
    const restore = this.filterPanel?.hasFocus;
    this.filterPanel?.close();
    if (restore) this.focus();
  }

  /** A floating panel can own grid input outside the grid container. */
  get hasPanelFocus(): boolean {
    return !!(this.filterPanel?.hasFocus || this.contextMenuManager?.hasFocus);
  }

  /** Whether the filter panel is currently open. */
  get isFilterPanelOpen(): boolean {
    return this.filterPanel?.isOpen ?? false;
  }

  private emitFilterChange(): void {
    const totalRowCount = this.filterEngine.totalRowCount;
    const visibleRowCount = this.filterEngine.getVisibleRowCount();
    this.eventBus.emit('filterChange', { visibleRowCount, totalRowCount });
  }

  // ─── Merge API ─────────────────────────────────────────────

  /** Merge cells in the given region. Optionally set anchor cell value. Returns false if invalid. */
  mergeCells(region: MergedRegion, value?: CellValue): boolean {
    const frozenRows = this.config.frozenRows ?? 0;
    const frozenCols = this.config.frozenColumns ?? 0;
    const error = this.mergeManager.validateMerge(region, frozenRows, frozenCols);
    if (error) return false;

    const cmd = new MergeCellsCommand(this.mergeManager, this.cellStore, region, value);
    this.commandManager.execute(cmd);
    this.eventBus.emit('commandExecute', { description: cmd.description });
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
    return true;
  }

  /** Unmerge cells starting at the given anchor. Returns false if no merge found. */
  unmergeCells(startRow: number, startCol: number): boolean {
    const existing = this.mergeManager.getMergedRegion(startRow, startCol);
    if (!existing) return false;

    const cmd = new UnmergeCellsCommand(this.mergeManager, this.cellStore, existing);
    this.commandManager.execute(cmd);
    this.eventBus.emit('commandExecute', { description: cmd.description });
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
    return true;
  }

  /** Get the merged region containing the given cell, or null. */
  getMergedRegion(row: number, col: number): MergedRegion | null {
    return this.mergeManager.getMergedRegion(row, col);
  }

  /** Get the MergeManager instance. */
  getMergeManager(): MergeManager {
    return this.mergeManager;
  }

  // ─── Row Group API ────────────────────────────────────────

  /** Define row groups. Replaces all existing groups. Triggers DataView recomputation. */
  setRowGroups(groups: RowGroupDef[]): void {
    this.rowGroupManager.setGroups(groups);
    this.applyFilterAndSortToDataView();
    this.markAllAutoRowHeightDirty();
    this.eventBus.emit('rowGroupChange', { groupHeaders: this.rowGroupManager.getGroupHeaders() });
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Toggle expand/collapse for a group by logical row index. */
  toggleRowGroup(logicalRow: number): void {
    const physRow = this.dataView.getPhysicalRow(logicalRow);
    this.handleRowGroupToggle(logicalRow, physRow);
  }

  /** Expand all row groups. */
  expandAllGroups(): void {
    this.rowGroupManager.expandAll();
    this.applyFilterAndSortToDataView();
    this.markAllAutoRowHeightDirty();
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Collapse all row groups. */
  collapseAllGroups(): void {
    this.rowGroupManager.collapseAll();
    this.applyFilterAndSortToDataView();
    this.markAllAutoRowHeightDirty();
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Clear all row groups. */
  clearRowGroups(): void {
    this.rowGroupManager.clear();
    this.applyFilterAndSortToDataView();
    this.markAllAutoRowHeightDirty();
    this.eventBus.emit('rowGroupChange', { groupHeaders: [] });
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Set aggregate functions for group headers. */
  setGroupAggregates(aggregates: ColumnAggregate[]): void {
    this.rowGroupManager.setAggregates(aggregates);
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  /** Get the RowGroupManager instance. */
  getRowGroupManager(): RowGroupManager {
    return this.rowGroupManager;
  }

  /** Get the CellTypeRegistry instance for registering custom cell types. */
  getCellTypeRegistry(): CellTypeRegistry {
    return this.cellTypeRegistry;
  }

  /** Get the ImageManager for async image loading. */
  getImageManager(): ImageManager {
    return this.imageManager;
  }

  /** Handle row group toggle by logical row (from hit-test). */
  private handleRowGroupToggle(logicalRow: number, physRow?: number): void {
    const phys = physRow ?? this.dataView.getPhysicalRow(logicalRow);
    if (!this.rowGroupManager.isGroupHeader(phys)) return;
    const expanded = this.rowGroupManager.toggleGroup(phys);
    this.applyFilterAndSortToDataView();
    this.markAllAutoRowHeightDirty();
    this.eventBus.emit('rowGroupToggle', { headerRow: phys, expanded });
    this.dirtyTracker?.markDirty('full');
    this.renderScheduler?.requestRender();
  }

  // ─── Clipboard API ─────────────────────────────────────────

  /** Get the ClipboardManager instance. */
  getClipboardManager(): ClipboardManager | null {
    return this.clipboardManager;
  }

  // ─── Context Menu API ──────────────────────────────────────

  /** Get the ContextMenuManager instance. */
  getContextMenuManager(): ContextMenuManager | null {
    return this.contextMenuManager;
  }

  /** Register a context menu item. */
  registerContextMenuItem(item: ContextMenuItem): void {
    this.contextMenuManager?.registerItem(item);
  }

  /** Unregister a context menu item by id. */
  unregisterContextMenuItem(id: string): void {
    this.contextMenuManager?.unregisterItem(id);
  }

  /** Use 'before-cell-text' for backgrounds, even when the plugin bundles a different core. */
  addRenderLayer(layer: import('../renderer/render-layer').RenderLayer, target?: string): void {
    const renderer = this.gridRenderer;
    if (!renderer) return;
    const text = target === 'before-cell-text' ? renderer.getLayer(CellTextLayer) : undefined;
    if (text) renderer.insertLayerBefore(layer, text);
    else renderer.addLayer(layer);
  }

  /** Insert a render layer before an existing layer in the pipeline. */
  insertRenderLayerBefore(
    layer: import('../renderer/render-layer').RenderLayer,
    beforeLayer: import('../renderer/render-layer').RenderLayer,
  ): void {
    this.gridRenderer?.insertLayerBefore(layer, beforeLayer);
  }

  /** Get a render layer by constructor type from the pipeline. */
  getRenderLayer<T extends import('../renderer/render-layer').RenderLayer, Args extends unknown[] = []>(
    layerClass: new (...args: Args) => T,
  ): T | undefined {
    return this.gridRenderer?.getLayer(layerClass);
  }

  /** Remove a render layer from the pipeline. */
  removeRenderLayer(layer: import('../renderer/render-layer').RenderLayer): void {
    this.gridRenderer?.removeLayer(layer);
  }

  /** Request a re-render on the next animation frame. */
  requestRender(): void {
    if (this.renderScheduler) {
      this.dirtyTracker?.markDirty('full');
      this.renderScheduler.requestRender();
    }
  }

  /** Get the merge manager for reading merged regions. */

  // ─── Theme API ─────────────────────────────────────────────

  /** Get the current theme. */
  getTheme(): SpreadsheetTheme {
    return this.currentTheme;
  }

  /** Switch theme at runtime. Propagates to all subsystems and triggers full re-render. */
  setTheme(theme: SpreadsheetTheme): void {
    this.currentTheme = theme;
    this.config = { ...this.config, theme };

    // Propagate to canvas rendering subsystems
    this.gridRenderer?.setTheme(theme);

    // Propagate to DOM overlay subsystems
    this.inlineEditor?.setTheme(theme);
    this.cellEditorRegistry.setTheme(theme);
    this.filterPanel?.setTheme(theme);
    this.contextMenuManager?.setTheme(theme);
    this.tooltipManager?.setTheme(theme);

    // Notify plugins of theme change
    this.eventBus.emit('themeChange', { theme });

    // Theme/font change affects all row heights
    this.markAllAutoRowHeightDirty();

    // Trigger full re-render
    if (this.dirtyTracker) {
      this.dirtyTracker.markDirty('full');
    }
    if (this.renderScheduler) {
      this.renderScheduler.requestRender();
    }
  }

  /** Get the resolved locale (English defaults merged with user-provided locale). */
  getLocale(): ResolvedLocale {
    return this.resolvedLocale;
  }

  /**
   * Get the CellEditorRegistry for registering custom overlay editors.
   * Call before mount() to register editors, or after — editors registered
   * after mount() will be available on next cell open.
   */
  getCellEditorRegistry(): CellEditorRegistry {
    return this.cellEditorRegistry;
  }

  /**
   * Convenience: register a CellEditor for a column type string.
   * Equivalent to getCellEditorRegistry().registerForType(editor, type, priority).
   */
  registerCellEditor(editor: CellEditor, type: string, priority = 0): void {
    this.cellEditorRegistry.registerForType(editor, type, priority);
  }

  /** Switch locale at runtime. Propagates to subsystems that use locale strings. */
  setLocale(locale: SpreadsheetLocale): void {
    this.resolvedLocale = resolveLocale(locale);
    this.config = { ...this.config, locale };

    // Propagate to subsystems
    this.contextMenuManager?.setLocale(this.resolvedLocale);
    this.cellEditorRegistry.setLocale(this.resolvedLocale);
    this.filterPanel?.setLocale(this.resolvedLocale);
    this.gridRenderer?.setLocale(this.resolvedLocale);
    this.rowGroupManager.setLocale(this.resolvedLocale);
    this.ariaManager?.setLocale(this.resolvedLocale);
    this.printManager?.setLocale(this.resolvedLocale);
    if (this.resolvedLocale.formatLocale) {
      this.cellTypeRegistry.setFormatLocale(this.resolvedLocale.formatLocale);
    }

    // Re-render to apply any canvas-drawn locale strings
    if (this.dirtyTracker) {
      this.dirtyTracker.markDirty('full');
    }
    if (this.renderScheduler) {
      this.renderScheduler.requestRender();
    }
  }

  // ─── Plugin API ────────────────────────────────────────────

  /**
   * Install a plugin. Resolves dependencies (all must be installed first).
   * If engine is mounted, calls plugin.install() immediately.
   * If not mounted, install() will be called during mount().
   */
  installPlugin(plugin: SpreadsheetPlugin): void {
    if (this.plugins.has(plugin.name)) {
      throw new Error(`Plugin "${plugin.name}" is already installed`);
    }

    // Verify dependencies are installed
    if (plugin.dependencies) {
      for (const dep of plugin.dependencies) {
        if (!this.plugins.has(dep)) {
          throw new Error(`Plugin "${plugin.name}" requires "${dep}" which is not installed`);
        }
      }
    }

    const api = new SpreadsheetPluginAPI(this);
    this.plugins.set(plugin.name, plugin);
    this.pluginAPIs.set(plugin.name, api);

    // If engine is already mounted, install immediately
    if (this.mounted) {
      plugin.install(api);
    }
  }

  /** Remove a plugin by name. Calls plugin.destroy() if defined. */
  removePlugin(name: string): void {
    const plugin = this.plugins.get(name);
    if (!plugin) return;

    // Check no other plugin depends on this one
    for (const [otherName, other] of this.plugins) {
      if (otherName !== name && other.dependencies?.includes(name)) {
        throw new Error(`Cannot remove plugin "${name}": "${otherName}" depends on it`);
      }
    }

    plugin.destroy?.();
    const api = this.pluginAPIs.get(name);
    api?.clearState();
    this.plugins.delete(name);
    this.pluginAPIs.delete(name);
  }

  /** Get an installed plugin by name. */
  getPlugin(name: string): SpreadsheetPlugin | undefined {
    return this.plugins.get(name);
  }

  /** Get all installed plugin names. */
  getPluginNames(): string[] {
    return Array.from(this.plugins.keys());
  }

  /** Trigger print: generates a DOM table and opens the print dialog. */
  print(): void {
    if (this.printManager) {
      this.printManager.print();
    }
  }

  /** Get current total row count. */
  getRowCount(): number {
    return this.dataView.totalRowCount;
  }

  /**
   * Replace all data atomically using row objects.
   * Clears existing data, loads new rows, updates row count, and schedules a single render.
   * No intermediate states are visible to event handlers.
   *
   * @param data - Array of row objects keyed by column key
   * @param columnKeys - Column keys to extract from each row. If omitted, derived from current columns config.
   */
  setData(data: ReadonlyArray<Record<string, unknown>>, columnKeys?: ReadonlyArray<string>): void {
    const keys = columnKeys ?? this.config.columns.map((col) => col.key);
    this.cellStore.clear();
    this.cellStore.bulkLoadChunk(0, data, keys);
    this.setRowCount(data.length);
    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.autoRowSizeManager) {
      const rows: number[] = [];
      for (let i = 0; i < data.length; i++) rows.push(i);
      this.autoRowSizeManager.markDirtyRows(rows);
    }
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  /**
   * Replace all data atomically using 2D CellData arrays.
   * Preserves styles, metadata, custom fields, and readOnly flags.
   * Clears existing data, loads new CellData, updates row count, and schedules a single render.
   *
   * @param data - 2D array of CellData objects (rows × columns)
   * @param startRow - Row offset for the first row of data (default: 0)
   */
  setDataCellData(
    data: ReadonlyArray<ReadonlyArray<CellData | null | undefined>>,
    startRow = 0,
  ): void {
    this.cellStore.clear();
    this.cellStore.bulkLoadCellData(data, startRow);
    const totalRows = startRow + data.length;
    this.setRowCount(totalRows);
    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.autoRowSizeManager) {
      const rows: number[] = [];
      for (let i = 0; i < data.length; i++) rows.push(startRow + i);
      this.autoRowSizeManager.markDirtyRows(rows);
    }
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  /**
   * Append rows to existing data without clearing.
   * Adds new rows after the current last row, updates row count, and schedules a single render.
   *
   * @param data - Array of row objects to append
   * @param columnKeys - Column keys to extract. If omitted, derived from current columns config.
   */
  appendRows(
    data: ReadonlyArray<Record<string, unknown>>,
    columnKeys?: ReadonlyArray<string>,
  ): void {
    if (data.length === 0) return;
    const keys = columnKeys ?? this.config.columns.map((col) => col.key);
    const startRow = this.getRowCount();
    this.cellStore.bulkLoadChunk(startRow, data, keys);
    this.resizeRows(startRow + data.length);
    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.autoRowSizeManager) {
      const rows: number[] = [];
      for (let i = 0; i < data.length; i++) rows.push(startRow + i);
      this.autoRowSizeManager.markDirtyRows(rows);
    }
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  /**
   * Replace a range of rows starting at a specific offset.
   * Overwrites cells in the target range without clearing other data.
   * Updates row count if the replacement extends beyond current bounds.
   *
   * @param startRow - Row index where replacement begins
   * @param data - Array of row objects to write at the offset
   * @param columnKeys - Column keys to extract. If omitted, derived from current columns config.
   */
  replaceRows(
    startRow: number,
    data: ReadonlyArray<Record<string, unknown>>,
    columnKeys?: ReadonlyArray<string>,
  ): void {
    if (data.length === 0) return;
    this.invalidateRowTargets(startRow, startRow + data.length);
    const keys = columnKeys ?? this.config.columns.map((col) => col.key);
    const colCount = this.config.columns.length;
    for (let r = startRow; r < startRow + data.length; r++) {
      for (let c = 0; c < colCount; c++) {
        this.cellStore.delete(r, c);
      }
    }
    this.cellStore.bulkLoadChunk(startRow, data, keys);
    const newEnd = startRow + data.length;
    if (newEnd > this.getRowCount()) {
      this.resizeRows(newEnd);
    }
    if (this.dirtyTracker) this.dirtyTracker.markDirty('full');
    if (this.autoRowSizeManager) {
      const rows: number[] = [];
      for (let i = 0; i < data.length; i++) rows.push(startRow + i);
      this.autoRowSizeManager.markDirtyRows(rows);
    }
    if (this.renderScheduler) this.renderScheduler.requestRender();
  }

  private discardOverlay(): void {
    const opening = this.activeOverlay;
    if (!opening) return;
    // Invalidate callbacks before close, including custom commit-on-close editors.
    this.activeOverlay = null;
    opening.editor.close('programmatic');
    this.handleEditorClose('programmatic');
  }

  private invalidateRowTargets(first = 0, end = Infinity): void {
    const overlay = this.activeOverlay;
    if (overlay && overlay.physicalRow >= first && overlay.physicalRow < end) this.discardOverlay();
    this.inlineEditor?.invalidateRows(first, end);
    this.eventTranslator?.invalidateRows(first, end);
    this.contextMenuManager?.invalidateRows(first, end);
  }

  /** Update row count across all subsystems. */
  setRowCount(count: number): void {
    // Row commands and full data replacements may reuse physical indices, even at equal size.
    this.invalidateRowTargets();
    this.resizeRows(count);
  }

  private resizeRows(count: number): void {
    this.autofillManager?.cancelDrag();
    this.dataView.setTotalRowCount(count);
    this.ariaManager?.setRowCount(count);
    this.sortEngine.setTotalRowCount(count);
    this.filterEngine.setTotalRowCount(count);
    this.selectionManager?.setRowCount(count);
    if (this.layoutEngine) {
      this.layoutEngine.setRowCount(count);
      // Propagate new Float64Array references if reallocation occurred
      this.gridRenderer
        ?.getGeometry()
        .setRowData(this.layoutEngine.getRowPositions(), this.layoutEngine.getRowHeightsArray());
      this.scrollManager?.updateContentSize(
        this.layoutEngine.totalWidth,
        this.layoutEngine.totalHeight,
      );
    }
    this.refreshDataView();
  }

  /** Re-evaluate the current row mapping after a bulk value change, without
   * emitting user filter or sort gestures. */
  refreshDataView(): void {
    if (this.sortEngine.sortColumns.length > 0 || this.filterEngine.getFilteredColumns().size > 0) {
      this.applyFilterAndSortToDataView();
    }
  }
}
