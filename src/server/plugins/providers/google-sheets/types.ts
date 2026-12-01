/**
 * Type definitions for the Google Sheets plugin provider.
 * Shared plugin contracts remain in @/server/plugins/types.
 */

export type SheetsMajorDimension = "ROWS" | "COLUMNS";

export type SheetsValueRenderOption = "FORMATTED_VALUE" | "UNFORMATTED_VALUE" | "FORMULA";

export type SheetCellValue = string | number | boolean | null;

export interface GoogleSheetGridSummary {
  sheetId: number | null;
  title: string;
  rowCount: number | null;
  columnCount: number | null;
}

export interface GoogleSpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  locale: string | null;
  timeZone: string | null;
  sheets: GoogleSheetGridSummary[];
}

export interface GetSpreadsheetMetadataInput {
  spreadsheetId: string;
}

export interface ReadSpreadsheetRangeInput {
  spreadsheetId: string;
  range: string;
  majorDimension?: SheetsMajorDimension;
  valueRenderOption?: SheetsValueRenderOption;
}

export interface ReadSpreadsheetRangeResult {
  spreadsheetId: string;
  range: string;
  majorDimension: SheetsMajorDimension;
  values: SheetCellValue[][];
  rowCount: number;
  cellCount: number;
}
