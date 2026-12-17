// Shared data model for the generator. Pure data: no three.js types, so it runs in workers and in Node.

export const FLOOR_H = 3; // m
export const BAY = 1.2; // m, facade bay grid
export const HALF = 24; // footprint half size (48 m x 48 m)
// Spatial chunks: 12 m in plan, 24 m tall (PLAN says ~8 m cubes; coarser cells keep draw calls ~60-100 instead of
// ~400 on tile GPUs. Phase 8 culling can split further or move to BatchedMesh).
export const CHUNK = 12;
export const CHUNK_Y = 24;
export const EYE = 1.65;

/** Material IDs. Phase 1 maps these to flat greys; Phase 2 indexes baked texture arrays with them. */
export const MAT = {
  CONCRETE: 0,
  CONCRETE_DARK: 1,
  SLAB: 2,
  ASPHALT: 3,
  PAVING: 4,
  TILE: 5,
  METAL: 6,
  RUST: 7,
  CORRUGATED: 8,
  GLASS: 9,
  PLASTER: 10,
  RUBBLE: 11,
  TARP: 12,
  WATER_BED: 13,
  EMISSIVE_GREEN: 14,
  EMISSIVE_WARM: 15,
  EMISSIVE_CYAN: 16,
  EMISSIVE_MAGENTA: 17,
  EMISSIVE_AMBER: 18,
  /** Tower walls with procedural windows + interior mapping (Phase 2; Phase 3 adds real facade geometry). */
  FACADE_CONCRETE: 19,
  FACADE_PLASTER: 20,
  FACADE_TILE: 21,
  /** Institutional two-tone paint (stair core walls): darker dado band on each floor. */
  PAINTED_WALL: 22,
  /** Flat roofs and terraces: bitumen membrane with lapped seams (Phase 2 audit: roofs read as facade plaster). */
  ROOF: 23,
  /** Black rubber cable sheath (Phase 3 cables). */
  CABLE: 24,
  /** Moulded plastic (crates, bins, buckets, chairs): one saturated colour per object (stamp tint). */
  PLASTIC: 25,
  /**
   * Printed paper (posters, flyers, stickers, cardboard): background colour and print layout from the stamp tint/code
   * (win.w: tint = bits 0-2, layout seed = bits 3-8), poster-local uv (0-1) in fac.xy (fac.z = 0: not a facade).
   */
  PAPER: 26,
} as const;
export type MatId = (typeof MAT)[keyof typeof MAT];
export const MAT_COUNT = 27;

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** N = -z, S = +z, E = +x, W = -x */
export type Dir = 'N' | 'S' | 'E' | 'W';

export type TowerRole = 'stair' | 'collapse' | 'rooftop' | 'tall' | 'filler' | 'annex';

export interface Tier {
  rect: Rect;
  y0: number;
  y1: number;
}

export interface CollapseInfo {
  /** Face that was sheared off. */
  face: Dir;
  /** Per floor: how deep (m, from the original face) the slab was lost. Infinity = slab gone. */
  loss: number[];
  /** Floors above this index are completely gone (only stumps remain). */
  intactFloors: number;
}

/** A projecting volume on a face fronting open space (massing-level, PLAN §3.1 density). */
export interface Cantilever {
  face: Dir;
  /** Range along the face (x for N/S faces, z for E/W faces). */
  a0: number;
  a1: number;
  y0: number;
  y1: number;
  depth: number;
}

export interface Tower {
  id: number;
  cantilevers: Cantilever[];
  role: TowerRole;
  rect: Rect;
  floors: number;
  /** Roof surface height (floors * FLOOR_H). */
  height: number;
  tiers: Tier[];
  /** Tower-level deadness (0 alive .. 1 dead), feeds the zone gradient. */
  dead: number;
  parapet: number;
  collapse?: CollapseInfo;
}

export interface Courtyard {
  rect: Rect;
  pool: Rect;
  floorY: number;
  waterY: number;
  /** Steps descend from this side of the pool. */
  stepsSide: Dir;
}

