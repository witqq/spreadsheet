// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * Default context menu items for the spreadsheet engine.
 *
 * Registers clipboard, sort, and row manipulation items.
 */

import type { ContextMenuItem, MenuActionContext } from './context-menu-manager';
import { InsertRowCommand, DeleteRowCommand } from '../commands/row-commands';
import type { ResolvedLocale } from '../locale/resolve-locale';

function changeRow(ctx: MenuActionContext, action: 'above' | 'below' | 'delete'): void {
  const { engine } = ctx;
  const view = engine.getDataView();
  const row = ctx.physicalRow ?? view.getPhysicalRow(ctx.row);
  if (row < 0 || row >= view.totalRowCount || view.getLogicalRow(row) === undefined) return;
  const deps = {
    cellStore: engine.getCellStore(),
    mergeManager: engine.getMergeManager(),
    setRowCount: (count: number) => engine.setRowCount(count),
    getRowCount: () => engine.getRowCount(),
  };
  const command = action === 'delete'
    ? new DeleteRowCommand(deps, row)
    : new InsertRowCommand(deps, action === 'below' ? row + 1 : row);
  engine.getCommandManager().execute(command);
  engine.render();
}

export function createDefaultMenuItems(locale?: ResolvedLocale): ContextMenuItem[] {
  const cm = locale?.contextMenu;
  return [
    // ─── Clipboard items (all contexts with selection) ───
    {
      id: 'cut',
      label: cm?.cut ?? 'Cut',
      icon: '✂',
      shortcut: 'Ctrl+X',
      contexts: ['cell', 'header', 'row-number'],
      isDisabled: () => !navigator.clipboard?.writeText,
      action: (ctx) => {
        void ctx.engine.getClipboardManager()?.cutFromMenu(navigator.clipboard, ctx.clipboardRange);
      },
    },
    {
      id: 'copy',
      label: cm?.copy ?? 'Copy',
      icon: '📋',
      shortcut: 'Ctrl+C',
      separator: true,
      contexts: ['cell', 'header', 'row-number'],
      isDisabled: () => !navigator.clipboard?.writeText,
      action: (ctx) => {
        const tsv = ctx.engine.getClipboardManager()?.getSelectedText(ctx.clipboardRange);
        if (tsv === undefined) return;
        navigator.clipboard.writeText(tsv).catch(() => {
          /* ignore */
        });
      },
    },
    {
      id: 'paste',
      label: cm?.paste ?? 'Paste',
      icon: '📥',
      shortcut: 'Ctrl+V',
      separator: true,
      contexts: ['cell'],
      action: (ctx) => {
        const { engine, row, col } = ctx;
        const clipboard = engine.getClipboardManager();
        if (!clipboard) return;
        const menu = engine.getContextMenuManager();
        const revision = menu?.rowsRevision;
        const view = engine.getDataView();
        const physicalRow = ctx.physicalRow ?? view.getPhysicalRow(row);
        navigator.clipboard.readText().then((text) => {
          // A replacement may reuse either the engine or the original physical index.
          if (engine.getClipboardManager() !== clipboard || menu?.rowsRevision !== revision) return;
          const logical = view.getLogicalRow(physicalRow);
          if (logical === undefined) return;
          const merged = engine.getMergedRegion(logical, col);
          const target = merged ? view.getPhysicalRow(merged.startRow) : physicalRow;
          clipboard.pasteFromMenu(text, target, merged?.startCol ?? col);
        }, () => {
          /* Clipboard access denied. */
        });
      },
      isDisabled: () => {
        return !navigator.clipboard?.readText;
      },
    },

    // ─── Sort items (header context) ───
    {
      id: 'sort-asc',
      label: cm?.sortAscending ?? 'Sort Ascending',
      icon: '↑',
      contexts: ['header'],
      action: (ctx) => {
        ctx.engine.sortBy([{ col: ctx.col, direction: 'asc' }]);
      },
    },
    {
      id: 'sort-desc',
      label: cm?.sortDescending ?? 'Sort Descending',
      icon: '↓',
      separator: true,
      contexts: ['header'],
      action: (ctx) => {
        ctx.engine.sortBy([{ col: ctx.col, direction: 'desc' }]);
      },
    },

    // ─── Row operations (row-number context) ───
    {
      id: 'insert-row-above',
      label: cm?.insertRowAbove ?? 'Insert Row Above',
      icon: '⬆',
      contexts: ['row-number'],
      action: (ctx) => changeRow(ctx, 'above'),
    },
    {
      id: 'insert-row-below',
      label: cm?.insertRowBelow ?? 'Insert Row Below',
      icon: '⬇',
      contexts: ['row-number'],
      action: (ctx) => changeRow(ctx, 'below'),
    },
    {
      id: 'delete-row',
      label: cm?.deleteRow ?? 'Delete Row',
      icon: '🗑',
      contexts: ['row-number'],
      action: (ctx) => changeRow(ctx, 'delete'),
    },
  ];
}
