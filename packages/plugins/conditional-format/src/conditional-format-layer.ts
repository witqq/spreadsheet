// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * ConditionalFormatLayer — renders cell backgrounds, data bars, and icons
 * based on conditional formatting rules.
 *
 * The plugin paints backgrounds before native cell content and supplies text formatting on demand.
 */

import type { RenderLayer, RenderContext } from '@witqq/spreadsheet';
import type {
  ConditionalFormatRule,
  ComparisonOperator,
  CellData,
  CellValue,
} from '@witqq/spreadsheet';
import type { CellStore } from '@witqq/spreadsheet';
import type { DataView } from '@witqq/spreadsheet';

interface CellArea {
  ctx: CanvasRenderingContext2D;
  x: number;
  y: number;
  width: number;
  height: number;
}

function fill(area: CellArea, color: string, alpha = 1, width = area.width): void {
  const { ctx, x, y, height } = area;
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.fillRect(x, y, width, height);
  ctx.globalAlpha = 1;
}

export class ConditionalFormatLayer implements RenderLayer {
  private readonly cellStore: CellStore;
  private readonly dataView: DataView;
  private rules: ConditionalFormatRule[] = [];
  private hasTextRules = false;

  constructor(cellStore: CellStore, dataView: DataView,
    private readonly phase: 'all' | 'background' | 'foreground' = 'all') {
    this.cellStore = cellStore;
    this.dataView = dataView;
  }

  setRules(rules: ConditionalFormatRule[]): void {
    this.rules = [...rules].sort((a, b) => a.priority - b.priority);
    this.hasTextRules = rules.some(rule => rule.condition.type === 'iconSet' || rule.style?.textColor);
  }

  getRules(): readonly ConditionalFormatRule[] {
    return this.rules;
  }

  render(rc: RenderContext): void {
    if (rc.renderMode === 'placeholder' || this.rules.length === 0) return;

    const { ctx, geometry, viewport, scrollX, scrollY, canvasWidth, canvasHeight, mergeManager } = rc;
    const colRects = geometry.computeColumnRects();
    const headerHeight = geometry.headerHeight;
    const rnWidth = geometry.rowNumberWidth;

    ctx.save();
    ctx.beginPath();
    ctx.rect(rnWidth, headerHeight, canvasWidth - rnWidth, canvasHeight - headerHeight);
    ctx.clip();

    // Paint on top of background; alpha blending makes gradients/bars translucent
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = `${rc.theme.fonts.cellSize}px ${rc.theme.fonts.cell}`;

    for (let r = viewport.startRow; r <= viewport.endRow; r++) {
      const physRow = this.dataView.getPhysicalRow(r);

      for (let c = viewport.startCol; c <= viewport.endCol && c < colRects.length; c++) {
        if (mergeManager?.isHiddenCell(physRow, c)) continue;

        const cellData = this.cellStore.get(physRow, c);
        if (!cellData || cellData.value == null) continue;

        const cr = colRects[c];
        if (!cr) continue;

        const rowY = geometry.getRowY(r);
        const rowH = geometry.getRowHeight(r);
        const x = cr.x - scrollX;
        const y = headerHeight + rowY - scrollY;

        // Compute merged cell dimensions
        let cellWidth = cr.width;
        let cellHeight = rowH;
        if (mergeManager?.isAnchorCell(physRow, c)) {
          const region = mergeManager.getMergedRegion(physRow, c);
          if (region) {
            cellWidth = 0;
            for (let mc = region.startCol; mc <= region.endCol && mc < colRects.length; mc++) {
              cellWidth += colRects[mc].width;
            }
            cellHeight = 0;
            for (let mr = region.startRow; mr <= region.endRow; mr++) {
              const logicalMr = this.dataView.getLogicalRow(mr);
              if (logicalMr !== undefined) {
                cellHeight += geometry.getRowHeight(logicalMr);
              }
            }
          }
        }

        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 1, y + 1, cellWidth - 2, cellHeight - 2);
        ctx.clip();
        const format = this.evaluate(physRow, c, cellData, { ctx, x, y, width: cellWidth, height: cellHeight });
        // Standalone layers may also be used outside a grid with no native text renderer.
        if (format && this.phase !== 'background') {
          ctx.fillStyle = format.textColor ?? rc.theme.colors.cellText;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.fillText(cellData.displayValue ?? format.displayValue ?? String(cellData.value), x + 4, y + cellHeight / 2);
        }
        ctx.restore();
      }
    }

