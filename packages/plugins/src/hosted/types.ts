// SPDX-License-Identifier: BUSL-1.1
import type {
  ConditionalFormatRule,
  FilterOperator,
  SpreadsheetTheme,
  SpreadsheetLocale,
} from '@witqq/spreadsheet';

type FilterValue = string | number | boolean | null;
import type { FormulaLimits } from '../../formula/src/budget';
import type { SpreadsheetEngine, EditorCloseReason } from '@witqq/spreadsheet';

export interface SpreadsheetAddress {
  rowId: string;
  columnId: string;
}
export interface SpreadsheetDraft extends SpreadsheetAddress {
  originalValue: string;
  value: string;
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
  /** Optional application data policy shared by all clients rendering this snapshot. */
  calculation?: {
    numericReferences?: boolean | 'arithmetic';
    limits?: Partial<FormulaLimits>;
    errors?: readonly (SpreadsheetAddress & { message: string })[];
  };
  columns: readonly SpreadsheetColumn[];
  rows: readonly SpreadsheetRow[];
  view?: SpreadsheetViewSettings;
}

/** Exact membership of a rectangular selection in the sender's view. */
export interface SpreadsheetRange {
  rowIds: readonly string[];
  columnIds: readonly string[];
}

export interface SpreadsheetSelection extends SpreadsheetAddress {
  endRowId?: string;
  endColumnId?: string;
  /** Authoritative when supplied. Endpoints alone cannot represent filtered or disjoint ranges. */
  ranges?: readonly SpreadsheetRange[];
}

export interface SpreadsheetPresence extends SpreadsheetSelection {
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
  onSelectionChange?: (address: SpreadsheetSelection | null) => void;
  onDraftChange?: (draft: SpreadsheetDraft) => void;
  onDraftOpen?: (draft: SpreadsheetDraft) => void;
  onDraftClose?: (draft: SpreadsheetDraft, reason: EditorCloseReason) => void;
  onDraftCancel?: (draft: SpreadsheetDraft) => void;
  onDetachedDraft?: (draft: SpreadsheetDraft) => void;
  beforeCommit?: (draft: SpreadsheetDraft & {reason: EditorCloseReason}) => boolean;
  getEditorLabel?: (address: SpreadsheetAddress) => string | undefined;
  onReady?: (engine: SpreadsheetEngine) => void;
  editOnTap?: boolean;
  defaultColumnWidth?: number;
  onLink?: (url: string) => void;
  /** Resolve document-provided image URLs under the host's network policy. Omit to disable images. */
  resolveImage?: (url: string) => string | undefined;
  theme?: SpreadsheetTheme;
  locale?: SpreadsheetLocale;
}

/** Related presentation changes offered as one update to a mounted grid. */
export type HostedSpreadsheetUpdate = Partial<Pick<HostedSpreadsheetOptions,
  'snapshot' | 'editable' | 'editOnTap' | 'defaultColumnWidth' | 'theme' | 'locale'>> & {
    presence?: readonly SpreadsheetPresence[];
  };
