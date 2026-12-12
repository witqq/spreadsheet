// SPDX-License-Identifier: BUSL-1.1
import { expect, it } from 'vitest';
import { prepareSnapshot } from '../src/hosted/prepare-snapshot';
import type { SpreadsheetSnapshot } from '../src/hosted/types';

const sheet = { columns: [{ id: 'a', title: 'A' }], rows: [{ id: 'r', cells: ['2'] }] };
const invalid = { toString: 'text' };
const rule = {
  id: 'positive',
  priority: 1,
  range: { startRowId: 'r', endRowId: 'r', startColumnId: 'a', endColumnId: 'a' },
  condition: { type: 'value', operator: 'greaterThan', value: 0 },
};

it.each([
  { filter: { columnId: 'a', text: invalid } },
  { filters: [{ columnId: 'a', operator: 'between', value: 0, valueTo: invalid }] },
  { filters: [{ columnId: 'a', operator: 'in', values: [2, invalid] }] },
  { conditionalFormatting: [rule, { ...rule, id: 'other', priority: invalid }] },
  { conditionalFormatting: [{ ...rule, style: { bgColor: invalid } }] },
  { conditionalFormatting: [{ ...rule, condition: { ...rule.condition, value: invalid } }] },
  { decorators: [{ rowId: 'r', columnId: 'a', treeLevel: invalid }] },
])('rejects malformed settings before a plugin reads them: %j', (view) => {
  expect(() => prepareSnapshot({ ...sheet, view } as unknown as SpreadsheetSnapshot)).toThrow(TypeError);
});

it('preserves mixed filter values and ignores a removed column', () => {
  const values = [null, false, 0, '002'];
  const prepared = prepareSnapshot({
    ...sheet,
    view: {
      filters: [
        { columnId: 'a', operator: 'in', values },
        { columnId: 'removed', operator: 'isEmpty' },
      ],
    },
  });
  expect([...prepared.filters]).toEqual([[0, [{ col: 0, operator: 'in', values }]]]);
});
