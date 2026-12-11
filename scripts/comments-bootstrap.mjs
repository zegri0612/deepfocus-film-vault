import { createPrivateKey, privateDecrypt, constants, createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const env = process.env;
const projectId='appgprj_6b1b409548a88191b43aeba100be086a';
const repo=env.GITHUB_REPOSITORY, branch=env.GITHUB_REF_NAME, runId=env.GITHUB_RUN_ID, workflowSha=env.GITHUB_SHA, token=env.GITHUB_TOKEN;
if (!repo || !branch || !runId || !workflowSha || !token) throw new Error('Missing workflow context');
const api=`https://api.github.com/repos/${repo}`;
const headers={Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'shared-comments-bootstrap'};
const now=Date.now(), expiresAt=new Date(now+10*60*1000).toISOString();
const { publicKey, privateKey } = await import('node:crypto').then(({generateKeyPairSync})=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}}));
const handshake={run_id:String(runId),project_id:projectId,workflow_sha:workflowSha,expires_at:expiresAt,public_key:publicKey};
async function request(url, options={}) { const res=await fetch(url,{...options,headers:{...headers,...options.headers}}); if(!res.ok) throw new Error(`GitHub API request failed (${res.status})`); return res.status===204?null:res.json(); }
async function putFile(file, content, message) {
 const pathEncoded=file.split('/').map(encodeURIComponent).join('/');
 let sha; try { const old=await request(`${api}/contents/${pathEncoded}?ref=${encodeURIComponent(branch)}`); sha=old.sha; } catch {}
 await request(`${api}/contents/${pathEncoded}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,content:Buffer.from(content).toString('base64'),branch,...(sha?{sha}:{})})});
}
const handshakePath=`shared-comments/relay/public-key-${runId}.json`;
await putFile(handshakePath,JSON.stringify(handshake,null,2)+'\n',`Add public key for comments bootstrap ${runId}`);
const payloadPath=`shared-comments/relay/payload-${runId}.json`;
const expires=Date.now()+10*60*1000;
let encrypted;
while(Date.now()<expires) {
 try { const obj=await request(`${api}/contents/${payloadPath}?ref=${encodeURIComponent(branch)}`); encrypted=JSON.parse(Buffer.from(obj.content.replace(/\s/g,''),'base64').toString('utf8')); break; } catch { await new Promise(r=>setTimeout(r,5000)); }
}
if(!encrypted) throw new Error('Encrypted bootstrap payload did not arrive before timeout');
if(encrypted.version!==1 || encrypted.run_id!==String(runId) || encrypted.project_id!==projectId || encrypted.workflow_sha!==workflowSha || encrypted.expires_at!==expiresAt || Date.parse(encrypted.expires_at)<=Date.now()) throw new Error('Encrypted payload binding or expiry rejected');
const aad=Buffer.from(encrypted.aad,'base64');
const expected=Buffer.from(JSON.stringify({version:1,run_id:String(runId),project_id:projectId,workflow_sha:workflowSha,expires_at:expiresAt}));
if(!aad.equals(expected)) throw new Error('Authenticated payload binding rejected');
const key=privateDecrypt({key:createPrivateKey(privateKey),padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(encrypted.wrapped_key,'base64'));
const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(encrypted.iv,'base64')); decipher.setAAD(aad); decipher.setAuthTag(Buffer.from(encrypted.tag,'base64'));
const payload=JSON.parse(gunzipSync(Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext,'base64')),decipher.final()])).toString('utf8'));
if(!payload.credential || !payload.helperFiles || !payload.backendFiles) throw new Error('Invalid decrypted payload');
const trustedHelperHash='abc5b28e717c4e85f9d734f08cbbe48fd72199a78ad625a6c454e8353489a8f0';
const actualHelperHash=createHash('sha256').update(JSON.stringify(Object.entries(payload.helperFiles).sort(([a],[b])=>a<b?-1:a>b?1:0))).digest('hex');
if(payload.helperBundleSha256!==trustedHelperHash || actualHelperHash!==trustedHelperHash) throw new Error('Official helper bundle integrity check failed');
validateCredential(payload.credential);
function safeName(name) { return typeof name==='string' && !name.includes('\\') && !name.startsWith('/') && !name.split('/').some(x=>!x || x==='.' || x==='..') && !name.split('/').includes('.git'); }
const allowedBackend=new Set(['.openai/hosting.json','package.json','server/index.js','server/film-ids.js','scripts/comments-build.mjs','drizzle/0000_comments.sql']);
const backendSources={'.openai/hosting.json':'shared-comments/backend/manifest.json','package.json':'shared-comments/backend/package.json','server/index.js':'shared-comments/backend/index.js','server/film-ids.js':'shared-comments/backend/film-ids.js','scripts/comments-build.mjs':'shared-comments/backend/build.mjs','drizzle/0000_comments.sql':'shared-comments/backend/drizzle/0000_comments.sql'};
if(Object.keys(payload.backendFiles).length!==allowedBackend.size || Object.keys(payload.backendFiles).some(name=>!allowedBackend.has(name))) throw new Error('Backend template file set rejected');
for(const [name,content] of Object.entries(payload.backendFiles)) if(content!==readFileSync(path.join(process.cwd(),backendSources[name]),'utf8')) throw new Error('Backend template differs from checked out source');
const temp=mkdtempSync(path.join(tmpdir(),'comments-bootstrap-'));
const helperRoot=mkdtempSync(path.join(tmpdir(),'comments-official-helper-'));
for(const [name,content] of Object.entries(payload.helperFiles)) { if(!safeName(name) || !/^(scripts|skills\/sites\/scripts)\/.+\.(mjs|js|cjs)$/.test(name) || typeof content!=='string') throw new Error('Invalid official helper path bundle'); const full=path.join(helperRoot,name); mkdirSync(path.dirname(full),{recursive:true}); writeFileSync(full,content); }
let openingCwd=temp, opening;
try { opening=runNode([path.join(helperRoot,'scripts/site-workflow.mjs'),'--project-id',projectId],openingCwd,{credential:payload.credential}); }
catch {
  openingCwd=mkdtempSync(path.join(tmpdir(),'comments-site-open-'));
  mkdirSync(path.join(openingCwd,'.openai'),{recursive:true});
  writeFileSync(path.join(openingCwd,'.openai/hosting.json'),payload.backendFiles['.openai/hosting.json']);
  opening=runNode([path.join(helperRoot,'scripts/site-workflow.mjs'),'--project-id',projectId],openingCwd,{credential:payload.credential});
}
const source=parseLastJson(opening.stdout);
if(source.project_id!==projectId || !path.isAbsolute(source.checkout_path) || path.relative(openingCwd,source.checkout_path).startsWith('..')) throw new Error('Official helper returned an invalid Site checkout');
const siteRoot=source.checkout_path;
const manifest=JSON.parse(readFileSync(path.join(siteRoot,'.openai/hosting.json'),'utf8'));
if(manifest.project_id!==projectId) throw new Error('Site manifest project mismatch');
for(const [name,content] of Object.entries(payload.backendFiles)) {
 if(!safeName(name) || !allowedBackend.has(name) || typeof content!=='string') throw new Error('Invalid backend template path');
 if(name==='.openai/hosting.json' || name==='package.json') continue;
 if(content!==readFileSync(path.join(process.cwd(),backendSources[name]),'utf8')) throw new Error('Backend template differs from checked out source');
 const full=path.join(siteRoot,name);
 const targetInfo=lstatSync(full,{throwIfNoEntry:false});
 if(name==='drizzle/0000_comments.sql' && targetInfo) throw new Error('Refusing to overwrite an existing migration');
 if(targetInfo?.isSymbolicLink()) throw new Error('Refusing to overwrite a Site symlink');
 if(targetInfo && readFileSync(full,'utf8')!==content) throw new Error('Refusing to overwrite existing Site source');
 ensureParents(siteRoot,full); writeFileSync(full,content);
}
const hostingPath=path.join(siteRoot,'.openai/hosting.json');
if(lstatSync(path.dirname(hostingPath)).isSymbolicLink()) throw new Error('Refusing to follow a Site manifest symlink');
if(lstatSync(hostingPath,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Refusing to follow a Site manifest symlink');
const hosting=JSON.parse(readFileSync(hostingPath,'utf8'));
if(hosting.project_id!==projectId) throw new Error('Refusing to modify another Site manifest');
hosting.d1='DB'; delete hosting.static; writeFileSync(hostingPath,JSON.stringify(hosting,null,2)+'\n');
const packagePath=path.join(siteRoot,'package.json');
if(lstatSync(packagePath,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Refusing to overwrite a package symlink');
const packageJson=existsSync(packagePath)?JSON.parse(readFileSync(packagePath,'utf8')):JSON.parse(payload.backendFiles['package.json']);
if(!packageJson || Array.isArray(packageJson) || typeof packageJson!=='object') throw new Error('Invalid Site package manifest');
packageJson.type='module'; writeFileSync(packagePath,JSON.stringify(packageJson,null,2)+'\n');
const migrationDir=path.join(siteRoot,'drizzle');
if(existsSync(migrationDir) && (lstatSync(migrationDir).isSymbolicLink() || !lstatSync(migrationDir).isDirectory() || readdirSync(migrationDir).some(name=>name!== '0000_comments.sql'))) throw new Error('Unexpected existing D1 migrations');
// The backend builds its Worker output independently of any starter frontend.
const buildCommands=[['node','scripts/comments-build.mjs'],['node','--check','dist/server/index.js']];
const archive=path.join(temp,'comments-backend.tar');
const runInput={credential:payload.credential,source,commands:buildCommands,archivePath:archive};
const packaged=runNode([path.join(helperRoot,'scripts/site-workflow.mjs'),'--project-id',projectId],siteRoot,runInput);
const result=parseLastJson(packaged.stdout);
if(result.project_id!==projectId || !/^[a-f0-9]{40}$/.test(result.commit_sha||'')) throw new Error('Official helper packaging result invalid');
const tar=process.platform==='win32'?'tar.exe':'tar';
const listing=spawnSync(tar,['-tzf',archive],{encoding:'utf8'}), detailed=spawnSync(tar,['-tvzf',archive],{encoding:'utf8'});
if(listing.status!==0 || detailed.status!==0) throw new Error('Could not inspect package archive');
const entries=listing.stdout.split(/\r?\n/).filter(Boolean), types=detailed.stdout.split(/\r?\n/).filter(Boolean);
const allowedArchive=new Set(['dist','dist/.openai','dist/.openai/hosting.json','dist/.openai/drizzle','dist/.openai/drizzle/0000_comments.sql','dist/server','dist/server/index.js','dist/server/film-ids.js']);
if(entries.length!==types.length || entries.some((entry,i)=>{const normalized=entry.replace(/\/$/,''); return !allowedArchive.has(normalized) || !['-','d'].includes(types[i][0]) || path.posix.isAbsolute(normalized) || normalized.split('/').includes('..') || /credentials?|token/i.test(normalized);})) throw new Error('Archive contains unexpected paths or non-regular entries');
for(const requiredPath of ['dist/.openai/hosting.json','dist/.openai/drizzle/0000_comments.sql','dist/server/index.js','dist/server/film-ids.js']) if(!entries.includes(requiredPath)) throw new Error('Archive is missing a required Worker file');
const bytes=readFileSync(archive);
const credentialToken=payload.credential.token;
const extracted=mkdtempSync(path.join(temp,'archive-check-'));
const unpacked=spawnSync(tar,['-xzf',archive,'-C',extracted],{encoding:'utf8'});
if(unpacked.status!==0) throw new Error('Could not safely inspect package contents');
scanRegularTree(path.join(extracted,'dist'),credentialToken);
const commit=spawnSync('git',['rev-parse','HEAD'],{cwd:siteRoot,encoding:'utf8'}).stdout.trim();
if(!/^[a-f0-9]{40}$/.test(commit) || commit!==result.commit_sha) throw new Error('Cannot confirm packaged source provenance');
const gitConfig=spawnSync('git',['config','--local','--list'],{cwd:siteRoot,encoding:'utf8'}).stdout;
if(typeof credentialToken==='string' && credentialToken && gitConfig.includes(credentialToken)) throw new Error('Credential token found in Git config');
const b64=bytes.toString('base64'), chunkSize=28000;
const output={sentinel:'COMMENTS_BACKEND_READY',project_id:projectId,full_commit_sha:commit,sha256:createHash('sha256').update(bytes).digest('hex'),archive_chunks:Math.ceil(b64.length/chunkSize)};
process.stdout.write(JSON.stringify(output)+'\n');
for(let i=0;i<b64.length;i+=chunkSize) process.stdout.write(JSON.stringify({chunk:i/chunkSize,data:b64.slice(i,i+chunkSize)})+'\n');

function runNode(args,cwd,input) {
 const childEnv={...env,GIT_TERMINAL_PROMPT:'0'}; delete childEnv.GITHUB_TOKEN;
 const child=spawnSync(process.execPath,args,{cwd,input:JSON.stringify(input)+'\n',encoding:'utf8',maxBuffer:20*1024*1024,env:childEnv});
 if(child.status!==0) throw new Error('Official Sites helper operation failed');
 return child;
}
function parseLastJson(text) { for(const line of text.trim().split(/\r?\n/).reverse()){ try { const x=JSON.parse(line); if(x && typeof x==='object') return x; } catch {} } throw new Error('Official helper returned no result'); }
function ensureParents(root,target) { const relative=path.relative(root,path.dirname(target)); let current=root; for(const part of relative.split(path.sep).filter(Boolean)){current=path.join(current,part); if(existsSync(current)){const st=lstatSync(current); if(!st.isDirectory()||st.isSymbolicLink()) throw new Error('Unsafe existing Site directory');} else mkdirSync(current);} }
function scanRegularTree(dir,token) { const stat=lstatSync(dir); if(stat.isSymbolicLink()||!stat.isDirectory()) throw new Error('Archive contains a non-directory root'); for(const name of readdirSync(dir)){const full=path.join(dir,name),st=lstatSync(full); if(st.isSymbolicLink()) throw new Error('Archive contains a symlink'); if(st.isDirectory()) scanRegularTree(full,token); else if(st.isFile()){if(typeof token==='string'&&token&&readFileSync(full).includes(Buffer.from(token))) throw new Error('Archive contains credential token');} else throw new Error('Archive contains a special file');} }
function validateCredential(c) {
 if(!c || !['work_proxy','codex_auth','http_extra_header'].includes(c.auth_mode) || typeof c.branch!=='string' || !c.branch || c.branch.startsWith('-')) throw new Error('Invalid Site credential format');
 let url; try { url=new URL(c.remote_url); } catch { throw new Error('Invalid Site remote URL'); }
 if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid Site remote URL');
 if(c.auth_mode==='http_extra_header' && (typeof c.token!=='string' || !c.token || /[\r\n\0]/.test(c.token))) throw new Error('Invalid Site bearer credential');
 if(c.auth_mode==='codex_auth' && ('token' in c || !['https://chatgpt.com','https://chatgpt-staging.com'].includes(url.origin) || c.remote_url!==`${url.origin}/backend-api/codex/sites/git/${projectId}`)) throw new Error('Invalid Codex Site credential');
 if(c.token_expires_at && (!Number.isFinite(Date.parse(c.token_expires_at)) || Date.parse(c.token_expires_at)<=Date.now())) throw new Error('Expired Site credential');
}
