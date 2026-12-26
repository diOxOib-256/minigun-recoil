"""Generate a lightweight, multi-part glTF 2.0 (.glb) 3D Minigun model on Google Colab.

Usage on Colab CLI:
  colab new -s minigun-model
  colab exec -s minigun-model -f scripts/build_minigun_glb.py
  colab download -s minigun-model /content/minigun.glb public/models/minigun.glb
  colab stop -s minigun-model

Coordinate system:
  +Y : forward toward muzzle (rear = -0.94, muzzle = +1.98)
  +X : right
  +Z : up (top carry handle)

Nodes:
  - "body"    : static receiver, motor housing, rear mount, carry handle, ammo box, shroud
  - "barrels" : 6 rotary barrels, 3 stabilizer clamp rings, central drive shaft (rotates around Y axis)
"""

import json
import math
import os
import struct
import numpy as np


def make_cylinder(radius, y0, y1, segments, cx=0.0, cz=0.0, cap_start=True, cap_end=True):
    """Cylinder aligned along Y axis from y0 to y1."""
    verts = []
    norms = []
    indices = []

    for i in range(segments):
        a0 = (2.0 * math.pi * i) / segments
        a1 = (2.0 * math.pi * ((i + 1) % segments)) / segments
        am = 0.5 * (a0 + a1)
        nx, nz = math.cos(am), math.sin(am)
        x0, z0 = cx + radius * math.cos(a0), cz + radius * math.sin(a0)
        x1, z1 = cx + radius * math.cos(a1), cz + radius * math.sin(a1)

        base = len(verts)
        verts.extend([
            (x0, y0, z0),
            (x1, y0, z1),
            (x1, y1, z1),
            (x0, y1, z0),
        ])
        norms.extend([(nx, 0.0, nz)] * 4)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])

    if cap_start:
        c_idx = len(verts)
        verts.append((cx, y0, cz))
        norms.append((0.0, -1.0, 0.0))
        ring_start = len(verts)
        for i in range(segments):
            a = (2.0 * math.pi * i) / segments
            verts.append((cx + radius * math.cos(a), y0, cz + radius * math.sin(a)))
            norms.append((0.0, -1.0, 0.0))
        for i in range(segments):
            nxt = (i + 1) % segments
            indices.extend([c_idx, ring_start + nxt, ring_start + i])

    if cap_end:
        c_idx = len(verts)
        verts.append((cx, y1, cz))
        norms.append((0.0, 1.0, 0.0))
        ring_start = len(verts)
        for i in range(segments):
            a = (2.0 * math.pi * i) / segments
            verts.append((cx + radius * math.cos(a), y1, cz + radius * math.sin(a)))
            norms.append((0.0, 1.0, 0.0))
        for i in range(segments):
            nxt = (i + 1) % segments
            indices.extend([c_idx, ring_start + i, ring_start + nxt])

    return verts, norms, indices


def make_box(x0, x1, y0, y1, z0, z1):
    """Axis-aligned box with flat outward normals."""
    faces = [
        ((0, 0, 1), [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]),
        ((0, 0, -1), [(x0, y1, z0), (x1, y1, z0), (x1, y0, z0), (x0, y0, z0)]),
        ((0, 1, 0), [(x0, y1, z0), (x0, y1, z1), (x1, y1, z1), (x1, y1, z0)]),
        ((0, -1, 0), [(x1, y0, z0), (x1, y0, z1), (x0, y0, z1), (x0, y0, z0)]),
        ((1, 0, 0), [(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)]),
        ((-1, 0, 0), [(x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1)]),
    ]
    verts, norms, indices = [], [], []
    for n, pts in faces:
        base = len(verts)
        verts.extend(pts)
        norms.extend([n] * 4)
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return verts, norms, indices


class MeshBuilder:
    def __init__(self):
        self.primitives = []

    def add(self, material_idx, verts, norms, indices):
        self.primitives.append((material_idx, verts, norms, indices))

    def merge_by_material(self):
        grouped = {}
        for mat_idx, v, n, idx in self.primitives:
            if mat_idx not in grouped:
                grouped[mat_idx] = ([], [], [])
            gv, gn, gi = grouped[mat_idx]
            offset = len(gv)
            gv.extend(v)
            gn.extend(n)
            gi.extend([i + offset for i in idx])
        return grouped


