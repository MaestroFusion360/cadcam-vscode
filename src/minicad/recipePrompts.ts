import { t } from '../localization';
import { PathField, record } from '../model';

export interface Choice<T extends string = string> {
    value: T;
    label: string;
    description?: string;
}

export interface PointPick {
    x: number;
    y: number;
}

export interface EntityPick extends PointPick {
    handle: string;
    segment?: number;
}

export interface EntitySelectionOptions {
    count?: number;
    min?: number;
    groups?: string[][];
    edges?: boolean;
    editable?: boolean;
    types?: readonly string[];
}

export interface RecipePrompts {
    activeFile?: string;
    pick<T extends string>(title: string, choices: readonly Choice<T>[]): Promise<T | undefined>;
    select<T extends string>(title: string, choices: readonly Choice<T>[]): Promise<T[] | undefined>;
    text(title: string, validate: (value: string) => string | undefined, help?: string): Promise<string | undefined>;
    file(field: PathField): Promise<string | undefined>;
    inspect(args: string[]): Promise<unknown>;
    inspectPanel?(source: string, report: unknown): Promise<void>;
    scenePanel?(source: string, report: unknown): Promise<void>;
    drawingEditor?(): Promise<unknown>;
    editEditor?(source: string): Promise<unknown>;
    sceneEditor?(): Promise<unknown>;
    profileEditor?(
        operation: 'extrude' | 'revolve',
        source: string,
        parameters: Record<string, string>,
    ): Promise<Record<string, string> | undefined>;
    /** Returns `null` when the user cancels, `undefined` when the preview cannot pick. */
    selectPoints?(title: string, count: number, file?: string): Promise<PointPick[] | null | undefined>;
    selectEdges?(title: string, count: number, file?: string): Promise<EntityPick[] | null | undefined>;
    /** Returns `null` when the user cancels, `undefined` when the preview cannot pick. */
    selectEntities?(
        title: string,
        file: string | undefined,
        options: EntitySelectionOptions,
    ): Promise<EntityPick[] | null | undefined>;
}

export class RecipeCancelled extends Error {}

export function required<T>(value: T | undefined): T {
    if (value === undefined) throw new RecipeCancelled();
    return value;
}

export function choices<T extends string>(values: Readonly<Partial<Record<T, string>>>): Choice<T>[] {
    return (Object.entries(values) as [T, string][]).map(([value, label]) => ({ value, label: t(label) }));
}

export async function pick<T extends string>(ui: RecipePrompts, title: string, items: readonly Choice<T>[]) {
    if (!items.length) throw new Error(t('No options are available for this step.'));
    return required(await ui.pick(t(title), items));
}

export async function select<T extends string>(ui: RecipePrompts, title: string, items: readonly Choice<T>[]) {
    if (!items.length) throw new Error(t('MiniCAD found no matching geometry.'));
    while (true) {
        const picked = required(await ui.select(t(title), items));
        if (picked.length) return [...new Set(picked)];
    }
}

export function enter(
    ui: RecipePrompts,
    title: string,
    validate = (value: string) => (value.trim() ? undefined : t('Enter a value.')),
    help?: string,
) {
    return ui.text(t(title), validate, help && t(help)).then((value) => required(value).trim());
}

export function parseNumbers(input: string, count: number) {
    const words = input.trim().split(/\s+/);
    if (words.length !== count) return;
    const values = words.map((word) =>
        /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(word) ? Number(word) : NaN,
    );
    return values.every(Number.isFinite) ? values : undefined;
}

export async function numbers(
    ui: RecipePrompts,
    title: string,
    count: number,
    rule?: (values: number[]) => boolean,
    invalid = 'Enter values in the indicated range.',
) {
    const validate = (value: string) => {
        const parsed = parseNumbers(value, count);
        if (!parsed) return t('Enter {0} finite numbers using a decimal point, separated by spaces.', String(count));
        return rule && !rule(parsed) ? t(invalid) : undefined;
    };
    const value = await enter(
        ui,
        title,
        validate,
        'Use a decimal point, without thousands separators. Separate coordinates with spaces.',
    );
    const error = validate(value);
    if (error) throw new Error(error);
    return parseNumbers(value, count)!;
}

export async function number(ui: RecipePrompts, title: string, rule?: (value: number) => boolean, invalid?: string) {
    return (await numbers(ui, title, 1, rule && (([value]) => rule(value)), invalid))[0];
}

export const positive = (value: number) => value > 0;
export const nonnegative = (value: number) => value >= 0;
export const integer = (min: number, max: number) => (value: number) =>
    Number.isInteger(value) && value >= min && value <= max;

export async function yesNo(ui: RecipePrompts, title: string) {
    return (await pick(ui, title, choices({ yes: 'Yes', no: 'No' }))) === 'yes';
}

export function rows(value: unknown) {
    return Array.isArray(value) ? value.filter(record) : [];
}

export function textValue(value: unknown): string {
    return typeof value === 'string' ? value : '';
}
