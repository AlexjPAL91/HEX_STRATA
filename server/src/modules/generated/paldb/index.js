import { readFileSync } from 'node:fs';
import { makeModule } from '../factory.js';

// Strata: generated from the design prototype. Edit spec.json to change pages, columns or seed rows.
const spec = JSON.parse(readFileSync(new URL('./spec.json', import.meta.url), 'utf8'));
export default makeModule(spec, 6, new URL('./migrations', import.meta.url));
