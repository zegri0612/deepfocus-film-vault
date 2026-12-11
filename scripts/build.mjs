import fs from 'node:fs/promises';import {films} from '../dist/catalog.js';
await fs.cp('dist','_site',{recursive:true});await fs.writeFile('_site/catalog.json',JSON.stringify(films,null,2));await fs.writeFile('_site/.nojekyll','');console.log(`Built ${films.length} film references.`);
