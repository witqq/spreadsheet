// SPDX-License-Identifier: BUSL-1.1
import { expect, it } from 'vitest';
import { viewChange } from '../src/hosted/view-change';

const a = { columnId: 'a', direction: 'asc' } as const;
const b = { columnId: 'b', direction: 'desc' } as const;
const c = { columnId: 'c', direction: 'asc' } as const;
const first = { columnId: 'a', operator: 'contains', value: '1' } as const;
const second = { columnId: 'b', operator: 'contains', value: 'x' } as const;

it('applies the second filter alone after rejection, or alongside the latest confirmed filter', () => {
  const add = viewChange({ filter: { columnId: 'a', text: '1' } }, { filters: [first, second] });
  expect(add({})).toStrictEqual({ filter: { columnId: 'b', text: 'x' } });
  const remote = { ...first, value: '2' };
  expect(add({ filters: [remote] })).toStrictEqual({ filters: [remote, second] });
});

it('replaces a whole filter group and preserves other columns despite field order changes', () => {
  const values = [null, 0, false, '001'];
  const group = [
    { columnId: 'a', operator: 'between', value: 1, valueTo: 4 },
    { columnId: 'a', operator: 'notEquals', value: 3 },
  ] as const;
  const replace = viewChange(
    { filters: [first, { values, operator: 'in', columnId: 'b' }] },
    { filters: [{ columnId: 'b', operator: 'in', values: [...values] }, ...group] },
  );
  expect(replace({ filters: [first, second] })).toStrictEqual({ filters: [second, ...group] });
});

it('keeps explicit clears scoped to the visible columns', () => {
  const clear = viewChange({ filter: { columnId: 'a', text: '1' }, sort: [a] }, { filters: [], sort: [] });
  expect(clear({ filters: [first], sort: [a] })).toStrictEqual({ filters: [], sort: [] });
  expect(clear({ filters: [first, second], sort: [a, b] })).toStrictEqual({
    filter: { columnId: 'b', text: 'x' }, sort: [b],
  });
  expect(clear({})).toStrictEqual({});
});

it('retains the confirmed direction of unaffected keys without restoring a rejected key', () => {
  const add = viewChange({ sort: [a] }, { sort: [a, b] });
  expect(add({})).toStrictEqual({ sort: [b] });
  const descending = { ...a, direction: 'desc' } as const;
  expect(add({ sort: [c, descending] })).toStrictEqual({ sort: [c, descending, b] });
  const toggle = viewChange({ sort: [a, b] }, { sort: [descending, b] });
  expect(toggle({ sort: [b, a] })).toStrictEqual({ sort: [b, descending] });
  expect(toggle({ sort: [b] })).toStrictEqual({ sort: [descending, b] });
});

it('respects explicit sort priorities, including insertions and external keys', () => {
  const reorder = viewChange({ sort: [a, b] }, { sort: [b, a] });
  expect(reorder({ sort: [a, c, b] })).toStrictEqual({ sort: [b, c, a] });
  const insert = viewChange({ sort: [a, c] }, { sort: [a, b, c] });
  expect(insert({ sort: [c] })).toStrictEqual({ sort: [b, c] });
});

it('replays a resize without importing a pending width or replacing host decoration', () => {
  const widthA = { columnId: 'a', pixels: 220 };
  const widthB = { columnId: 'b', pixels: 300 };
  const resize = viewChange({ widths: [widthA] }, { widths: [widthA, widthB] });
  const decorators = [{ rowId: 'first', columnId: 'a', progress: 0.5 }];
  expect(resize({ decorators })).toStrictEqual({ decorators, widths: [widthB] });
});
