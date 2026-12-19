import { emptyMapping, type Slot } from "./column-map";
import { MAX_LEN } from "@/lib/words/anki";

export type FixedMode = "bilingual" | "word-only";
export const FIXED_SLOTS: Record<FixedMode, readonly Slot[]> = {
  bilingual: ["term", "back", "ex", "exTr"],
  "word-only": ["term", "back"],
};
const fields = {
  term: "英文词条",
  back: "中文词义",
  ex: "英文例句",
  exTr: "中文句译",
} as const;

export class FixedCsvError extends Error {
  constructor(
    readonly field: string,
    readonly line: number,
    readonly reason: "header" | "empty" | "length",
  ) {
    super(reason);
  }
}

export function fixedColumns(header: string[], mode: FixedMode) {
  const mapping = emptyMapping();
  for (const slot of FIXED_SLOTS[mode]) {
    const name = fields[slot as keyof typeof fields];
    const cols = header.map((v, n) => (v.trim() === name ? n : -1)).filter((n) => n >= 0);
    if (cols.length !== 1) throw new FixedCsvError(name, 1, "header");
    mapping[slot] = cols;
  }
  return mapping;
}

export function fixedCell(cells: string[], slot: Slot, indices: number[], line: number) {
  if (!indices.length) return "";
  const value = cells[indices[0]] ?? "";
  const field = fields[slot as keyof typeof fields];
  if (!value.trim()) throw new FixedCsvError(field, line, "empty");
  if (value.length > MAX_LEN[slot]) throw new FixedCsvError(field, line, "length");
  return value;
}
