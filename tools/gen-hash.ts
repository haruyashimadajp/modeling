// Print the structural hash and the AO-volume hash of a city generated in Node (used by shoot.mjs to check the
// browser worker produces the same city):  npx tsx tools/gen-hash.ts <seed> <preset>  ->  "<hash> <aoHash>"
import { generateCity } from '../src/gen/generate';
import { PRESETS } from '../src/core/presets';
const seed = Number(process.argv[2] ?? 1);
const preset = (process.argv[3] ?? 'low') as keyof typeof PRESETS;
const density = PRESETS[preset]?.backdropDensity ?? 1;
const c = generateCity({ seed, backdropDensity: density, ao: false });
console.log(`${c.hash} ${c.aoHash}`);
