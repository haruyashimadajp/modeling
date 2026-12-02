// Types for the vendored reversed-Z capable ReflectorNode (same API as three's `reflector()`).
import type { ReflectorNode } from 'three/webgpu';
export const reflector: (parameters?: { resolutionScale?: number; generateMipmaps?: boolean; bounces?: boolean; depth?: boolean; samples?: number }) => ReflectorNode;
export default ReflectorNode;
