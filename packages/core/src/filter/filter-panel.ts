// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * FilterPanel — DOM overlay for column filtering.
 *
 * Anchored to the header, sized to the visible viewport. Dismissed on Escape or outside input.
 */

import { mountPanel } from '../renderer/floating-panel';
import type { LayoutEngine } from '../renderer/layout-engine';
import type { ScrollManager } from '../renderer/scroll-manager';
import type { SpreadsheetTheme } from '../themes/theme-types';
import type { FilterCondition, FilterOperator } from './filter-engine';
import type { ResolvedLocale } from '../locale/resolve-locale';

export interface FilterPanelConfig {
  container: HTMLElement;
  scrollContainer: HTMLElement;
  layoutEngine: LayoutEngine;
  scrollManager: ScrollManager;
  frozenColumns?: number;
  onReturnFocus?: () => void;
  onPointerDismiss?: (event: MouseEvent) => void;
  theme: SpreadsheetTheme;
  onApply: (col: number, operator: FilterOperator, value: string, valueTo?: string) => void;
  onClear: (col: number) => void;
}

/** Operators shown in the UI dropdown. */
const OPERATOR_OPTIONS: { value: FilterOperator; label: string }[] = [
  { value: 'equals', label: 'Equals' },
  { value: 'notEquals', label: 'Not equals' },
  { value: 'contains', label: 'Contains' },
  { value: 'startsWith', label: 'Starts with' },
  { value: 'endsWith', label: 'Ends with' },
  { value: 'greaterThan', label: 'Greater than' },
  { value: 'lessThan', label: 'Less than' },
  { value: 'greaterThanOrEqual', label: 'Greater or equal' },
  { value: 'lessThanOrEqual', label: 'Less or equal' },
  { value: 'between', label: 'Between' },
  { value: 'isEmpty', label: 'Is empty' },
  { value: 'isNotEmpty', label: 'Is not empty' },
];

export class FilterPanel {
  private config: FilterPanelConfig;
  private panel: HTMLDivElement | null = null;
  private _isOpen = false;
  private _currentCol = -1;
  private unmount?: () => void;
  private outsideClickHandler: ((e: MouseEvent) => void) | null = null;
  private escapeHandler: ((e: KeyboardEvent) => void) | null = null;
  private locale: ResolvedLocale | null = null;

  constructor(config: FilterPanelConfig) {
    this.config = config;
  }

  get isOpen(): boolean {
    return this._isOpen;
  }

  get hasFocus(): boolean {
    return this.panel?.contains(this.panel.ownerDocument.activeElement) ?? false;
  }

  get currentCol(): number {
    return this._currentCol;
  }

  /** Update theme for runtime theme switching. */
  setTheme(theme: SpreadsheetTheme): void {
    this.config = { ...this.config, theme };
  }

  /** Update locale for runtime locale switching. */
  setLocale(locale: ResolvedLocale): void {
    this.locale = locale;
  }

  /** Get localized operator labels. */
  private getOperatorOptions(): { value: FilterOperator; label: string }[] {
    const f = this.locale?.filter;
    if (!f) return OPERATOR_OPTIONS;
    return [
      { value: 'equals', label: f.equals ?? 'Equals' },
      { value: 'notEquals', label: f.notEquals ?? 'Not equals' },
      { value: 'contains', label: f.contains ?? 'Contains' },
      { value: 'startsWith', label: f.startsWith ?? 'Starts with' },
      { value: 'endsWith', label: f.endsWith ?? 'Ends with' },
      { value: 'greaterThan', label: f.greaterThan ?? 'Greater than' },
      { value: 'lessThan', label: f.lessThan ?? 'Less than' },
      { value: 'greaterThanOrEqual', label: f.greaterOrEqual ?? 'Greater or equal' },
      { value: 'lessThanOrEqual', label: f.lessOrEqual ?? 'Less or equal' },
      { value: 'between', label: f.between ?? 'Between' },
      { value: 'isEmpty', label: f.isEmpty ?? 'Is empty' },
      { value: 'isNotEmpty', label: f.isNotEmpty ?? 'Is not empty' },
    ];
  }

