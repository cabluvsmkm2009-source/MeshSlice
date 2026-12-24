// Minimal types for occt-import-js. The package ships no type files.
declare module 'occt-import-js' {
  import type { StepKernel } from '../core/step';
  export default function occtimport(options?: {
    locateFile?: (path: string, prefix?: string) => string;
    wasmBinary?: Uint8Array;
  }): Promise<StepKernel>;
}
