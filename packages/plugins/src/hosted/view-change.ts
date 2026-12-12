// SPDX-License-Identifier: BUSL-1.1
import type { SpreadsheetViewSettings } from './types';

export type ViewChange = (base: SpreadsheetViewSettings) => SpreadsheetViewSettings;
type ColumnSetting = { columnId: string };
type Filters = NonNullable<SpreadsheetViewSettings['filters']>;
type Sort = NonNullable<SpreadsheetViewSettings['sort']>;

function conditions({ filters, filter }: SpreadsheetViewSettings): Filters {
  if (filters) return filters;
  return filter ? [{ columnId: filter.columnId, operator: 'contains', value: filter.text }] : [];
}

function sameFilter(a: Filters[number], b: Filters[number]) {
  if (a.operator !== b.operator || a.value !== b.value || a.valueTo !== b.valueTo) return false;
  if (!a.values || !b.values) return a.values === b.values;
  return a.values.length === b.values.length && a.values.every((value, i) => value === b.values?.[i]);
}

function byColumn<T extends ColumnSetting>(items: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.columnId);
    if (group) group.push(item);
    else groups.set(item.columnId, [item]);
  }
  return groups;
}

// setColumnFilter replaces every condition on one column. Carry that group together,
// even when the engine reports all the other columns again in a different order.
function columnChange<T extends ColumnSetting>(
  previous: readonly T[], next: readonly T[], equal: (a: T, b: T) => boolean,
) {
  if (previous === next) return;
  const before = byColumn(previous);
  const after = byColumn(next);
  const changed = new Set([...before.keys(), ...after.keys()]);
  for (const [id, group] of after) {
    const prior = before.get(id);
    if (prior?.length === group.length && group.every((value, i) => equal(value, prior[i])))
      changed.delete(id);
  }
  if (!changed.size) return;
  const replacements = next.filter(item => changed.has(item.columnId));
  return (base: readonly T[]) => {
    const kept = base.filter(item => !changed.has(item.columnId));
    if (kept.length === base.length && !replacements.length) return;
    return [...kept, ...replacements];
  };
}

function sortChange(previous: Sort, next: Sort) {
  if (previous === next) return;
  const before = new Map(previous.map(key => [key.columnId, key.direction]));
  const after = new Set(next.map(key => key.columnId));
  const retained = previous.filter(key => after.has(key.columnId));
  const reordered = next.filter(key => before.has(key.columnId))
    .some((key, i) => key.columnId !== retained[i]?.columnId);
  const changed = next.filter(key => before.get(key.columnId) !== key.direction);
  if (!reordered && !changed.length && retained.length === previous.length) return;

  return (base: Sort) => {
    const keys = new Map(base.map(key => [key.columnId, key]));
    for (const id of before.keys()) if (!after.has(id)) keys.delete(id);
    const existing = [...keys.keys()];
    for (const key of changed) {
      if (keys.get(key.columnId)?.direction !== key.direction) keys.set(key.columnId, key);
    }

    // Keep confirmed priorities unless the gesture actually reordered existing keys.
    // Insert new keys before their next surviving neighbour, or append at the end.
    const anchors = new Set(existing);
    const order: string[] = [];
    const insertions = new Map<string, string[]>();
    let pending: string[] = [];
    for (const id of after) {
      if (!keys.has(id)) continue;
      if (!anchors.has(id)) pending.push(id);
      else {
        order.push(id);
        insertions.set(id, pending);
        pending = [];
      }
    }
    let index = 0;
    const ids = existing.flatMap(id => {
      const current = reordered && after.has(id) ? order[index++] : id;
      return [...(insertions.get(current) ?? []), current];
    });
    const result = [...ids, ...pending].map(id => keys.get(id)!);
    if (result.length !== base.length || result.some((key, i) => key !== base[i])) return result;
  };
}

/** Capture one grid gesture independently of the fate of earlier optimistic changes. */
export function viewChange(previous: SpreadsheetViewSettings, next: SpreadsheetViewSettings): ViewChange {
  const sort = sortChange(previous.sort ?? [], next.sort ?? []);
  const widths = columnChange(previous.widths ?? [], next.widths ?? [], (a, b) => a.pixels === b.pixels);
  const filters = columnChange(conditions(previous), conditions(next), sameFilter);
  return base => {
    const updatedSort = sort?.(base.sort ?? []);
    const updatedWidths = widths?.(base.widths ?? []);
    const updatedFilters = filters?.(conditions(base));
    if (!updatedSort && !updatedWidths && !updatedFilters) return base;
    const result = { ...base };
    if (updatedSort) result.sort = updatedSort;
    if (updatedWidths) result.widths = updatedWidths;
    if (updatedFilters) {
      delete result.filter;
      delete result.filters;
      const first = updatedFilters[0];
      if (updatedFilters.length === 1 && first.operator === 'contains' && typeof first.value === 'string')
        result.filter = { columnId: first.columnId, text: first.value };
      else result.filters = updatedFilters;
    }
    return result;
  };
}