    ctx.restore();
  }

  /** The grid supplies the real cell to its type renderer, without mutating stored styles. */
  getTextFormat(row: number, col: number, cell: CellData) {
    return this.hasTextRules ? this.evaluate(row, col, cell) : undefined;
  }

  /** A background pass and a text lookup must observe the same priority and stopIfTrue rules. */
  private evaluate(row: number, col: number, cell: CellData, paint?: CellArea) {
    const value = toNumber(cell.value);
    if (value === null) return;
    let textColor: string | undefined;
    let displayValue: string | undefined;
    const includeText = !paint || this.phase !== 'background';
    const background = this.phase === 'foreground' ? undefined : paint;
    for (const rule of this.rules) {
      const { startRow, endRow, startCol, endCol } = rule.range;
      if (row < startRow || row > endRow || col < startCol || col > endCol) continue;
      const condition = rule.condition;

      switch (condition.type) {
        case 'value':
          if (!evaluateComparison(value, condition.operator, condition.value, condition.value2)) continue;
          if (background && rule.style?.bgColor) fill(background, rule.style.bgColor);
          if (includeText && rule.style?.textColor) textColor = rule.style.textColor;
          break;
        case 'gradientScale':
          if (condition.stops.length < 2) continue;
          if (background) fill(background, interpolateColor(value, condition.stops), 0.5);
          break;
        case 'dataBar': {
          const min = condition.minValue ?? 0;
          const max = condition.maxValue ?? 100;
          if (max <= min) continue;
          if (background) {
            const ratio = Math.max(0, Math.min(1, (value - min) / (max - min)));
            fill(background, condition.color, 0.3, Math.round(background.width * ratio));
          }
          break;
        }
        case 'iconSet':
          // An explicit display string may carry a calculation error.
          if (cell.displayValue !== undefined) continue;
          if (includeText) {
            const sorted = [...condition.thresholds].sort((a, b) => b.value - a.value);
            const icon = (sorted.find(t => value >= t.value) ?? sorted.at(-1))?.icon;
            if (icon) displayValue = icon;
          }
          break;
      }
      if (rule.stopIfTrue) break;
    }
    if (textColor || displayValue) return { textColor, displayValue };
  }
}

// ─── Utility functions ────────────────────────────────────────

export function toNumber(value: CellValue): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const n = parseFloat(value);
    return isNaN(n) ? null : n;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return null;
}

export function evaluateComparison(
  cellValue: CellValue,
  operator: ComparisonOperator,
  threshold: number,
  threshold2?: number,
): boolean {
  const num = toNumber(cellValue);
  if (num === null) return false;

  switch (operator) {
    case 'greaterThan':
      return num > threshold;
    case 'lessThan':
      return num < threshold;
    case 'greaterThanOrEqual':
      return num >= threshold;
    case 'lessThanOrEqual':
      return num <= threshold;
    case 'equal':
      return num === threshold;
    case 'notEqual':
      return num !== threshold;
    case 'between':
      return threshold2 !== undefined && num >= threshold && num <= threshold2;
    case 'notBetween':
      return threshold2 !== undefined && (num < threshold || num > threshold2);
  }
}

export function interpolateColor(
  value: number,
  stops: readonly { readonly value: number; readonly color: string }[],
): string {
  if (stops.length === 0) return 'transparent';
  if (stops.length === 1) return stops[0].color;

  const sorted = [...stops].sort((a, b) => a.value - b.value);

  if (value <= sorted[0].value) return sorted[0].color;
  if (value >= sorted[sorted.length - 1].value) return sorted[sorted.length - 1].color;

  for (let i = 0; i < sorted.length - 1; i++) {
    if (value >= sorted[i].value && value <= sorted[i + 1].value) {
      const t = (value - sorted[i].value) / (sorted[i + 1].value - sorted[i].value);
      return lerpColor(sorted[i].color, sorted[i + 1].color, t);
    }
  }

  return sorted[sorted.length - 1].color;
}

function lerpColor(color1: string, color2: string, t: number): string {
  const rgb1 = parseHexColor(color1);
  const rgb2 = parseHexColor(color2);
  if (!rgb1 || !rgb2) return color1;

  const r = Math.round(rgb1.r + (rgb2.r - rgb1.r) * t);
  const g = Math.round(rgb1.g + (rgb2.g - rgb1.g) * t);
  const b = Math.round(rgb1.b + (rgb2.b - rgb1.b) * t);

  return `rgb(${r},${g},${b})`;
}

function parseHexColor(hex: string): { r: number; g: number; b: number } | null {
  const match = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!match) return null;
  return {
    r: parseInt(match[1], 16),
    g: parseInt(match[2], 16),
    b: parseInt(match[3], 16),
  };
}
