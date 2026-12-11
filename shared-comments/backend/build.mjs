import { copyFile, mkdir, readFile, writeFile, lstat } from 'node:fs/promises';
import path from 'node:path';
const expectedProject = 'appgprj_6b1b409548a88191b43aeba100be086a';
async function safeDir(name) {
  try { const stat = await lstat(name); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe build directory'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; await mkdir(name); }
}
async function safeFile(name) { try { const stat=await lstat(name); if(!stat.isFile()||stat.isSymbolicLink()) throw new Error('Unsafe build file'); } catch(error) { if(error.code!=='ENOENT') throw error; } }
const hosting = JSON.parse(await readFile('.openai/hosting.json', 'utf8'));
if (hosting.project_id !== expectedProject || hosting.d1 !== 'DB' || 'static' in hosting) throw new Error('Invalid Worker hosting manifest');
await safeDir('dist');
await safeDir(path.join('dist','server'));
await safeDir(path.join('dist','.openai'));
await safeFile(path.join('dist','server','index.js'));
await safeFile(path.join('dist','server','film-ids.js'));
await safeFile(path.join('dist','.openai','hosting.json'));
await copyFile(path.join('server','index.js'),path.join('dist','server','index.js'));
await copyFile(path.join('server','film-ids.js'),path.join('dist','server','film-ids.js'));
await writeFile(path.join('dist','.openai','hosting.json'),JSON.stringify(hosting,null,2)+'\n');
console.log('Built comments Worker entry.');
