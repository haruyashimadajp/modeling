// Print the structural hash of a city generated in Node (used by shoot.mjs to check the browser worker
// produces the same city):  npx tsx tools/gen-hash.ts <seed> <backdropDensity>
import { generateCity } from '../src/gen/generate';
const seed = Number(process.argv[2] ?? 1);
const density = Number(process.argv[3] ?? 1);
console.log(generateCity({ seed, backdropDensity: density, ao: false }).hash);
