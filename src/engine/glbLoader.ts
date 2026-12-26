/**
 * ゼロ依存の glTF 2.0 バイナリ（.glb）パーサーおよびローダー。
 *
 * Google Colab CLI で生成した軽量 3D モデル（public/models/minigun.glb）を
 * 外部 3D ライブラリなしで直接読み込み、ノード単位の三角形配列へ展開する。
 */

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const CHUNK_TYPE_JSON = 0x4e4f534a; // "JSON"
const CHUNK_TYPE_BIN = 0x004e4942; // "BIN\0"
const COMPONENT_TYPE_UNSIGNED_SHORT = 5123;
const COMPONENT_TYPE_UNSIGNED_INT = 5125;
const COMPONENT_TYPE_FLOAT = 5126;

export interface GlbTriangle {
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /** ベースカラー RGB (0..255) */
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** 三角形重心の Y 座標（バレル先端ヒート演出用） */
  readonly centerY: number;
}

export interface GlbNodeMesh {
  readonly name: string;
  readonly triangles: readonly GlbTriangle[];
}

export interface ParsedGlbModel {
  readonly nodes: readonly GlbNodeMesh[];
  readonly totalTriangles: number;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfPrimitive {
  attributes: {
    POSITION?: number;
    NORMAL?: number;
  };
  indices?: number;
  material?: number;
}

interface GltfMesh {
  name?: string;
  primitives: GltfPrimitive[];
}

interface GltfNode {
  name?: string;
  mesh?: number;
}

interface GltfMaterial {
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
  };
}

interface GltfDocument {
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  materials?: GltfMaterial[];
  bufferViews?: GltfBufferView[];
  accessors?: GltfAccessor[];
}

function readFloat32Accessor(
  binView: DataView,
  bufferViews: readonly GltfBufferView[],
  accessor: GltfAccessor,
  components: number,
): Float32Array {
  if (
    accessor.bufferView === undefined ||
    accessor.componentType !== COMPONENT_TYPE_FLOAT
  ) {
    throw new Error('Invalid float32 accessor in GLB');
  }
  const bv = bufferViews[accessor.bufferView];
  if (!bv) {
    throw new Error('Missing bufferView in GLB');
  }
  const start = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const count = accessor.count * components;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = binView.getFloat32(start + i * 4, true);
  }
  return out;
}

function readIndicesAccessor(
  binView: DataView,
  bufferViews: readonly GltfBufferView[],
  accessor: GltfAccessor,
): Uint32Array {
  if (accessor.bufferView === undefined) {
    throw new Error('Missing index bufferView in GLB');
  }
  const bv = bufferViews[accessor.bufferView];
  if (!bv) {
    throw new Error('Invalid index bufferView in GLB');
  }
  const start = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const out = new Uint32Array(accessor.count);
  if (accessor.componentType === COMPONENT_TYPE_UNSIGNED_SHORT) {
    for (let i = 0; i < accessor.count; i += 1) {
      out[i] = binView.getUint16(start + i * 2, true);
    }
    return out;
  }
  if (accessor.componentType === COMPONENT_TYPE_UNSIGNED_INT) {
    for (let i = 0; i < accessor.count; i += 1) {
      out[i] = binView.getUint32(start + i * 4, true);
    }
    return out;
  }
  throw new Error(`Unsupported index componentType: ${accessor.componentType}`);
}

function clampChannel(value: number): number {
  if (!Number.isFinite(value)) {
    return 128;
  }
  return Math.max(0, Math.min(255, Math.round(value * 255)));
}

/**
 * バイナリ .glb（glTF 2.0）をパースしてノード別三角形配列を返す。
 */
