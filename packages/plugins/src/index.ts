// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

// @witqq/spreadsheet-plugins — barrel export
// Plugins are loaded lazily; import from subdirectories directly.
export {
  createContextMenuPlugin,
  registerMenuItem,
  unregisterMenuItem,
  CONTEXT_MENU_PLUGIN_NAME,
} from '../context-menu/src/index';
export type { ContextMenuPluginState } from '../context-menu/src/index';
export { FormulaPlugin, FORMULA_PLUGIN_NAME } from '../formula/src/index';
export { evaluateFormula, FormulaError, FormulaErrorType, FormulaBudget } from '../formula/src/index';
export type { FormulaEvaluationOptions, FormulaLimits, FormulaResult, CellValueResolver } from '../formula/src/index';
export { formulaReferences } from '../formula/src/references';
export { parseFormulaNumber, escapeCellText, literalCellText } from '../formula/src/tokenizer';
export type { FormulaReference } from '../formula/src/references';
export { FormulaComputeEngine } from '../formula/src/formula-compute-engine';
export type { FormulaCalculationSettings, ComputeResult } from '../formula/src/formula-compute-engine';
export {
  ConditionalFormattingPlugin,
  ConditionalFormatLayer,
  CONDITIONAL_FORMAT_PLUGIN_NAME,
  ICON_SETS,
  toNumber,
  evaluateComparison,
  interpolateColor,
} from '../conditional-format/src/index';
export { ExcelPlugin, EXCEL_PLUGIN_NAME, readExcelSheet } from '../excel/src/index';
export type { ExcelImportResult, ExcelExportOptions, ExcelSheet } from '../excel/src/index';
export {
  CollaborationPlugin,
  transform as otTransform,
  transformAgainstAll,
  MockTransport,
  WebSocketTransport,
  RemoteCursorLayer,
} from './collaboration/index';
export type {
  CollaborationPluginConfig,
  TransformResult,
  OTOperation,
  SetCellValueOp,
  InsertRowOp,
  DeleteRowOp,
  VersionedOperation,
  OTTransport,
  WebSocketTransportConfig,
  CursorInfo,
  RemoteCursor,
} from './collaboration/index';
export {
  ProgressiveLoaderPlugin,
  ProgressOverlay,
  PROGRESSIVE_LOADER_PLUGIN_NAME,
} from '../progressive-loader/src/index';
export type { ProgressiveLoaderConfig } from '../progressive-loader/src/index';
export { HostedSpreadsheet } from './hosted/hosted-spreadsheet';
export { rebaseFormulaReferences } from './hosted/formula-rebase';
export type { FormulaRebaseEdit } from './hosted/formula-rebase';
export type {
  HostedSpreadsheetOptions, HostedSpreadsheetUpdate, SpreadsheetAddress, SpreadsheetColumn, SpreadsheetCommand, SpreadsheetDraft,
  SpreadsheetPresence, SpreadsheetRange, SpreadsheetRow, SpreadsheetSelection, SpreadsheetSnapshot, SpreadsheetViewSettings,
} from './hosted/types';
export {
  DecoratorsPlugin,
  DECORATORS_PLUGIN_NAME,
  TreeExpanderDecorator,
  TREE_TOGGLE_HIT_ZONE,
  SortIconDecorator,
  SORT_HIT_ZONE,
  ProgressBarDecorator,
  LinkDecorator,
  LINK_HIT_ZONE,
  ImageDecorator,
  SpinnerDecorator,
} from '../decorators/src/index';
export type {
  DecoratorsPluginConfig,
  SortDirection,
  ProgressBarOptions,
  ImageDecoratorOptions,
} from '../decorators/src/index';
