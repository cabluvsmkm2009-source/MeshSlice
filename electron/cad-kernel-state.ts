// Holds the active OpenCascade instance for the CAD kernel modules.
import type { Oc } from './cad-kernel-types';

let oc: Oc;

export function setOc(instance: Oc): void {
  oc = instance;
}

export function getOc(): Oc {
  return oc;
}
