export type FeedMode = 'pitch' | 'per_rev' | 'per_tooth';
export type MaterialKind = 'work' | 'cutter';
export type NumericField =
    | 'vc'
    | 'feed'
    | 'plungePerRev'
    | 'maxStepdown'
    | 'maxStepover'
    | 'maxHelixStep'
    | 'maxRadialStep'
    | 'maxDrillDepthMm'
    | 'minHelixRadiusMm'
    | 'minAdaptiveDiameterMm';
export interface Material {
    id: number;
    name: string;
    kind: MaterialKind;
}
export interface Rate extends Record<NumericField, number | null> {
    id: number;
    work: number;
    cutter: number;
    material: string;
    toolMaterial: string;
    strategy: string;
    source: string;
    approved: number;
    vc: number;
    feed: number;
}
export interface Feature {
    machine: string;
    id: string;
    label: string;
    preferred: string[];
    alternatives: string[];
    notes: string[];
}
export interface CuttingState {
    file: string;
    revision: number;
    fields: readonly NumericField[];
    materials: Material[];
    rates: Rate[];
    features: Feature[];
    strategies: { id: string; mode: FeedMode; machine: string }[];
}
export type Change = { id: number } & (
    | { action: 'material'; kind: MaterialKind; name: string }
    | { action: 'removeRate' | 'removeMaterial' | 'removeFeature'; machine?: string; feature?: string }
    | { action: 'route'; feature: string; machine: string; order: string[]; preferredCount: number }
    | {
          action: 'rule';
          original?: { machine: string; feature: string };
          machine: string;
          feature: string;
          label: string;
          order: string[];
          preferredCount: number;
          notes?: string[];
      }
    | ({ action: 'rate'; work: number; cutter: number; strategy: string; source: string; approved: boolean } & Record<
          NumericField,
          number | null
      >)
);
export type Request = 'load' | (Change & { revision: number });
export type Response = CuttingState | { error: string };
