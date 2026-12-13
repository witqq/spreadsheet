// SPDX-License-Identifier: BUSL-1.1
import type { ComparisonOperator, ConditionalFormatCondition, ConditionalFormatRule, FilterCondition, FilterOperator } from '@witqq/spreadsheet';
import { enLocale, lightTheme } from '@witqq/spreadsheet';
import { ICON_SETS } from '../../conditional-format/src/index';
import { FormulaBudget } from '../../formula/src/budget';
import { FormulaError, FormulaErrorType } from '../../formula/src/types';
import { indices } from './formula-rebase';
import type { HostedSpreadsheetOptions, HostedSpreadsheetUpdate, SpreadsheetSnapshot } from './types';

export function columnWidth(width: number): number {
  if (!Number.isFinite(width) || width <= 0) throw new RangeError('Column width must be positive');
  return width;
}

// Swift carries the hosted settings as JSON dictionaries. Validate the fields consumed by
// the engine, including those first read when a second rule or a matching row appears.
function isRecord(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const optionalNumber = (value: unknown) => value === undefined || Number.isFinite(value);
const optionalString = (value: unknown) => value === undefined || typeof value === 'string';
const optionalBoolean = (value: unknown) => value === undefined || typeof value === 'boolean';
const validIds = (ids: unknown) => Array.isArray(ids) && ids.length > 0 && ids.every(id=>typeof id === 'string');
const isDirection = (value: unknown) => value === 'asc' || value === 'desc';
const isFilterValue = (value: unknown) =>
  value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);

// The built-in theme and English translations cover all fields consumed by the grid.
// Locales allow partial overrides. A supplied list must still cover every weekday or month.
function checkFields(value: unknown, defaults: object, path: string, partial: boolean): void {
  if (!isRecord(value)) throw new TypeError(`Invalid spreadsheet ${path}`);
  for (const [key, example] of Object.entries(defaults)) {
    const field = (value as Record<string, unknown>)[key];
    if (partial && field === undefined) continue;
    const name = `${path}.${key}`;
    if (Array.isArray(example)) {
      if (!Array.isArray(field) || field.length !== example.length ||
          example.some((_, index) => typeof field[index] !== 'string'))
        throw new TypeError(`Invalid spreadsheet ${name}`);
    } else if (typeof example === 'object') {
      checkFields(field, example, name, partial);
    } else if (typeof example === 'number') {
      if (typeof field !== 'number' || !Number.isFinite(field) || field < 0)
        throw new TypeError(`Invalid spreadsheet ${name}`);
    } else if (typeof field !== 'string') {
      throw new TypeError(`Invalid spreadsheet ${name}`);
    }
  }
}

/** Validate presentation changes even when the document itself is unchanged. */
export function checkPresentation({ theme, locale, presence, editable, editOnTap }: HostedSpreadsheetUpdate): void {
  if (!optionalBoolean(editable) || !optionalBoolean(editOnTap))
    throw new TypeError('Invalid spreadsheet editing flags');
  if (theme !== undefined) {
    checkFields(theme, lightTheme, 'theme', false);
    if (!theme.dimensions.rowHeight || !theme.fonts.cellSize || !theme.fonts.headerSize)
      throw new RangeError('Row height and font sizes must be positive');
  }
  if (locale !== undefined) {
    checkFields(locale, enLocale, 'locale', true);
    if (locale.formatLocale !== undefined) Intl.getCanonicalLocales(locale.formatLocale);
  }
  if (presence !== undefined) {
    if (!Array.isArray(presence)) throw new TypeError('Spreadsheet presence requires an array');
    for (const cursor of presence) {
      if (!isRecord(cursor) || typeof cursor.clientId !== 'string' || typeof cursor.name !== 'string' ||
          typeof cursor.color !== 'string' || typeof cursor.rowId !== 'string' || typeof cursor.columnId !== 'string' ||
          !optionalString(cursor.endRowId) || !optionalString(cursor.endColumnId) ||
          (cursor.ranges !== undefined && (!Array.isArray(cursor.ranges) ||
            !cursor.ranges.every((range: {rowIds:unknown;columnIds:unknown}) =>
              isRecord(range) && validIds(range.rowIds) && validIds(range.columnIds)))))
        throw new TypeError('Invalid spreadsheet presence');
    }
  }
}

