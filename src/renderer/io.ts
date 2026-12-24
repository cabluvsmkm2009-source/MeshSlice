import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';

function collectTriangles(root: THREE.Object3D): Float32Array {
  root.updateMatrixWorld(true);
  const chunks: number[] = [];
  const v = new THREE.Vector3();
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position');
    if (!pos) return;
    const index = mesh.geometry.getIndex();
    const m = mesh.matrixWorld;
    const push = (i: number) => {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      chunks.push(v.x, v.y, v.z);
    };
    if (index) {
      for (let i = 0; i < index.count; i++) push(index.getX(i));
    } else {
      for (let i = 0; i < pos.count; i++) push(i);
    }
  });
  return new Float32Array(chunks);
}

/** Read STL, OBJ or 3MF bytes into triangle soup positions (3 floats per vertex). */
export function parseModelFile(file: { name: string; ext: string; data: Uint8Array }): Float32Array {
  const ext = file.ext.toLowerCase();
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
