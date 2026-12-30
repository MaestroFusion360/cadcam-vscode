/** Planar drawing coordinates in model units. */
export type Point2 = [x: number, y: number];
export type Point3 = [x: number, y: number, z: number];
export type Vertex = [x: number, y: number, bulge: number];
export type Bounds2 = [minX: number, minY: number, maxX: number, maxY: number];
export type PointMap = (point: readonly number[]) => Point2;
export type Label = (key: string, fallback?: string) => string;
export type Template = (key: string, ...values: unknown[]) => string;
export type Status = (text: string, kind?: string) => void;
