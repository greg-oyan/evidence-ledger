export const MAX_MODEL_BYTES = 5 * 1024 * 1024;

export type ModelCell = {
  sheet: string;
  address: string;
  value?: number;
  formula?: string;
  unsupported?: boolean;
  error?: boolean;
};

export type WorkbookModel = { sheets: string[]; cells: ModelCell[] };
export const cellKey = (sheet: string, address: string) => sheet.toUpperCase() + "!" + address.toUpperCase();
export const modelCellKey = ({ sheet, address }: ModelCell) => cellKey(sheet, address);
