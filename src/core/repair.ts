export { analyzeMesh, MESH_REPAIR_HINT, meshIssueText, meshIssues, meshProblemParts } from './repair-analysis';
export {
  closeForSlice,
  repairTriangleSoup,
  repairTriangles,
  reverseTriangleSoup,
  solidFromTriangles,
  weldSoup,
} from './repair-ops';
export type { MeshReport, RepairInfo, RepairOptions, RepairResult } from './repair-types';
