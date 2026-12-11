import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
const live='https://zegri0612.github.io/deepfocus-film-vault/';
const diagnostics={liveOnly:process.env.LIVE_ONLY==='true'||process.env.LIVE_ONLY==='1',runs:[],pageErrors:[]};
const browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage();page.on('pageerror',e=>diagnostics.pageErrors.push(String(e).slice(0,250)));
async function open(id){await page.locator(`article[data-id="${id}"] .card-open`).focus();await page.keyboard.press('Enter');await page.locator('#filmDialog[open]').waitFor();return page.locator('#playerStage video')}
async function advance(v,from,d=3000){await page.waitForFunction(({from,d})=>{const v=document.querySelector('#playerStage video');return v&&v.currentTime>=from+d}, {from,d},{timeout:12000})}
async function run(label){
 await page.goto(page.url().startsWith('http://127.')?page.url():live,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>+document.querySelector('#readyCount')?.textContent>0,{timeout:15000});
 let v=await open('Dgu6DbUvCsV');await page.waitForFunction(()=>document.querySelector('#playerStage video')?.currentSrc,{timeout:15000});
 if(await v.evaluate(x=>x.paused))await page.locator('.playback-toggle').click();await advance(v,await v.evaluate(x=>x.currentTime),1);
 await page.locator('.playback-toggle').click();if(!await v.evaluate(x=>x.paused))throw Error('Pause button failed');
 await page.locator('.playback-toggle').click();await advance(v,await v.evaluate(x=>x.currentTime),1);
 await page.locator('#closeFilmButton').click();
 v=await open('DgdkHSQkkhi');await page.locator('.clip-controls').waitFor();
 const seek=page.locator('input[aria-label="Videó tekerése"]');await seek.waitFor();await page.waitForFunction(()=>!document.querySelector('input[aria-label="Videó tekerése"]')?.disabled);
 const doSeeks=async()=>{for(const pct of ['70','20']){const box=await seek.boundingBox();await page.mouse.click(box.x+box.width*(Number(pct)/100),box.y+box.height/2);await page.waitForFunction(p=>{const x=document.querySelector('#playerStage video');return x&&Math.abs(x.currentTime-x.duration*Number(p)/100)<2},pct,{timeout:10000});await advance(v,await v.evaluate(x=>x.currentTime),3)}};
 await advance(v,await v.evaluate(x=>x.currentTime),10);
 await doSeeks();await page.locator('.playback-sound').click();if(await v.evaluate(x=>x.muted))throw Error('Unmute button failed');await doSeeks();
 const before=await v.evaluate(x=>({time:x.currentTime,paused:x.paused,muted:x.muted}));
 const nav=page.locator('.clip-controls button');await nav.last().click();await page.waitForFunction(()=>document.querySelector('.clip-count')?.textContent?.startsWith('2 /'));await advance(v,0,3);
 await nav.first().click();await page.waitForFunction(()=>document.querySelector('.clip-count')?.textContent?.startsWith('1 /'));await advance(v,0,3);
 const clips=await v.evaluate(x=>({time:x.currentTime,paused:x.paused,source:x.currentSrc}));diagnostics.runs.push({label,unmutedSeekState:before,clipNavigation:clips});
}async function server(){const root=process.cwd(),media=await(await fetch(live+'media-index.json')).json(),abs=x=>new URL(x,live).href;for(const x of Object.values(media)){if(x.video)x.video=abs(x.video);if(x.poster)x.poster=abs(x.poster);for(const c of x.clips||[])c.video=abs(c.video)}const allowed=new Set(['index.html','app.js','catalog.js','style.css']);const s=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://127.0.0.1'),n=path.posix.basename(u.pathname==='/'?'index.html':u.pathname);if(u.pathname==='/media-index.json'){res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(media));return}if(!allowed.has(n)){res.writeHead(404).end();return}try{res.writeHead(200,{'content-type':n.endsWith('.html')?'text/html':n.endsWith('.js')?'text/javascript':'text/css'});res.end(await fs.readFile(path.join(root,n)))}catch{res.writeHead(404).end()}});await new Promise(r=>s.listen(0,'127.0.0.1',r));return s}
try{if(diagnostics.liveOnly)await run('live');else{const s=await server();try{await page.goto(`http://127.0.0.1:${s.address().port}/`);await run('candidate')}finally{s.close()}}if(diagnostics.pageErrors.length)throw Error('Page errors: '+diagnostics.pageErrors.join('; '));console.log(JSON.stringify(diagnostics))}catch(e){console.log(JSON.stringify({...diagnostics,failure:String(e).slice(0,400)}));process.exitCode=1}finally{await browser.close()}
