// SPDX-License-Identifier: BUSL-1.1
import type {
  ConditionalFormatRule,
  FilterOperator,
  SpreadsheetTheme,
  SpreadsheetLocale,
} from '@witqq/spreadsheet';

type FilterValue = string | number | boolean | null;

export interface SpreadsheetAddress {
  rowId: string;
  columnId: string;
}

export interface SpreadsheetRow {
  id: string;
  /** Original text in column order. A formula starts with "=". */
  cells: readonly string[];
}

export interface SpreadsheetColumn {
  id: string;
  title: string;
}

export interface SpreadsheetViewSettings {
  sort?: readonly { columnId: string; direction: 'asc' | 'desc' }[];
  filter?: { columnId: string; text: string };
  filters?: readonly {
    columnId: string;
    operator: FilterOperator;
    value?: FilterValue;
    valueTo?: FilterValue;
    values?: FilterValue[];
  }[];
  widths?: readonly { columnId: string; pixels: number }[];
  conditionalFormatting?: readonly (Omit<ConditionalFormatRule, 'range'> & {
    range: { startRowId: string; startColumnId: string; endRowId: string; endColumnId: string };
  })[];
  decorators?: readonly (SpreadsheetAddress & {
    progress?: number;
    link?: { url: string; title?: string };
    imageUrl?: string;
    treeLevel?: number;
    expanded?: boolean;
    sortDirection?: 'asc' | 'desc';
  })[];
}

export interface SpreadsheetSnapshot {
  columns: readonly SpreadsheetColumn[];
  rows: readonly SpreadsheetRow[];
  view?: SpreadsheetViewSettings;
}

export interface SpreadsheetPresence extends SpreadsheetAddress {
  clientId: string;
  name: string;
  color: string;
}

export type SpreadsheetCommand =
  | { type: 'setCells'; edits: (SpreadsheetAddress & { value: string })[] }
  | { type: 'insertRow'; rowId: string; position: 'before' | 'after' }
  | { type: 'deleteRow'; rowId: string }
  | { type: 'insertColumn'; columnId: string; position: 'before' | 'after' }
  | { type: 'deleteColumn'; columnId: string }
  | { type: 'setView'; view: SpreadsheetViewSettings }
  | { type: 'replaceTable'; snapshot: SpreadsheetSnapshot };

export interface HostedSpreadsheetOptions {
  snapshot: SpreadsheetSnapshot;
  editable: boolean;
  /** Synchronously capture a new operation in the host's outbox before teardown or permission changes. */
  onPending?: (command: SpreadsheetCommand, id: string) => void;
  /** Persist the command and ID before awaiting the server. Resolve on acceptance, reject on failure. */
  onCommand: (command: SpreadsheetCommand, id: string) => void | Promise<void>;
  onCommandError?: (error: unknown, command: SpreadsheetCommand, id: string) => void;
  onSelectionChange?: (address: SpreadsheetAddress | null) => void;
  onDraftChange?: (draft: SpreadsheetAddress & { value: string }) => void;
  onDetachedDraft?: (draft: SpreadsheetAddress & { value: string }) => void;
  onLink?: (url: string) => void;
  /** Resolve document-provided image URLs under the host's network policy. Omit to disable images. */
  resolveImage?: (url: string) => string | undefined;
  theme?: SpreadsheetTheme;
  locale?: SpreadsheetLocale;
}