export interface Layout {
  seed: number;
  mirrored: boolean;
  street: Rect;
  /** Open ground rects at y = 0 (alley segments). */
  alleys: Rect[];
  market: Rect;
  courtyard: Courtyard;
  towers: Tower[];
  stairId: number;
  collapseId: number;
  rooftopId: number;
  /** Gap between stair and rooftop tower (bridge spans it). */
  bridgeGap: Rect;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface StairCore {
  towerId: number;
  /** Outer rect of the core (walls included). */
  rect: Rect;
  /** Interior rect. */
  inner: Rect;
  wall: number;
  /** Floors served: landings at k * FLOOR_H for k in [0, topFloor]. */
  topFloor: number;
  /** Direction the flights climb first (from the floor landing toward the mid landing). */
  runDir: Dir;
  /** Face of the core on the open side (ground door, catwalk door). */
  doorFace: Dir;
  /** Face towards the bridge. */
  bridgeFace: Dir;
  catwalkFloor: number;
  bridgeFloor: number;
}

export interface Walkway {
  kind: 'catwalk' | 'bridge';
  /** Deck rect in plan. */
  rect: Rect;
  y: number;
  /** Which long sides get railings. */
  rails: Dir[];
  /** Whether it is part of the guaranteed route. */
  route: boolean;
}

export interface Viewpoint {
  name: string;
  /** Exact camera (eye) position used by shot mode. */
  pos: Vec3;
  /** Feet position for walk mode (?view= / landmark keys); always on walkable ground. */
  stand: Vec3;
  /** Yaw (radians, 0 = looking -z / north, positive = turning left/west) and pitch (radians). */
  yaw: number;
  pitch: number;
  fov: number;
}

export interface Circulation {
  core: StairCore;
  walkways: Walkway[];
  /** Feet positions from entry to rooftop. */
  route: Vec3[];
  /** Indices into route where named landmarks sit. */
  routeMarks: Record<string, number>;
}

export interface Light {
  pos: Vec3;
  color: [number, number, number];
  intensity: number;
  distance: number;
  /** Importance for the light budget (higher kept first). */
  priority: number;
  kind: 'sodium' | 'neon' | 'fluoro' | 'lantern' | 'tungsten';
}

/** Shadow-casting spot light that frames a landmark (PLAN §5.5: a hero light per landmark). */
export interface HeroLight {
  name: string;
  pos: Vec3;
  target: Vec3;
  color: [number, number, number];
  intensity: number;
  distance: number;
  angle: number;
  penumbra: number;
}

/** One chunk of merged static geometry. */
export interface ChunkData {
  key: string;
  /** Chunk cell coordinates. */
  cx: number;
  cy: number;
  cz: number;
  /** Detail layer (small modules, clutter, cables): no shadow, hidden beyond a distance by the renderer. */
  detail: boolean;
  position: Float32Array;
  normal: Float32Array;
  /** unorm8x4: matId/255, ao (short-range AO x sky term, for ambient), alive, sky visibility (for wetness) */
  surf: Uint8Array;
  /** Facade cell attributes per vertex (D7, see MeshBuilder.CellAttr): x, v, cell width, storey height (cw 0 = none). */
  fac: Float32Array;
  /** unorm16x4: window half width, sill, head (mm), cell code. */
  win: Uint16Array;
  /** unorm16x4: window above: half width, centre offset (+32.768 m), sill (mm), unused. */
  wab: Uint16Array;
  index: Uint32Array;
}

export interface BackdropData {
  /** Per instance: x, z, width, depth, height, glow seed (6 floats). */
  boxes: Float32Array;
}

export interface CityData {
  seed: number;
  layout: Layout;
  circulation: Circulation;
  viewpoints: Viewpoint[];
  chunks: ChunkData[];
  /** Water surfaces: x0,z0,x1,z1,y per entry. */
  water: Float32Array;
  /** Triangle soup for collision (9 floats per triangle). */
  collider: Float32Array;
  lights: Light[];
  heroLights: HeroLight[];
  backdrop: BackdropData;
  /** PLAN §5.4 AO layer (a): coarse volume of (ao, sky), null if not baked. */
  aoVolume: { origin: [number, number, number]; cell: number; dims: [number, number, number]; data: Uint8Array } | null;
  /** Readable objects for the detail-rule count: (kind, ax, ay, az, bx, by, bz) per object (MeshBuilder.obj). */
  objects: Float32Array;
  stats: Record<string, number>;
  /** FNV hash over all geometry and layout, for determinism checks. */
  hash: string;
  /** Hash of the baked AO channel (informational; may differ by build/engine). */
  aoHash: string;
  /** Static walkability problems along the route (empty = walkable). */
  routeIssues: { segment: number; at: Vec3; problem: string }[];
}

export function rectW(r: Rect): number {
  return r.x1 - r.x0;
}
export function rectD(r: Rect): number {
  return r.z1 - r.z0;
}
export function rectOverlap(a: Rect, b: Rect, margin = 0): boolean {
  return a.x0 < b.x1 + margin && a.x1 > b.x0 - margin && a.z0 < b.z1 + margin && a.z1 > b.z0 - margin;
}
export function rectContains(r: Rect, x: number, z: number, margin = 0): boolean {
  return x >= r.x0 - margin && x <= r.x1 + margin && z >= r.z0 - margin && z <= r.z1 + margin;
}
export function inset(r: Rect, d: number): Rect {
  return { x0: r.x0 + d, z0: r.z0 + d, x1: r.x1 - d, z1: r.z1 - d };
}
export const DIR_VEC: Record<Dir, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
export function opposite(d: Dir): Dir {
  return d === 'N' ? 'S' : d === 'S' ? 'N' : d === 'E' ? 'W' : 'E';
}
