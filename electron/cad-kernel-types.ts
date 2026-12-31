// Shared types for the exact CAD engine.
import type * as rc from 'replicad';
import type { SolidMode } from '../src/core/cadPart';

export type Oc = ReturnType<typeof rc.getOC>;
export type Topo = rc.AnyShape['wrapped'];

/** What a step took away or added, so a pattern can do it again. */
export interface Tool {
  mode: SolidMode;
  named: Named;
}

/** A shape and the names of its faces, in face order. A merged face has several names. */
export interface Named {
  shape: rc.AnyShape;
  names: string[][];
}

/** A feature that could not be built. The history list marks it. */
export class FeatureError extends Error {
  constructor(
    message: string,
    public featureId: string,
  ) {
    super(message);
  }
}
