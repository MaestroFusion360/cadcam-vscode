export type FieldKind =
    | 'number'
    | 'integer'
    | 'text'
    | 'multiline'
    | 'boolean'
    | 'choice'
    | 'point'
    | 'vector'
    | 'axis'
    | 'vertices'
    | 'picks'
    | 'selection'
    | 'items'
    | 'cells'
    | 'array'
    | 'group'
    | 'tuple'
    | 'corners'
    | 'selector'
    | 'reference'
    | 'parameterMap'
    | 'primitiveParameters'
    | 'layer';

export interface FieldChoice {
    value: string;
    label: string;
}

export interface FieldDef {
    key: string;
    label: string;
    kind: FieldKind;
    required?: boolean;
    nullable?: boolean;
    default?: unknown;
    min?: number;
    exclusiveMin?: number;
    max?: number;
    step?: number;
    choices?: readonly FieldChoice[];
    count?: number;
    help?: string;
    values?: readonly number[];
    fields?: readonly FieldDef[];
    item?: FieldDef;
    empty?: boolean;
    numericText?: boolean;
}

export interface OperationDef {
    op: string;
    label: string;
    description: string;
    mode: 'create' | 'edit' | 'both';
    fields: readonly FieldDef[];
}

export type ScenePrimitiveId = 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'prism' | 'pyramid';

export interface ScenePrimitiveDef {
    id: ScenePrimitiveId;
    label: string;
    fields: readonly FieldDef[];
}
