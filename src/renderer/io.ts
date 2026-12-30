import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { isBinaryStl, stlToPositions } from '../core/stl';

function collectTriangles(root: THREE.Object3D): Float32Array {
  root.updateMatrixWorld(true);
  const parts: {
    pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    index: THREE.BufferAttribute | null;
    matrix: THREE.Matrix4;
  }[] = [];
  let corners = 0;
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position');
    if (!pos) return;
    const index = mesh.geometry.getIndex();
    corners += index ? index.count : pos.count;
    parts.push({ pos, index, matrix: mesh.matrixWorld });
  });
  const out = new Float32Array(corners * 3);
  const v = new THREE.Vector3();
  let o = 0;
  for (const { pos, index, matrix } of parts) {
    const count = index ? index.count : pos.count;
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(matrix);
      out[o++] = v.x;
      out[o++] = v.y;
      out[o++] = v.z;
    }
  }
  return out;
}

/** Read STL, OBJ or 3MF bytes into triangle soup positions (3 floats per vertex). */
export function parseModelFile(file: { name: string; ext: string; data: Uint8Array }): Float32Array {
  const ext = file.ext.toLowerCase();
  if (ext === 'stl' && isBinaryStl(file.data)) {
    const positions = stlToPositions(file.data);
    if (positions.length < 9) throw new Error('The file contains no triangles.');
    return positions;
  }
  const ab = file.data.buffer.slice(file.data.byteOffset, file.data.byteOffset + file.data.byteLength) as ArrayBuffer;
  let root: THREE.Object3D;
  if (ext === 'stl') {
    const geo = new STLLoader().parse(ab);
    root = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
  } else if (ext === 'obj') {
    const text = new TextDecoder().decode(file.data);
    root = new OBJLoader().parse(text);
  } else if (ext === '3mf') {
    root = new ThreeMFLoader().parse(ab);
  } else {
    throw new Error(`Unsupported file type ".${ext}". Use STL, OBJ or 3MF.`);
  }
  const positions = collectTriangles(root);
  if (positions.length < 9) throw new Error('The file contains no triangles.');
  return positions;
}
