// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockResizeObserver } from '../../../tests/helpers/mock-resize-observer';
import { SpreadsheetEngine } from '../src/engine/spreadsheet-engine';
import { CellTypeRegistry } from '../src/types/cell-type-registry';
import type { ColumnDef } from '../src/types/interfaces';

function makeColumns(): ColumnDef[] {
  return [
    { key: 'name', title: 'Name', width: 120 },
    { key: 'age', title: 'Age', width: 80, type: 'number' },
  ];
}

function makeData(): Record<string, unknown>[] {
  return [
    { name: 'Alice', age: 30 },
    { name: 'Bob', age: 25 },
  ];
}

/** Mock CanvasRenderingContext2D for jsdom (which doesn't support Canvas 2D) */
function createMockCtx(): CanvasRenderingContext2D {
  return {
    setTransform: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    clearRect: vi.fn(),
    measureText: vi.fn().mockReturnValue({ width: 40 }),
    canvas: {} as HTMLCanvasElement,
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: 'left' as CanvasTextAlign,
    textBaseline: 'top' as CanvasTextBaseline,
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
}

describe('SpreadsheetEngine', () => {
  let container: HTMLDivElement;
  let origGetContext: typeof HTMLCanvasElement.prototype.getContext;

  beforeEach(() => {
    // Mock ResizeObserver (not available in jsdom)
    global.ResizeObserver = createMockResizeObserver();

    // Mock Canvas getContext since jsdom doesn't implement Canvas 2D
    origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(createMockCtx()) as any;

    container = document.createElement('div');
    // jsdom doesn't implement getBoundingClientRect by default
    Object.defineProperty(container, 'getBoundingClientRect', {
      value: () => ({
        width: 800,
        height: 600,
        top: 0,
        left: 0,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => {},
      }),
    });
    document.body.appendChild(container);
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = origGetContext;
    document.body.removeChild(container);
  });

  it('creates instance with config', () => {
    const engine = new SpreadsheetEngine({ columns: [] });
    expect(engine).toBeDefined();
  });

  it('creates a canvas element on mount', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);

    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
  });

  it('removes canvas element on destroy', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);
    expect(container.querySelector('canvas')).not.toBeNull();

    engine.destroy();
    expect(container.querySelector('canvas')).toBeNull();
  });

  it('getCanvasElement returns canvas after mount', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    expect(engine.getCanvasElement()).toBeNull();

    engine.mount(container);
    const canvas = engine.getCanvasElement();
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);

    engine.destroy();
    expect(engine.getCanvasElement()).toBeNull();
  });

  it('handles double mount by destroying first', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);
    const firstCanvas = container.querySelector('canvas');
    expect(firstCanvas).not.toBeNull();

    // Second mount on same container — destroys old canvas, creates new one
    engine.mount(container);
    const canvases = container.querySelectorAll('canvas');
    // CanvasManager creates a single canvas
    expect(canvases).toHaveLength(1);
  });

  it('render does nothing when not mounted', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    // Should not throw
    engine.render();
  });

  it('getConfig returns the config', () => {
    const columns = makeColumns();
    const engine = new SpreadsheetEngine({ columns });
    expect(engine.getConfig().columns).toBe(columns);
  });

  it('sets up ResizeObserver on mount', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);

    // ResizeObserver should have been created and observe called
    expect(global.ResizeObserver).toHaveBeenCalledTimes(1);
    const observerInstance = (global.ResizeObserver as ReturnType<typeof vi.fn>).mock.results[0].value;
    expect(observerInstance.observe).toHaveBeenCalledWith(container);

    engine.destroy();

    // Should disconnect on destroy
    expect(observerInstance.disconnect).toHaveBeenCalled();
  });

  it('getCell returns cell data after mount with data', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);

    const cell = engine.getCell(0, 0);
    expect(cell).toBeDefined();
    expect(cell!.value).toBe('Alice');

    const numCell = engine.getCell(1, 1);
    expect(numCell).toBeDefined();
    expect(numCell!.value).toBe(25);

    // Out of bounds returns undefined
    expect(engine.getCell(99, 99)).toBeUndefined();

    engine.destroy();
  });

  it('setCell writes value and triggers render', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);

    engine.setCell(0, 0, 'Charlie');
    const cell = engine.getCell(0, 0);
    expect(cell).toBeDefined();
    expect(cell!.value).toBe('Charlie');

    // Set on a new row beyond initial data
    engine.setCell(5, 0, 'New');
    expect(engine.getCell(5, 0)!.value).toBe('New');

    engine.destroy();
  });

  it.each(['inline', 'select'])(
    '%s preserves the opening value for callbacks but undoes to the latest physical input',
    (kind) => {
      const columns = makeColumns();
      if (kind === 'select') {
        columns[0] = { ...columns[0], type: 'select', selectOptions: [{ value: 'draft' }] };
      }
      const engine = new SpreadsheetEngine({ columns, data: makeData(), editable: true });
      engine.mount(container);
      engine.sortBy([{ col: 1, direction: 'asc' }]);
      engine.selectCell(0, 0);
      const changes: unknown[] = [];
      engine.on('cellChange', (change) => changes.push(change.oldValue));
      const editor = engine.getInlineEditor()!;
      const bases: unknown[] = [];
      editor.setHooks({
        beforeCommit(input) {
          bases.push(input.originalValue);
          return true;
        },
      });
      engine.getScrollContainer()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }));
      const store = engine.getCellStore();
      store.set(1, 0, { value: 11, type: 'formula', formula: '=5+6' });
      if (kind === 'select') {
        container.querySelector<HTMLElement>('[role="option"]')!.click();
      } else {
        container.querySelector('textarea')!.value = 'draft';
        editor.commitAndClose('enter');
      }
      expect(bases).toEqual(kind === 'inline' ? ['Bob'] : []);
      expect(changes).toEqual(['Bob']);
      expect(store.get(1, 0)?.value).toBe('draft');
      engine.getCommandManager().undo();
      expect(store.get(1, 0)).toMatchObject({ value: 11, type: 'formula', formula: '=5+6' });
      expect(store.get(0, 0)?.value).toBe('Alice');
      engine.getCommandManager().redo();
      expect(store.get(1, 0)?.value).toBe('draft');
      engine.destroy();
    },
  );

  function openFirstRowMenu(engine: SpreadsheetEngine, label: string, col = -1): HTMLElement {
    engine.getEventBus().emit('gridContextMenu', {
      row: 0, col, region: col < 0 ? 'row-number' : 'cell', shiftKey: false, ctrlKey: false,
      originalEvent: new MouseEvent('contextmenu', { cancelable: true }),
    });
    const items = [...container.querySelectorAll<HTMLElement>('[data-menu-depth] [data-index]')];
    return items.find(item => item.textContent?.includes(label))!;
  }

  it.each([true, false])('sort from a menu respects the original draft and commit permission (%s)', allowed => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData(), editable: true, sortable: true });
    engine.mount(container);
    try {
      const editor = engine.getInlineEditor()!;
      editor.setHooks({ beforeCommit: () => allowed });
      editor.open(0, 0, 'Alicia');
      engine.getEventBus().emit('gridContextMenu', {
        row: -1, col: 1, region: 'header', shiftKey: false, ctrlKey: false,
        originalEvent: new MouseEvent('contextmenu', { cancelable: true }),
      });
      const items = [...container.querySelectorAll<HTMLElement>('[data-menu-depth] [data-index]')];
      items.find(item => item.textContent?.includes('Sort Ascending'))!.click();
      if (allowed) editor.commitAndClose('enter');
      else {
        expect(editor.draftText).toBe('Alicia');
        expect(document.activeElement).toBe(container.querySelector('textarea'));
      }
      expect(engine.getCell(0, 0)?.value).toBe(allowed ? 'Bob' : 'Alice');
      expect([0, 1].map(row => engine.getCellStore().get(row, 0)?.value))
        .toEqual([allowed ? 'Alicia' : 'Alice', 'Bob']);
    } finally { engine.destroy(); }
  });

  it.each(['sort', 'replace', 'filter', 'lock', 'revoke'])('rechecks the draft target when a menu outlives a %s', change => {
    const columns = makeColumns();
    if (change === 'revoke') columns[0] = { ...columns[0], editable: false };
    const engine = new SpreadsheetEngine({ columns, data: makeData(), editable: true, sortable: true });
    engine.mount(container);
    try {
      const editor = engine.getInlineEditor()!;
      if (change === 'revoke') engine.getCellStore().set(0, 0, { value: 'Alice', readOnly: false });
      expect(engine.isCellEditable(0, 0)).toBe(true);
      editor.open(0, 0, 'Alicia');
      engine.getEventBus().emit('gridContextMenu', {
        row: -1, col: 1, region: 'header', shiftKey: false, ctrlKey: false,
        originalEvent: new MouseEvent('contextmenu', { cancelable: true }),
      });
      const items = [...container.querySelectorAll<HTMLElement>('[data-menu-depth] [data-index]')];
      const sort = items.find(item => item.textContent?.includes('Sort Ascending'))!;
      if (change === 'sort') engine.sortBy([{ col: 1, direction: 'asc' }]);
      if (change === 'replace') engine.setData(makeData().reverse());
      if (change === 'filter') engine.setColumnFilter(0, [{ col: 0, operator: 'equals', value: 'Bob' }]);
      if (change === 'revoke') {
        engine.getCellStore().set(0, 0, { value: 'Alice' });
        expect(engine.isCellEditable(0, 0)).toBe(false);
      }
      if (change === 'lock') engine.getCellStore().set(0, 0, { value: 'Alice', readOnly: true });
      sort.click();
      const names = () => [0, 1].map(row => engine.getCellStore().get(row, 0)?.value);
      if (change === 'sort') {
        expect(names()).toEqual(['Alicia', 'Bob']);
        expect(editor.isEditing).toBe(false);
      } else {
        expect(names()).toEqual(change === 'replace' ? ['Bob', 'Alice'] : ['Alice', 'Bob']);
        expect(editor.draftText).toBe('Alicia');
        expect(editor.commitAndClose('enter')).toBe(false);
        if (change === 'filter') {
          engine.removeColumnFilter(0);
          expect(editor.commitAndClose('enter')).toBe(true);
          expect(names()).toEqual(['Alicia', 'Bob']);
        }
      }
    } finally { engine.destroy(); }
  });

  it.each(['tab', 'enter'] as const)('continues from the relocated draft on %s after filtering and sorting', reason => {
    const data = [...makeData(), { name: 'Carol', age: 18 }, { name: 'Dan', age: 40 }];
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data, editable: true, sortable: true });
    engine.mount(container);
    try {
      const editor = engine.getInlineEditor()!;
      engine.selectCell(0, 0);
      editor.open(0, 0, 'Alicia');
      engine.setColumnFilter(0, [{ col: 0, operator: 'equals', value: 'Bob' }]);
      engine.sortBy([{ col: 1, direction: 'asc' }]);
      engine.removeColumnFilter(0);
      expect(editor.editingRow).toBe(2);
      expect(engine.getSelection().activeCell).toEqual({ row: 2, col: 0 });
      // A host can show another selection while the same editor still owns input.
      engine.getSelectionManager().addRange(0, 0);
      editor.commitAndClose(reason);
      const grid = engine.getScrollContainer()!;
      grid.dispatchEvent(new KeyboardEvent('keydown', { key: '7' }));
      editor.commitAndClose('enter');
      const store = engine.getCellStore();
      expect([0, 1, 2, 3].map(row => [store.get(row, 0)?.value, store.get(row, 1)?.value])).toEqual([
        ['Alicia', reason === 'tab' ? 7 : 30], ['Bob', 25], ['Carol', 18], [reason === 'enter' ? '7' : 'Dan', 40],
      ]);
    } finally { engine.destroy(); }
  });

  it('inserting a row above a draft keeps the change on the original person', () => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData(), editable: true });
    engine.mount(container);
    try {
      const editor = engine.getInlineEditor()!;
      editor.open(1, 0, 'Bobby');
      openFirstRowMenu(engine, 'Insert Row Above').click();
      editor.commitAndClose('enter');
      expect([1, 2].map(row => engine.getCellStore().get(row, 0)?.value)).toEqual(['Alice', 'Bobby']);
    } finally { engine.destroy(); }
  });

  it.each(['Copy', 'Cut'])('menu %s ignores a replacement selection after filtering', async (label) => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData(), editable: true });
    engine.mount(container);
    let text = 'untouched';
    vi.stubGlobal('navigator', { clipboard: { writeText: async (value: string) => { text = value; } } });
    try {
      engine.selectCell(0, 0);
      const item = openFirstRowMenu(engine, label, 0);
      engine.setColumnFilter(0, [{ col: 0, operator: 'contains', value: 'Bob' }]);
      engine.selectCell(0, 0);
      item.click();
      await Promise.resolve();
      expect([text, engine.getCell(0, 0)?.value, engine.getCommandManager().canUndo()])
        .toEqual(['untouched', 'Bob', false]);
    } finally {
      vi.unstubAllGlobals();
      engine.destroy();
    }
  });

  it.each(['Copy', 'Cut'])('menu %s preserves the selected rows when sorting splits the range', async (label) => {
    const data = [...makeData(), { name: 'Carol', age: 28 }];
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data, editable: true });
    engine.mount(container);
    let text = '';
    vi.stubGlobal('navigator', { clipboard: { writeText: async (value: string) => { text = value; } } });
    try {
      engine.selectCell(0, 0);
      engine.getSelectionManager().extendSelection(1, 1);
      const item = openFirstRowMenu(engine, label, 0);
      engine.sortBy([{ col: 1, direction: 'asc' }]);
      item.click();
      await Promise.resolve();
      const names = [0, 1, 2].map(row => engine.getCellStore().get(row, 0)?.value);
      expect({ text, names }).toEqual({
        text: 'Alice\t30\nBob\t25',
        names: label === 'Cut' ? [null, null, 'Carol'] : ['Alice', 'Bob', 'Carol'],
      });
    } finally {
      vi.unstubAllGlobals();
      engine.destroy();
    }
  });

  it('classic menu Paste writes a number to the original record after sorting during read', async () => {
    const engine = new SpreadsheetEngine({
      columns: [{ key: 'a', title: 'A', width: 120 }],
      data: [{ a: 2 }, { a: 1 }], editable: true, sortable: true,
    });
    engine.mount(container);
    vi.stubGlobal('navigator', { clipboard: {
      readText: async () => {
        engine.sortBy([{ col: 0, direction: 'asc' }]);
        return '009';
      },
    } });
    try {
      engine.selectCell(0, 0);
      openFirstRowMenu(engine, 'Paste', 0).click();
      await Promise.resolve();
      expect([0, 1].map(row => engine.getCellStore().get(row, 0)?.value)).toEqual([9, 1]);
    } finally {
      vi.unstubAllGlobals();
      engine.destroy();
    }
  });

  it('menu paste into a merged cell still targets its anchor', async () => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData(), editable: true });
    engine.mount(container);
    engine.mergeCells({ startRow: 0, endRow: 0, startCol: 0, endCol: 1 });
    vi.stubGlobal('navigator', { clipboard: { readText: async () => 'changed' } });
    try {
      openFirstRowMenu(engine, 'Paste', 1).click();
      await Promise.resolve();
      expect(engine.getCell(0, 0)?.value).toBe('changed');
    } finally {
      vi.unstubAllGlobals();
      engine.destroy();
    }
  });

  it('a selection listener cannot redirect a menu paste to another cell', () => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData(), editable: true });
    engine.mount(container);
    engine.on('selectionChange', ({ selection }) => {
      if (selection.activeCell.row === 0) engine.selectCell(1, 0);
    });
    engine.getClipboardManager()!.pasteFromMenu('changed', 0, 0);
    expect([0, 1].map(row => engine.getCellStore().get(row, 0)?.value)).toEqual(['changed', 'Bob']);
    engine.destroy();
  });

  it('cancels a pending menu paste when another record takes the same physical index', async () => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData(), editable: true });
    engine.mount(container);
    engine.getInlineEditor()!.setHooks({ exactText: true });
    const contents = Promise.resolve('replacement');
    vi.stubGlobal('navigator', { clipboard: { readText: () => contents } });
    try {
      openFirstRowMenu(engine, 'Paste', 0).click();
      engine.setData(makeData().reverse());
      await contents;
      expect(engine.getCell(0, 0)?.value).toBe('Bob');
      expect(engine.getCommandManager().canUndo()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      engine.destroy();
    }
  });

  it.each([
    { label: 'Insert Row Above', expected: [undefined, 'Alice', 'Bob'] },
    { label: 'Insert Row Below', expected: ['Alice', undefined, 'Bob'] },
    { label: 'Delete Row', expected: ['Bob'] },
  ])('$label acts on the original record after sorting while the menu is open', ({ label, expected }) => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData() });
    engine.mount(container);
    const item = openFirstRowMenu(engine, label);
    engine.sortBy([{ col: 1, direction: 'asc' }]);
    expect(engine.getCell(0, 0)?.value).toBe('Bob');
    item.click();
    const names = () => Array.from(
      { length: engine.getRowCount() }, (_, i) => engine.getCellStore().get(i, 0)?.value,
    );
    expect(names()).toEqual(expected);
    engine.getCommandManager().undo();
    expect(names()).toEqual(['Alice', 'Bob']);
    engine.destroy();
  });

  it.each(['hidden', 'replaced', 'reloaded'])(
    'does not delete another record when the menu target was %s',
    (change) => {
      const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData() });
      engine.mount(container);
      const item = openFirstRowMenu(engine, 'Delete Row');
      if (change === 'hidden') {
        engine.setColumnFilter(0, [{ col: 0, operator: 'contains', value: 'Bob' }]);
      } else if (change === 'replaced') {
        engine.replaceRows(0, [{ name: 'Bob' }]);
      } else {
        engine.setData(makeData().reverse());
      }
      item.click();
      expect(engine.getCell(0, 0)?.value).toBe('Bob');
      expect(engine.getRowCount()).toBe(2);
      expect(engine.getCommandManager().canUndo()).toBe(false);
      engine.destroy();
    },
  );

  it.each(['manager', 'keyboard'])('notifies hosts before grid events and redraws after %s undo and redo', async (path) => {
    const engine = new SpreadsheetEngine({ columns: makeColumns(), data: makeData() });
    engine.mount(container);
    const manager = engine.getCommandManager();
    const store = engine.getCellStore();
    manager.execute({
      description: 'Rename',
      execute: () => store.setValue(0, 0, 'Eve'),
      undo: () => store.setValue(0, 0, 'Alice'),
    });

    const observed: string[] = [];
    manager.subscribe((_, direction) => observed.push(direction));
    engine.on('commandUndo', () => observed.push('commandUndo'));
    engine.on('commandRedo', () => observed.push('commandRedo'));
    engine.addRenderLayer({ render: () => observed.push(String(engine.getCell(0, 0)?.value)) });
    for (const direction of ['undo', 'redo'] as const) {
      if (path === 'manager') manager[direction]();
      else {
        const key = direction === 'undo' ? 'z' : 'y';
        engine.getScrollContainer()!.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true }));
      }
      await new Promise(requestAnimationFrame);
    }
    expect(observed).toEqual(['undo', 'commandUndo', 'Alice', 'redo', 'commandRedo', 'Eve']);
    engine.destroy();
  });

  it('getCellStore returns CellStore instance', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    const store = engine.getCellStore();
    expect(store).toBeDefined();
    expect(store.size).toBe(0); // not mounted yet, store is empty

    engine.mount(container);

    // After mount with 2 rows × 2 columns = 4 cells
    expect(store.size).toBe(4);
    expect(store.get(0, 0)!.value).toBe('Alice');

    engine.destroy();
  });

  it('getSelection returns initial selection state', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    const sel = engine.getSelection();
    expect(sel.type).toBe('cell');
    expect(sel.activeCell).toEqual({ row: 0, col: 0 });
    expect(sel.ranges).toEqual([]);
  });

  it('selectCell updates selection and triggers selectionChange event', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);

    const handler = vi.fn();
    engine.on('selectionChange', handler);

    engine.selectCell(1, 1);

    const sel = engine.getSelection();
    expect(sel.type).toBe('cell');
    expect(sel.activeCell).toEqual({ row: 1, col: 1 });
    expect(sel.ranges).toEqual([{ startRow: 1, startCol: 1, endRow: 1, endCol: 1 }]);

    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0][0].selection.activeCell).toEqual({ row: 1, col: 1 });

    engine.destroy();
  });

  it('getSelectionManager returns SelectionManager instance', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    const sm = engine.getSelectionManager();
    expect(sm).toBeDefined();
    expect(sm.rowCount).toBe(2); // 2 data rows
    expect(sm.colCount).toBe(2); // 2 columns

    sm.selectCell(0, 1);
    expect(engine.getSelection().activeCell).toEqual({ row: 0, col: 1 });
  });

  it('mounts with default theme and options', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);

    // Canvas should exist and have DPI-scaled dimensions
    const canvas = engine.getCanvasElement();
    expect(canvas).not.toBeNull();
    // jsdom devicePixelRatio defaults to 1
    expect(canvas!.width).toBe(800);
    expect(canvas!.height).toBe(600);

    engine.destroy();
  });

  it('getCellTypeRegistry returns CellTypeRegistry instance with register method', () => {
    const engine = new SpreadsheetEngine({
      columns: makeColumns(),
      data: makeData(),
    });

    engine.mount(container);

    const registry = engine.getCellTypeRegistry();
    expect(registry).toBeInstanceOf(CellTypeRegistry);
    expect(typeof registry.register).toBe('function');

    // Register a custom type and verify it works
    registry.register('custom' as any, {
      format: (v) => `[${v}]`,
      align: 'center',
    });
    const renderer = registry.get('custom' as any);
    expect(renderer).toBeDefined();
    expect(renderer!.format(42)).toBe('[42]');
    expect(renderer!.align).toBe('center');

    engine.destroy();
  });

  describe('mount() validation extraction', () => {
    it('extracts validation rules from ColumnDef and applies them', () => {
      const columns: ColumnDef[] = [
        {
          key: 'name',
          title: 'Name',
          width: 120,
          validation: [{ type: 'required', message: 'Name required' }],
        },
        { key: 'age', title: 'Age', width: 80, type: 'number' },
      ];
      const data = [
        { name: 'Alice', age: 30 },
        { name: '', age: 25 },
      ];

      const engine = new SpreadsheetEngine({ columns, data });
      engine.mount(container);

      // Row 1 has empty name — should have error status from validation
      const cell = engine.getCell(1, 0);
      expect(cell?.metadata?.status).toBe('error');
      expect(cell?.metadata?.errorMessage).toBe('Name required');

      // Row 0 has valid name — no error
      const validCell = engine.getCell(0, 0);
      expect(validCell?.metadata?.status).toBeUndefined();

      engine.destroy();
    });

    it('skips validation when columns have no validation rules', () => {
      const columns: ColumnDef[] = [
        { key: 'name', title: 'Name', width: 120 },
        { key: 'age', title: 'Age', width: 80, type: 'number' },
      ];
      const data = [{ name: '', age: 0 }];

      const engine = new SpreadsheetEngine({ columns, data });
      engine.mount(container);

      // No validation rules → no error metadata
      expect(engine.getCell(0, 0)?.metadata?.status).toBeUndefined();

      engine.destroy();
    });
  });
});
