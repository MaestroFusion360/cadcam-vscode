export type PageFormat = 'a4-vertical' | 'a3-horizontal' | 'a3-vertical' | 'a2-horizontal' | 'a1-horizontal';
export type SheetForm = 'first' | 'next';
export type Role = 'DEVELOPED' | 'CHECKED' | 'APPROVED' | 'NORM_CONTROL' | 'TECH_CONTROL';
export type TitleTag =
    'DRAWING_NAME' | 'DRAWING_NUMBER' | 'MATERIAL' | 'SCALE' | 'MASS' | 'ORGANIZATION' | `${Role}_BY` | `${Role}_DATE`;
export type TitleValues = Partial<Record<TitleTag, string>>;
export interface SheetEntry {
    id: string;
    format: PageFormat;
    form: SheetForm;
    block: string;
}
export interface Sheets {
    version: 1;
    active: string;
    sheets: SheetEntry[];
}
export type SheetAction =
    | { type: 'add'; format?: PageFormat }
    | { type: 'remove' | 'activate'; id: string }
    | { type: 'change'; id: string; format: PageFormat; form: SheetForm; enabled: boolean }
    | { type: 'title'; values: TitleValues };