  /** Open the filter panel for a specific column. */
  open(col: number, current?: FilterOperator | readonly FilterCondition[], currentValue?: string): void {
    if (this._isOpen) {
      this.close();
    }

    this._currentCol = col;
    this._isOpen = true;

    // Create panel DOM
    this.panel = document.createElement('div');
    this.panel.className = 'wit-filter-panel';
    this.applyStyles();
    if (typeof current === 'string' || current === undefined) {
      // The standalone panel reports Apply even when its initial text is unchanged.
      this.buildContent([{col, operator:current ?? 'equals', value:currentValue}], false);
    } else {
      this.buildContent(current, true);
    }
    const { container, layoutEngine, scrollContainer } = this.config;
    const doc = container.ownerDocument;
    const panel = this.panel;
    panel.tabIndex = -1;
    panel.style.width = Math.max(232, Math.min(320, layoutEngine.getColumnWidth(col))) + 'px';
    this.unmount = mountPanel(container, panel, () => {
      const host = scrollContainer.getBoundingClientRect();
      const scroll = col < (this.config.frozenColumns ?? 0) ? 0 : scrollContainer.scrollLeft;
      const columnX = host.left + layoutEngine.rowNumberWidth + layoutEngine.getColumnX(col) - scroll;
      const x = Math.max(host.left, Math.min(columnX, host.right - panel.offsetWidth));
      return { x, y: host.top + layoutEngine.headerHeight, above: host.top };
    });
    this.outsideClickHandler = e => {
      if (e.composedPath().includes(panel)) return;
      const focused = this.hasFocus;
      this.close();
      if (focused) this.config.onPointerDismiss?.(e);
    };
    doc.addEventListener('pointerdown', this.outsideClickHandler, true);
    this.escapeHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.close();
      }
    };
    doc.addEventListener('keydown', this.escapeHandler);

    // A touch user chooses the field before bringing up the keyboard.
    if (doc.defaultView?.matchMedia?.('(pointer: coarse)').matches) {
      panel.focus({ preventScroll: true });
      return;
    }
    const input = this.panel.querySelector<HTMLInputElement>('.wit-filter-value')!;
    const focus = input.style.display === 'none' ? this.panel.querySelector('select') : input;
    focus?.focus({preventScroll:true});
  }

  /** Close the filter panel. */
  close(): void {
    if (!this._isOpen) return;

    if (this.outsideClickHandler) {
      this.config.container.ownerDocument.removeEventListener('pointerdown', this.outsideClickHandler, true);
      this.outsideClickHandler = null;
    }
    if (this.escapeHandler) {
      this.config.container.ownerDocument.removeEventListener('keydown', this.escapeHandler);
      this.escapeHandler = null;
    }

    this.unmount?.();
    this.unmount = undefined;
    this.panel = null;
    this._isOpen = false;
    this._currentCol = -1;
  }

  private returnToGrid(): void {
    this.close();
    if (this.config.onReturnFocus) this.config.onReturnFocus();
    else this.config.scrollContainer.focus({ preventScroll: true });
  }

  /** Destroy the panel and remove event listeners. */
  destroy(): void {
    this.close();
  }

  private buildContent(conditions: readonly FilterCondition[], skipUnchanged: boolean): void {
    if (!this.panel) return;

    // Operator select
    const current = conditions[0];
    const currentOperator = current?.operator;
    const currentValue = String(current?.value ?? '');
    const currentUpper = String(current?.valueTo ?? '');
    const options = this.getOperatorOptions();
    const select = document.createElement('select');
    select.className = 'wit-filter-operator';
    for (const opt of options) {
      const option = document.createElement('option');
      option.value = opt.value;
      option.textContent = opt.label;
      if (currentOperator === opt.value) option.selected = true;
      select.appendChild(option);
    }

    // Value input
    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.className = 'wit-filter-value';
    valueInput.placeholder = this.locale?.filter?.valuePlaceholder ?? 'Filter value...';
    valueInput.value = currentValue;

    // Second value input (for between)
    const valueToInput = document.createElement('input');
    valueToInput.type = 'text';
    valueToInput.value = currentUpper;
    valueToInput.className = 'wit-filter-value-to';
    valueToInput.placeholder = this.locale?.filter?.toValuePlaceholder ?? 'To value...';
    valueToInput.style.display = 'none';

    // The single-comparison editor cannot represent a list or conjunction.
    // Retain it until the user chooses a replacement or explicitly clears it.
    const multiline = /[\r\n]/.test(currentValue) || /[\r\n]/.test(currentUpper);
    const preserve = conditions.length > 1 || multiline || (current && !options.some(o => o.value === currentOperator));
    if (preserve) {
      const labels = this.locale?.filter;
      const label = conditions.length > 1 || multiline
        ? `${labels?.currentFilter ?? 'Current filter'} (${conditions.length})`
        : `${currentOperator === 'in' ? labels?.oneOf ?? 'One of' : labels?.noneOf ?? 'None of'}: ${(current.values ?? []).map(String).join(', ')}`;
      const retained = document.createElement('option');
      retained.textContent = label;
      retained.value = 'current';
      select.prepend(retained);
      valueInput.value = '';
      valueToInput.value = '';
    }

    const inputs = document.createElement('div');
    inputs.className = 'wit-filter-inputs';
    inputs.append(valueInput, valueToInput);
    valueInput.setAttribute('aria-label', valueInput.placeholder);
    valueToInput.setAttribute('aria-label', valueToInput.placeholder);
    // Toggle visibility based on operator
    const updateVisibility = () => {
      const op = select.value;
      const needsValue = op !== 'current' && op !== 'isEmpty' && op !== 'isNotEmpty';
      const needsRange = op === 'between';
      inputs.style.display = needsValue ? 'flex' : 'none';
      valueInput.style.display = needsValue ? 'block' : 'none';
      valueToInput.style.display = needsRange ? 'block' : 'none';
    };
    select.addEventListener('change', updateVisibility);

    // If current operator set, update visibility
    if (currentOperator) {
      select.value = preserve ? 'current' : currentOperator;
    }
    updateVisibility();

    // Buttons
    const btnContainer = document.createElement('div');
    btnContainer.className = 'wit-filter-buttons';

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'wit-filter-apply';
    applyBtn.textContent = this.locale?.filter?.apply ?? 'Apply';
    applyBtn.addEventListener('click', () => {
      const op = options.find(o => o.value === select.value)?.value;
      const unchanged = skipUnchanged && !preserve && op === currentOperator && valueInput.value === currentValue &&
        (op !== 'between' || valueToInput.value === currentUpper);
      const col = this._currentCol;
      this.returnToGrid();
      if (op && !unchanged) {
        this.config.onApply(col, op, valueInput.value,
          op === 'between' ? valueToInput.value || undefined : undefined);
      }
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'wit-filter-clear';
    clearBtn.textContent = this.locale?.filter?.clear ?? 'Clear';
    clearBtn.addEventListener('click', () => {
      const col = this._currentCol;
      this.returnToGrid();
      this.config.onClear(col);
    });

    btnContainer.appendChild(applyBtn);
    btnContainer.appendChild(clearBtn);

    // Enter key applies filter
    const handleEnter = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        applyBtn.click();
      }
    };
    valueInput.addEventListener('keydown', handleEnter);
    valueToInput.addEventListener('keydown', handleEnter);

    // Stop event propagation to prevent grid keyboard handling, but allow Escape to close
    this.panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.returnToGrid();
      }
      e.stopPropagation();
    });
    this.panel.addEventListener('mousedown', (e) => e.stopPropagation());

    this.panel.appendChild(select);
    this.panel.appendChild(inputs);
    this.panel.appendChild(btnContainer);
  }

  private applyStyles(): void {
    if (!this.panel) return;
    const theme = this.config.theme;

    Object.assign(this.panel.style, {
      zIndex: '30',
      boxSizing: 'border-box',
      overflow: 'auto',
      overscrollBehavior: 'contain',
      margin: '0',
      background: theme.colors.background,
      border: `1px solid ${theme.colors.headerBorder}`,
      borderRadius: '4px',
      padding: '6px',
      boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)',
      fontFamily: theme.fonts.header,
      fontSize: `${theme.fonts.cellSize}px`,
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
    });

    // Add scoped styles for child elements
    const style = document.createElement('style');
    style.textContent = `
      .wit-filter-panel > * { flex-shrink: 0; min-width: 0; }
      .wit-filter-inputs { gap: 6px; }
      .wit-filter-inputs input { flex: 1; min-width: 0; }
      .wit-filter-panel select,
      .wit-filter-panel input {
        width: 100%;
        padding: 4px 6px;
        border: 1px solid ${theme.colors.headerBorder};
        border-radius: 6px;
        font-family: ${theme.fonts.header};
        font-size: ${theme.fonts.cellSize}px;
        background: ${theme.colors.background};
        color: ${theme.colors.cellText};
        box-sizing: border-box;
        outline: none;
      }
      .wit-filter-panel select:focus,
      .wit-filter-panel input:focus {
        border-color: ${theme.colors.activeCellBorder};
      }
      .wit-filter-buttons {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .wit-filter-buttons button {
        flex: 1;
        padding: 6px 8px;
        border: 1px solid ${theme.colors.headerBorder};
        border-radius: 6px;
        cursor: pointer;
        font-family: ${theme.fonts.header};
        font-size: ${theme.fonts.cellSize}px;
        font-weight: 500;
        text-align: center;
        background: ${theme.colors.headerBackground};
        color: ${theme.colors.headerText};
        transition: background 0.15s, border-color 0.15s;
      }
      .wit-filter-buttons button:hover {
        background: ${theme.colors.gridLine};
      }
      .wit-filter-apply {
        background: ${theme.colors.activeCellBorder} !important;
        color: ${theme.colors.background} !important;
        border-color: ${theme.colors.activeCellBorder} !important;
        font-weight: 600 !important;
      }
      .wit-filter-apply:hover {
        filter: brightness(1.1) !important;
      }
      @media (pointer: coarse) {
        .wit-filter-panel :is(input, select, button) { min-height: 44px; font-size: max(16px, 1em); }
      }
    `;
    this.panel.appendChild(style);
  }
}
