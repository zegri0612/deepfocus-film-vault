import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

const liveBase = 'https://zegri0612.github.io/deepfocus-film-vault/';
const liveOnly = process.env.LIVE_ONLY === 'true' || process.env.LIVE_ONLY === '1';
const diagnostics = { live: null, candidate: null, pageErrors: [], consoleErrors: [] };
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext();
const page = await context.newPage();
page.on('pageerror', e => diagnostics.pageErrors.push(String(e).slice(0, 300)));
page.on('console', m => { if (m.type() === 'error' && diagnostics.consoleErrors.length < 5) diagnostics.consoleErrors.push(m.text().slice(0, 250)); });

async function openFilm(target, id) {
  const card = page.locator(`article[data-id="${id}"] .card-open`);
  await card.waitFor({ state: 'visible', timeout: 15000 });
  await card.focus();
  await page.keyboard.press('Enter');
  await page.locator('#filmDialog[open]').waitFor({ timeout: 10000 });
  return page.locator('#playerStage video');
}
async function snapshot(video) {
  return video.evaluate(v => ({ currentTime: v.currentTime, paused: v.paused, readyState: v.readyState, networkState: v.networkState, mediaError: v.error ? { code: v.error.code, message: v.error.message } : null, sourcePath: (() => { try { return new URL(v.currentSrc).pathname; } catch { return ''; } })() }));
}
async function advances(video, ms=9000) {
  try { await video.evaluate((v, timeout) => new Promise((resolve, reject) => { const start=v.currentTime; const timer=setTimeout(()=>reject(new Error('currentTime did not advance beyond 1 second')),timeout); const tick=()=>{if(v.currentTime>1&&v.currentTime>start+.25){clearTimeout(timer);resolve()}else requestAnimationFrame(tick)};tick() }), ms); return true; }
  catch { return false; }
}
async function explicitPlay(video) {
  const retry=page.locator('#playerStage .play-retry');
  if(await retry.count()){await retry.focus();await page.keyboard.press('Enter');return}
  await video.focus();await page.keyboard.press('Space');
}
async function testFirstCard(label, requireAutoplay) {
  const video=await openFilm(page,'Dgu6DbUvCsV');
  const autoAdvanced=await advances(video);
  const before=await snapshot(video);
  if(!autoAdvanced&&!requireAutoplay) await explicitPlay(video);
  const playable=autoAdvanced||(!requireAutoplay&&await advances(video));
  const after=await snapshot(video);
  return {label,autoAdvanced,explicitPlayAdvanced:!autoAdvanced&&playable,playable,state:after,initialState:before};
}
async function baseline(){
  try{
    await page.goto(liveBase,{waitUntil:'domcontentloaded',timeout:30000});
    await page.waitForFunction(()=>Number(document.querySelector('#readyCount')?.textContent)>0,{timeout:15000});
    const result=await testFirstCard('live-baseline',false); diagnostics.live=result;
  }catch(e){diagnostics.live={error:String(e).slice(0,300)};}
}
async function startLocalCandidate(){
  const root=process.cwd();const response=await fetch(new URL('media-index.json',liveBase));if(!response.ok)throw new Error('Cannot fetch live media index');const media=await response.json();const abs=x=>new URL(x,liveBase).href;
  for(const entry of Object.values(media)){if(entry.video)entry.video=abs(entry.video);if(entry.poster)entry.poster=abs(entry.poster);if(Array.isArray(entry.clips))for(const clip of entry.clips)clip.video=abs(clip.video)}
  let delay=0;const allowed=new Set(['index.html','app.js','catalog.js','style.css']);const server=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://127.0.0.1');if(u.pathname==='/media-index.json'){setTimeout(()=>{res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(media))},delay);return}const name=path.posix.basename(u.pathname==='/'?'index.html':u.pathname);if(!allowed.has(name)){res.writeHead(404);res.end();return}try{const body=await fs.readFile(path.join(root,name));res.writeHead(200,{'content-type':name.endsWith('.html')?'text/html':name.endsWith('.js')?'text/javascript':'text/css'});res.end(body)}catch{res.writeHead(404);res.end()}});await new Promise(r=>server.listen(0,'127.0.0.1',r));return{server,url:`http://127.0.0.1:${server.address().port}/`,setDelay:n=>{delay=n}};
}
async function candidateRun(){
 const {server,url,setDelay}=await startLocalCandidate();const candidateErrorStart=diagnostics.pageErrors.length;
 try{
  await page.goto(url,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>Number(document.querySelector('#readyCount')?.textContent)>0,{timeout:15000});const first=await openFilm(page,'Dgu6DbUvCsV');await page.waitForFunction(()=>document.querySelector('#playerStage video')?.currentSrc,{timeout:15000});const firstAdvanced=await advances(first,15000);const firstState=await snapshot(first);
  await page.locator('#closeFilmButton').focus();await page.keyboard.press('Enter');const carousel=await openFilm(page,'DgdkHSQkkhi');const controls=page.locator('#playerStage .clip-controls');await controls.waitFor({state:'visible',timeout:10000});const initial=await controls.locator('.clip-count').textContent();const next=controls.locator('button').last();await next.focus();await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('#playerStage .clip-count')?.textContent?.startsWith('2 /'),{timeout:5000});const carouselAdvanced=await advances(carousel,15000);const carouselState=await snapshot(carousel);
  setDelay(2500);await page.locator('#closeFilmButton').focus();await page.keyboard.press('Enter');await page.goto(url+'?early-open=1',{waitUntil:'domcontentloaded'});const early=await openFilm(page,'Dgu6DbUvCsV');await page.waitForFunction(()=>document.querySelector('#playerStage video')?.currentSrc,{timeout:15000});const delayedPlayRequired=await page.locator('#playerStage .play-retry').count()>0;if(delayedPlayRequired){await page.locator('#playerStage .play-retry').focus();await page.keyboard.press('Enter')}else if(await early.evaluate(v=>v.paused)){await early.focus();await page.keyboard.press('Space')}const delayedAdvanced=await advances(early,15000);const delayedState=await snapshot(early);
  const candidatePageErrors=diagnostics.pageErrors.slice(candidateErrorStart);diagnostics.candidate={firstCardAutoplayAdvanced:firstAdvanced,firstCard:firstState,carouselParts:initial,carouselAutoplayAdvanced:carouselAdvanced,carousel:carouselState,earlyModalRecovered:Boolean(delayedState.sourcePath),delayedPlayRequired,delayedPlaybackAdvanced:delayedAdvanced,delayedState,pageErrors:candidatePageErrors};if(candidatePageErrors.length||!firstAdvanced||!carouselAdvanced||!delayedAdvanced)throw new Error('Candidate playback did not advance: '+JSON.stringify(diagnostics.candidate));
 }finally{server.close()}
}
try{
  if(liveOnly){await page.goto(liveBase,{waitUntil:'domcontentloaded',timeout:30000});await page.waitForFunction(()=>Number(document.querySelector('#readyCount')?.textContent)>0,{timeout:15000});const first=await openFilm(page,'Dgu6DbUvCsV');const firstAdvanced=await advances(first,15000);const firstState=await snapshot(first);if(!firstAdvanced)throw new Error('Live first-card playback did not advance: '+JSON.stringify(firstState));await page.locator('#closeFilmButton').focus();await page.keyboard.press('Enter');const video=await openFilm(page,'DgdkHSQkkhi');const controls=page.locator('#playerStage .clip-controls');await controls.waitFor({state:'visible',timeout:10000});const initial=await controls.locator('.clip-count').textContent();const next=controls.locator('button').last();await next.focus();await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('#playerStage .clip-count')?.textContent?.startsWith('2 /'),{timeout:5000});const carouselAdvanced=await advances(video,15000);const carouselState=await snapshot(video);diagnostics.live={firstCardAdvanced:firstAdvanced,firstCard:firstState,carouselParts:initial,carouselAdvanced,carousel:carouselState};if(!carouselAdvanced)throw new Error('Live carousel playback did not advance');}
  else{await baseline();await page.goto(liveBase,{waitUntil:'domcontentloaded',timeout:30000});await candidateRun();}
  console.log(JSON.stringify(diagnostics));
}catch(error){console.log(JSON.stringify({...diagnostics,failure:String(error).slice(0,600)}));process.exitCode=1;}
finally{await context.close();await browser.close();}