const comparisons = new Set<ComparisonOperator>([
  'greaterThan','lessThan','greaterThanOrEqual','lessThanOrEqual','equal','notEqual','between','notBetween',
]);
const filterOperators = new Set<FilterOperator>([
  'equals','notEquals','contains','startsWith','endsWith','greaterThan','lessThan','greaterThanOrEqual',
  'lessThanOrEqual','between','in','notIn','isEmpty','isNotEmpty',
]);

function validCondition(condition: ConditionalFormatCondition): boolean {
  switch (condition?.type) {
    case 'value':
      return comparisons.has(condition.operator) && Number.isFinite(condition.value) && optionalNumber(condition.value2);
    case 'gradientScale':
      return Array.isArray(condition.stops) &&
        condition.stops.every(stop => stop && typeof stop.color === 'string' && Number.isFinite(stop.value));
    case 'iconSet':
      return typeof condition.iconSet === 'string' && Object.hasOwn(ICON_SETS,condition.iconSet) &&
        optionalBoolean(condition.showValue) && Array.isArray(condition.thresholds) &&
        condition.thresholds.every(stop => stop && typeof stop.icon === 'string' && Number.isFinite(stop.value));
    case 'dataBar':
      return typeof condition.color === 'string' && optionalNumber(condition.minValue) &&
        optionalNumber(condition.maxValue) && optionalBoolean(condition.showValue);
    default:
      return false;
  }
}

