import { publicEncrypt, randomBytes, createCipheriv, constants, createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const input = JSON.parse(await readInput());
const required = ['credential','publicHandshake','helperRoot','backendRoot','projectId','runId','workflowSha','expiry','outputPath'];
if (!input || required.some(k => !(k in input))) throw new Error('Missing encryption inputs');
if (input.projectId !== 'appgprj_6b1b409548a88191b43aeba100be086a' || !/^\d+$/.test(String(input.runId)) || !/^[a-f0-9]{40}$/.test(input.workflowSha) || !Number.isFinite(Date.parse(input.expiry)) || Date.parse(input.expiry) <= Date.now()) throw new Error('Invalid run binding or expiry');
const hs = JSON.parse(readFileSync(input.publicHandshake, 'utf8'));
if (hs.run_id !== String(input.runId) || hs.project_id !== input.projectId || hs.workflow_sha !== input.workflowSha || hs.expires_at !== input.expiry || typeof hs.public_key !== 'string') throw new Error('Public handshake does not match request');
const helperFiles = {};
function walk(dir, prefix='') { for (const name of readdirSync(dir)) { const full=path.join(dir,name), rel=prefix ? `${prefix}/${name}` : name; const st=statSync(full); if(st.isDirectory()) walk(full,rel); else if (/\.(mjs|js|cjs)$/.test(name)) helperFiles[rel]=readFileSync(full,'utf8'); } }
const helperRoot=existsSync(path.join(input.helperRoot,'scripts','site-workflow.mjs')) ? input.helperRoot : path.dirname(input.helperRoot);
const helperScripts=existsSync(path.join(input.helperRoot,'site-workflow.mjs')) ? input.helperRoot : path.join(input.helperRoot,'scripts');
if(!existsSync(path.join(helperScripts,'site-workflow.mjs'))) throw new Error('Official Site workflow script not found in helper root');
walk(helperScripts,'scripts');
const helperSkillScripts=path.join(helperRoot,'skills','sites','scripts');
if(existsSync(helperSkillScripts)) walk(helperSkillScripts,'skills/sites/scripts');
const helperBundleSha256=createHash('sha256').update(JSON.stringify(Object.entries(helperFiles).sort(([a],[b])=>a<b?-1:a>b?1:0))).digest('hex');
const backendMap={
 '.openai/hosting.json':'manifest.json', 'package.json':'package.json',
 'server/index.js':'index.js', 'server/film-ids.js':'film-ids.js',
 'scripts/comments-build.mjs':'build.mjs',
 'drizzle/0000_comments.sql':'drizzle/0000_comments.sql'
};
const backendFiles={};
for(const [target,source] of Object.entries(backendMap)) backendFiles[target]=readFileSync(path.join(input.backendRoot,source),'utf8');
const payload = { credential: input.credential, helperFiles, helperBundleSha256, backendFiles };
const zipped = gzipSync(Buffer.from(JSON.stringify(payload)), { level: 9 });
const aesKey = randomBytes(32), iv = randomBytes(12);
const aad = Buffer.from(JSON.stringify({version:1,run_id:String(input.runId),project_id:input.projectId,workflow_sha:input.workflowSha,expires_at:input.expiry}));
const cipher = createCipheriv('aes-256-gcm', aesKey, iv); cipher.setAAD(aad);
const ciphertext = Buffer.concat([cipher.update(zipped), cipher.final()]);
const tag = cipher.getAuthTag();
const wrappedKey = publicEncrypt({ key: hs.public_key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash:'sha256' }, aesKey);
const envelope = {version:1,run_id:String(input.runId),project_id:input.projectId,workflow_sha:input.workflowSha,expires_at:input.expiry,aad:aad.toString('base64'),iv:iv.toString('base64'),tag:tag.toString('base64'),ciphertext:ciphertext.toString('base64'),wrapped_key:wrappedKey.toString('base64')};
const out = JSON.stringify(envelope);
writeFileSync(input.outputPath, out, {mode:0o600});
const hash = createHash('sha256').update(out).digest('hex');
process.stdout.write(JSON.stringify({path:input.outputPath,bytes:Buffer.byteLength(out),sha256:hash})+'\n');

async function readInput() {
  if (!process.stdin.isTTY) return readFileSync(0, 'utf8');
  return await new Promise((resolve,reject)=>{
    let value='';
    const finish=(error)=>{ process.stdin.removeListener('data',onData); process.stdin.pause(); process.stdin.setRawMode(false); error?reject(error):resolve(value); };
    const onData=(chunk)=>{
      value+=chunk;
      if(value.includes('\u0003')) return finish(new Error('Input cancelled'));
      if(value.length>256*1024) return finish(new Error('Input too large'));
      if(value.includes('\n')) finish(null);
    };
    process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stderr.write('Ready for encryption JSON on stdin (input is hidden).\n'); process.stdin.on('data',onData); process.stdin.resume();
  });
}
