import {cp,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const source=fileURLToPath(new URL('../public/',import.meta.url));
const target=fileURLToPath(new URL('../dist/',import.meta.url));
await mkdir(target,{recursive:true});
await cp(source,target,{recursive:true,force:true});
console.log('Static browser app copied to dist.');