/** Resolve data-dependent settings before touching the live grid or releasing an editor. */
export function prepareSnapshot(snapshot: SpreadsheetSnapshot, resolveImage?: HostedSpreadsheetOptions['resolveImage']) {
  const rows = indices(snapshot.rows);
  const columns = indices(snapshot.columns);
  for (const column of snapshot.columns) {
    if (typeof column.id !== 'string' || typeof column.title !== 'string')
      throw new TypeError('Spreadsheet columns require string IDs and titles');
  }
  for (const row of snapshot.rows) {
    if (typeof row.id !== 'string' || !Array.isArray(row.cells) || row.cells.some(value => typeof value !== 'string'))
      throw new TypeError('Spreadsheet rows require string IDs and cell sources');
  }
  const {view = {},calculation:policy = {}} = snapshot;
  if (!isRecord(view) || !isRecord(policy)) throw new TypeError('Spreadsheet settings require objects');
  for (const list of [view.widths,view.sort,view.filters,view.conditionalFormatting,view.decorators,policy.errors]) {
    if (list !== undefined && (!Array.isArray(list) || !list.every(isRecord)))
      throw new TypeError('Spreadsheet settings require arrays of records');
  }
  const widths = new Map<number, number>();
  for (const {columnId,pixels} of view.widths ?? []) {
    if (typeof columnId !== 'string') throw new TypeError('Column widths require a column ID');
    const col = columns.get(columnId);
    if (col !== undefined) widths.set(col, columnWidth(pixels));
  }

  if (!optionalBoolean(policy.numericReferences) && policy.numericReferences !== 'arithmetic')
    throw new TypeError('Invalid numeric reference policy');
  if (policy.limits !== undefined && !isRecord(policy.limits))
    throw new TypeError('Formula limits require an object');
  const limits = policy.limits && new FormulaBudget(policy.limits).limits;
  const errors = new Map<string, FormulaError>();
  for (const cell of policy.errors ?? []) {
    if (typeof cell.rowId !== 'string' || typeof cell.columnId !== 'string' || typeof cell.message !== 'string')
      throw new TypeError('Invalid calculation error');
    const row = rows.get(cell.rowId), col = columns.get(cell.columnId);
    if (row !== undefined && col !== undefined)
      errors.set(row + ':' + col, new FormulaError(FormulaErrorType.VALUE,cell.message));
  }

  const rules: ConditionalFormatRule[] = [];
  for (const rule of view.conditionalFormatting ?? []) {
    const {range,style} = rule;
    if (!isRecord(range) || typeof range.startRowId !== 'string' || typeof range.endRowId !== 'string' ||
        typeof range.startColumnId !== 'string' || typeof range.endColumnId !== 'string' ||
        typeof rule.id !== 'string' || !Number.isFinite(rule.priority) || !optionalBoolean(rule.stopIfTrue) ||
        !validCondition(rule.condition) || (style !== undefined &&
          (!isRecord(style) || !optionalString(style.bgColor) || !optionalString(style.textColor))))
      throw new TypeError('Invalid conditional formatting rule');
    const startRow = rows.get(range.startRowId), endRow = rows.get(range.endRowId);
    const startCol = columns.get(range.startColumnId), endCol = columns.get(range.endColumnId);
    if (startRow === undefined || endRow === undefined || startCol === undefined || endCol === undefined) continue;
    rules.push({...rule,range:{
      startRow:Math.min(startRow,endRow),endRow:Math.max(startRow,endRow),
      startCol:Math.min(startCol,endCol),endCol:Math.max(startCol,endCol),
    }});
  }
  const sort = (view.sort ?? []).flatMap(({columnId,direction}) => {
    if (typeof columnId !== 'string' || !isDirection(direction)) throw new TypeError('Invalid sort setting');
    const col = columns.get(columnId);
    return col === undefined ? [] : [{col,direction}];
  });
  const simple = view.filter;
  if (simple !== undefined && (!isRecord(simple) || typeof simple.columnId !== 'string' || typeof simple.text !== 'string'))
    throw new TypeError('Invalid text filter');
  const conditions = view.filters ?? (simple ? [{columnId:simple.columnId,operator:'contains' as const,value:simple.text}] : []);
  const filters = new Map<number,FilterCondition[]>();
  for (const {columnId,...condition} of conditions) {
    const {operator,value,valueTo,values} = condition;
    if (typeof columnId !== 'string' || !filterOperators.has(operator) ||
        (value !== undefined && !isFilterValue(value)) || (valueTo !== undefined && !isFilterValue(valueTo)) ||
        (values !== undefined && (!Array.isArray(values) || !values.every(isFilterValue))))
      throw new TypeError('Invalid column filter');
    const col = columns.get(columnId);
    if (col === undefined) continue;
    const group = filters.get(col) ?? [];
    group.push({...condition,col});
    filters.set(col,group);
  }
  const decorators = prepareDecorators(view, rows, columns, resolveImage);
  return {rows,columns,widths,limits,errors,rules,sort,filters,decorators};
}

export function prepareDecorators(
  view: NonNullable<SpreadsheetSnapshot['view']>, rows: ReadonlyMap<string,number>,
  columns: ReadonlyMap<string,number>, resolveImage?: HostedSpreadsheetOptions['resolveImage'],
) {
  return (view.decorators ?? []).flatMap(({rowId,columnId,expanded,link,imageUrl,...metadata}) => {
    const {progress,treeLevel,sortDirection} = metadata;
    if (typeof rowId !== 'string' || typeof columnId !== 'string' || !optionalBoolean(expanded) ||
        !optionalString(imageUrl) || !optionalNumber(progress) || !optionalNumber(treeLevel) ||
        ('errorMessage' in metadata && !optionalString(metadata.errorMessage)) ||
        (sortDirection !== undefined && !isDirection(sortDirection)) ||
        (link !== undefined && (!isRecord(link) || typeof link.url !== 'string' || !optionalString(link.title))))
      throw new TypeError('Invalid cell decorator');
    const row = rows.get(rowId), col = columns.get(columnId);
    if (row === undefined || col === undefined) return [];
    return [{row,col,metadata:{...metadata,treeExpanded:expanded,
      link:link && {url:link.url,label:link.title},imageUrl:imageUrl && resolveImage?.(imageUrl)}}];
  });
}
