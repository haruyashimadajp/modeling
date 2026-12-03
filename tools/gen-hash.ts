// Print the structural hash of a city generated in Node (used by shoot.mjs to check the browser worker
// produces the same city):  npx tsx tools/gen-hash.ts <seed> <preset>
import { generateCity } from '../src/gen/generate';
import { PRESETS } from '../src/core/presets';
const seed = Number(process.argv[2] ?? 1);
const preset = (process.argv[3] ?? 'low') as keyof typeof PRESETS;
const density = PRESETS[preset]?.backdropDensity ?? 1;
console.log(generateCity({ seed, backdropDensity: density, ao: false, aoVolume: false }).hash);
