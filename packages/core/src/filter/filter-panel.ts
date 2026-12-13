// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * FilterPanel — DOM overlay for column filtering.
 *
 * Positioned absolutely over the scroll container. Shows operator selector,
 * value input, and Apply/Clear buttons. Dismissed on Escape or outside click.
 * Follows the InlineEditor positioning pattern.
 */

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
  private outsideClickHandler: ((e: MouseEvent) => void) | null = null;
  private escapeHandler: ((e: KeyboardEvent) => void) | null = null;
  private locale: ResolvedLocale | null = null;

  constructor(config: FilterPanelConfig) {
    this.config = config;
  }

  get isOpen(): boolean {
    return this._isOpen;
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
    this.positionPanel(col);

    this.config.container.appendChild(this.panel);

    // Dismiss handlers
    this.outsideClickHandler = (e: MouseEvent) => {
      if (this.panel && !this.panel.contains(e.target as Node)) {
        this.close();
      }
    };
    // Delay to avoid the opening click triggering close
    const outside = this.outsideClickHandler;
    setTimeout(() => {
      if (this.outsideClickHandler === outside) document.addEventListener('mousedown', outside);
    }, 0);

    this.escapeHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.close();
      }
    };
    document.addEventListener('keydown', this.escapeHandler);

    // Focus the value input
    const input = this.panel.querySelector<HTMLInputElement>('.wit-filter-value')!;
    const focus = input.style.display === 'none' ? this.panel.querySelector('select') : input;
    focus?.focus({preventScroll:true});
  }

  /** Close the filter panel. */
  close(): void {
    if (!this._isOpen) return;

    if (this.outsideClickHandler) {
      document.removeEventListener('mousedown', this.outsideClickHandler);
      this.outsideClickHandler = null;
    }
    if (this.escapeHandler) {
      document.removeEventListener('keydown', this.escapeHandler);
      this.escapeHandler = null;
    }

    if (this.panel && this.panel.parentElement) {
      this.panel.parentElement.removeChild(this.panel);
    }
    this.panel = null;
    this._isOpen = false;
    this._currentCol = -1;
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
      if (op && !unchanged) {
        this.config.onApply(this._currentCol, op, valueInput.value,
          op === 'between' ? valueToInput.value || undefined : undefined);
      }
      this.close();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'wit-filter-clear';
    clearBtn.textContent = this.locale?.filter?.clear ?? 'Clear';
    clearBtn.addEventListener('click', () => {
      this.config.onClear(this._currentCol);
      this.close();
    });

    btnContainer.appendChild(applyBtn);
    btnContainer.appendChild(clearBtn);

    // Enter key applies filter
    const handleEnter = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        applyBtn.click();
      }
    };
    valueInput.addEventListener('keydown', handleEnter);
    valueToInput.addEventListener('keydown', handleEnter);

    // Stop event propagation to prevent grid keyboard handling, but allow Escape to close
    this.panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.close();
      }
      e.stopPropagation();
    });
    this.panel.addEventListener('mousedown', (e) => e.stopPropagation());

    this.panel.appendChild(select);
    this.panel.appendChild(inputs);
    this.panel.appendChild(btnContainer);
  }

  private positionPanel(col: number): void {
    if (!this.panel) return;

    const layout = this.config.layoutEngine;
    const scroll = this.config.scrollManager;

    // Compute column header position
    let colX = layout.rowNumberWidth;
    for (let i = 0; i < col; i++) {
      colX += layout.getColumnWidth(i);
    }
    const colWidth = layout.getColumnWidth(col);
    const headerHeight = layout.headerHeight;

    // Viewport-relative position (subtract scroll offset)
    const left = colX - scroll.scrollX;
    const top = headerHeight;

    // Keep room for both bounds and localized action labels.
    const panelWidth = Math.max(colWidth, 232);

    this.panel.style.left = `clamp(0px, ${left}px, 100% - ${panelWidth}px)`;
    this.panel.style.maxHeight = `calc(100% - ${top}px)`;
    this.panel.style.top = `${top}px`;
    this.panel.style.width = `${panelWidth}px`;
  }

  private applyStyles(): void {
    if (!this.panel) return;
    const theme = this.config.theme;

    Object.assign(this.panel.style, {
      position: 'absolute',
      zIndex: '30',
      maxWidth: '100%',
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
    `;
    this.panel.appendChild(style);
  }
}