export function parseGlb(buffer: ArrayBuffer): ParsedGlbModel {
  if (buffer.byteLength < 20) {
    throw new Error('GLB buffer too small');
  }
  const header = new DataView(buffer);
  const magic = header.getUint32(0, true);
  const version = header.getUint32(4, true);
  const totalLength = header.getUint32(8, true);

  if (magic !== GLB_MAGIC || version !== GLB_VERSION) {
    throw new Error('Invalid GLB header');
  }
  if (totalLength > buffer.byteLength) {
    throw new Error('Truncated GLB buffer');
  }

  let offset = 12;
  let jsonText: string | null = null;
  let binSlice: DataView | null = null;

  while (offset + 8 <= totalLength) {
    const chunkLength = header.getUint32(offset, true);
    const chunkType = header.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLength > totalLength) {
      throw new Error('Truncated GLB chunk');
    }
    if (chunkType === CHUNK_TYPE_JSON) {
      const bytes = new Uint8Array(buffer, offset, chunkLength);
      jsonText = new TextDecoder('utf-8').decode(bytes);
    } else if (chunkType === CHUNK_TYPE_BIN) {
      binSlice = new DataView(buffer, offset, chunkLength);
    }
    offset += chunkLength;
  }

  if (!jsonText || !binSlice) {
    throw new Error('GLB missing JSON or BIN chunk');
  }

  const doc = JSON.parse(jsonText) as GltfDocument;
  const bufferViews = doc.bufferViews ?? [];
  const accessors = doc.accessors ?? [];
  const meshes = doc.meshes ?? [];
  const materials = doc.materials ?? [];
  const nodes = doc.nodes ?? [];

  const parsedNodes: GlbNodeMesh[] = [];
  let totalTriangles = 0;

  for (const node of nodes) {
    if (node.mesh === undefined) {
      continue;
    }
    const mesh = meshes[node.mesh];
    if (!mesh) {
      continue;
    }

    const triangles: GlbTriangle[] = [];
    for (const primitive of mesh.primitives) {
      const posIdx = primitive.attributes.POSITION;
      if (posIdx === undefined || primitive.indices === undefined) {
        continue;
      }
      const posAccessor = accessors[posIdx];
      const idxAccessor = accessors[primitive.indices];
      if (!posAccessor || !idxAccessor) {
        continue;
      }
      const positions = readFloat32Accessor(binSlice, bufferViews, posAccessor, 3);
      const indices = readIndicesAccessor(binSlice, bufferViews, idxAccessor);

      const normIdx = primitive.attributes.NORMAL;
      const normals =
        normIdx !== undefined && accessors[normIdx]
          ? readFloat32Accessor(binSlice, bufferViews, accessors[normIdx], 3)
          : null;

      const factor =
        primitive.material !== undefined
          ? materials[primitive.material]?.pbrMetallicRoughness?.baseColorFactor
          : undefined;
      const r = clampChannel(factor?.[0] ?? 0.45);
      const g = clampChannel(factor?.[1] ?? 0.5);
      const b = clampChannel(factor?.[2] ?? 0.58);

      for (let i = 0; i + 2 < indices.length; i += 3) {
        const ia = indices[i] * 3;
        const ib = indices[i + 1] * 3;
        const ic = indices[i + 2] * 3;

        const ax = positions[ia];
        const ay = positions[ia + 1];
        const az = positions[ia + 2];
        const bx = positions[ib];
        const by = positions[ib + 1];
        const bz = positions[ib + 2];
        const cx = positions[ic];
        const cy = positions[ic + 1];
        const cz = positions[ic + 2];

        let nx = 0;
        let ny = 0;
        let nz = 1;
        if (normals) {
          nx = (normals[ia] + normals[ib] + normals[ic]) / 3;
          ny = (normals[ia + 1] + normals[ib + 1] + normals[ic + 1]) / 3;
          nz = (normals[ia + 2] + normals[ib + 2] + normals[ic + 2]) / 3;
        } else {
          const ux = bx - ax;
          const uy = by - ay;
          const uz = bz - az;
          const vx = cx - ax;
          const vy = cy - ay;
          const vz = cz - az;
          nx = uy * vz - uz * vy;
          ny = uz * vx - ux * vz;
          nz = ux * vy - uy * vx;
        }
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;

        triangles.push({
          ax,
          ay,
          az,
          bx,
          by,
          bz,
          cx,
          cy,
          cz,
          nx,
          ny,
          nz,
          r,
          g,
          b,
          centerY: (ay + by + cy) / 3,
        });
      }
    }

    totalTriangles += triangles.length;
    parsedNodes.push({
      name: node.name ?? mesh.name ?? `node-${parsedNodes.length}`,
      triangles,
    });
  }

  return {
    nodes: parsedNodes,
    totalTriangles,
  };
}

/**
 * URL から .glb ファイルを取得してパースする。
 */
export async function loadGlbModel(url: string): Promise<ParsedGlbModel> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch GLB model (${response.status}): ${url}`);
  }
  const buffer = await response.arrayBuffer();
  return parseGlb(buffer);
}