def build_minigun():
    materials = [
        {"name": "gunmetal_dark", "pbrMetallicRoughness": {"baseColorFactor": [0.16, 0.19, 0.24, 1.0], "metallicFactor": 0.85, "roughnessFactor": 0.35}},
        {"name": "steel_barrel", "pbrMetallicRoughness": {"baseColorFactor": [0.38, 0.43, 0.50, 1.0], "metallicFactor": 0.92, "roughnessFactor": 0.25}},
        {"name": "steel_clamp", "pbrMetallicRoughness": {"baseColorFactor": [0.24, 0.28, 0.35, 1.0], "metallicFactor": 0.88, "roughnessFactor": 0.30}},
        {"name": "tactical_amber", "pbrMetallicRoughness": {"baseColorFactor": [0.85, 0.58, 0.12, 1.0], "metallicFactor": 0.60, "roughnessFactor": 0.40}},
        {"name": "chassis_armor", "pbrMetallicRoughness": {"baseColorFactor": [0.11, 0.14, 0.18, 1.0], "metallicFactor": 0.70, "roughnessFactor": 0.45}},
        {"name": "muzzle_ring", "pbrMetallicRoughness": {"baseColorFactor": [0.55, 0.60, 0.68, 1.0], "metallicFactor": 0.95, "roughnessFactor": 0.20}},
    ]

    body = MeshBuilder()
    barrels = MeshBuilder()

    body.add(0, *make_cylinder(0.38, -0.78, 0.12, 14))
    body.add(4, *make_cylinder(0.32, -0.94, -0.78, 12))
    body.add(2, *make_cylinder(0.41, 0.06, 0.24, 14))
    body.add(4, *make_cylinder(0.16, -0.68, 0.05, 10, cx=0.0, cz=0.38))
    body.add(0, *make_box(-0.06, 0.06, -0.60, -0.48, 0.36, 0.62))
    body.add(0, *make_box(-0.06, 0.06, -0.04, 0.08, 0.36, 0.62))
    body.add(2, *make_box(-0.07, 0.07, -0.62, 0.10, 0.56, 0.66))
    body.add(4, *make_box(-0.44, -0.34, -0.66, 0.06, -0.18, 0.18))
    body.add(4, *make_box(0.34, 0.44, -0.66, 0.06, -0.18, 0.18))
    body.add(0, *make_box(0.36, 0.58, -0.52, -0.10, -0.26, 0.06))
    body.add(3, *make_box(0.40, 0.56, -0.46, -0.16, 0.06, 0.13))
    body.add(3, *make_box(-0.45, -0.42, -0.42, -0.18, -0.05, 0.05))
    body.add(3, *make_box(0.42, 0.45, -0.42, -0.18, -0.05, 0.05))

    barrels.add(2, *make_cylinder(0.08, 0.12, 1.88, 8))
    cluster_radius = 0.235
    barrel_radius = 0.058
    for i in range(6):
        ang = (2.0 * math.pi * i) / 6.0
        bx = cluster_radius * math.cos(ang)
        bz = cluster_radius * math.sin(ang)
        barrels.add(1, *make_cylinder(barrel_radius, 0.16, 1.86, 8, cx=bx, cz=bz))
        barrels.add(5, *make_cylinder(barrel_radius * 1.18, 1.86, 1.98, 8, cx=bx, cz=bz))

    for y_clamp in (0.62, 1.18, 1.72):
        barrels.add(2, *make_cylinder(0.315, y_clamp, y_clamp + 0.075, 14))

    return materials, [("body", body.merge_by_material()), ("barrels", barrels.merge_by_material())]


def export_glb(output_path):
    materials, node_meshes = build_minigun()
    bin_chunks = bytearray()
    buffer_views = []
    accessors = []
    meshes_json = []
    nodes_json = []

    total_verts = 0
    total_tris = 0

    def append_buffer(data_bytes, target):
        pad = (4 - (len(bin_chunks) % 4)) % 4
        if pad:
            bin_chunks.extend(b"\x00" * pad)
        byte_offset = len(bin_chunks)
        bin_chunks.extend(data_bytes)
        bv_idx = len(buffer_views)
        buffer_views.append({
            "buffer": 0,
            "byteOffset": byte_offset,
            "byteLength": len(data_bytes),
            "target": target,
        })
        return bv_idx

    for node_name, grouped in node_meshes:
        primitives_json = []
        for mat_idx, (verts, norms, indices) in sorted(grouped.items()):
            v_arr = np.asarray(verts, dtype=np.float32)
            n_arr = np.asarray(norms, dtype=np.float32)
            i_arr = np.asarray(indices, dtype=np.uint16)

            total_verts += len(v_arr)
            total_tris += len(i_arr) // 3

            v_bv = append_buffer(v_arr.tobytes(), 34962)
            n_bv = append_buffer(n_arr.tobytes(), 34962)
            i_bv = append_buffer(i_arr.tobytes(), 34963)

            v_acc = len(accessors)
            accessors.append({
                "bufferView": v_bv,
                "componentType": 5126,
                "count": len(v_arr),
                "type": "VEC3",
                "min": v_arr.min(axis=0).tolist(),
                "max": v_arr.max(axis=0).tolist(),
            })
            n_acc = len(accessors)
            accessors.append({
                "bufferView": n_bv,
                "componentType": 5126,
                "count": len(n_arr),
                "type": "VEC3",
            })
            i_acc = len(accessors)
            accessors.append({
                "bufferView": i_bv,
                "componentType": 5123,
                "count": len(i_arr),
                "type": "SCALAR",
            })

            primitives_json.append({
                "attributes": {"POSITION": v_acc, "NORMAL": n_acc},
                "indices": i_acc,
                "material": mat_idx,
            })

        mesh_idx = len(meshes_json)
        meshes_json.append({"name": node_name, "primitives": primitives_json})
        nodes_json.append({"name": node_name, "mesh": mesh_idx})

    bin_pad = (4 - (len(bin_chunks) % 4)) % 4
    if bin_pad:
        bin_chunks.extend(b"\x00" * bin_pad)

    gltf = {
        "asset": {"version": "2.0", "generator": "minigun-recoil colab-cli builder"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes_json)))}],
        "nodes": nodes_json,
        "meshes": meshes_json,
        "materials": materials,
        "buffers": [{"byteLength": len(bin_chunks)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    if json_pad:
        json_bytes += b" " * json_pad

    total_length = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
    with open(output_path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_length))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_chunks), 0x004E4942))
        f.write(bin_chunks)

    return {
        "ok": True,
        "output": output_path,
        "sizeBytes": os.path.getsize(output_path),
        "vertices": total_verts,
        "triangles": total_tris,
        "nodes": [n["name"] for n in nodes_json],
        "materials": len(materials),
    }


if __name__ == "__main__":
    stats = export_glb("/content/minigun.glb")
    with open("/content/status.json", "w", encoding="utf-8") as f:
        json.dump(stats, f, indent=2)
    print(json.dumps(stats, indent=2))
