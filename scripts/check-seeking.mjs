import { chromium } from 'playwright';

const base='https://zegri0612.github.io/deepfocus-film-vault/';
const ids=['Dgu6DbUvCsV','DgdkHSQkkhi','DgJKVS_I1pA'];
const output={rangeChecks:[],videos:[],pageErrors:[],consoleErrors:[]};
const browser=await chromium.launch({channel:'chrome',headless:true});
const page=await browser.newPage();
page.on('pageerror',e=>output.pageErrors.push(String(e).slice(0,300)));
page.on('console',m=>{if(m.type()==='error'&&output.consoleErrors.length<5)output.consoleErrors.push(m.text().slice(0,250))});
const response=await fetch(new URL('media-index.json',base));
if(!response.ok)throw new Error('Live media-index fetch failed: '+response.status);
const manifest=await response.json();
function clips(id){const x=manifest[id];return x?(x.clips?.length?x.clips:[{video:x.video}]).filter(c=>c?.video).map(c=>({...c,video:new URL(c.video,base).href})):[]}
function pathOnly(value){try{return new URL(value).pathname}catch{return ''}}
async function probeRange(id,url,range){
 const controller=AbortSignal.timeout(15000);const r=await fetch(url,{headers:{Range:range},signal:controller});const reader=r.body.getReader();const parts=[];let n=0;while(n<4096){const item=await reader.read();if(item.done)break;parts.push(Buffer.from(item.value));n+=item.value.length}await reader.cancel();const b=Buffer.concat(parts).subarray(0,4096);
 const record={id,path:pathOnly(url),requested:range,status:r.status,contentRange:r.headers.get('content-range'),contentLength:r.headers.get('content-length'),acceptRanges:r.headers.get('accept-ranges'),contentEncoding:r.headers.get('content-encoding'),receivedBytes:b.length,ftyp:b.subarray(0,128).includes(Buffer.from('ftyp'))||b.includes(Buffer.from('ftyp'))};
 if(range==='bytes=0-1023'&&r.status===206){record.rangeSemantics=/^bytes 0-\d+\//.test(record.contentRange||'')&&b.length<=1024}
 if(range==='bytes=-4096'&&r.status===206){record.rangeSemantics=/^bytes \d+-\d+\//.test(record.contentRange||'')&&b.length<=4096}
 output.rangeChecks.push(record);return {r,b};
}
async function target(id,clip){
 const started=Date.now();const rec={id,path:pathOnly(clip.video),events:[],playPromise:null,timeline:null};
 try{
  await page.goto(base,{waitUntil:'domcontentloaded',timeout:25000});
  await page.waitForFunction(()=>Number(document.querySelector('#readyCount')?.textContent)>0,null,{timeout:15000});
  const card=page.locator(`article[data-id="${id}"] .card-open`);await card.waitFor({state:'visible',timeout:10000});await card.click();
  const v=page.locator('#playerStage video');await v.waitFor({state:'visible',timeout:10000});
  const evNames=['loadedmetadata','loadeddata','canplay','playing','waiting','stalled','seeking','seeked','pause','error'];
  await v.evaluate((video,names)=>{video.__diag=[];for(const name of names)video.addEventListener(name,()=>video.__diag.push({event:name,time:Number(video.currentTime.toFixed(2)),readyState:video.readyState,networkState:video.networkState,error:video.error?{code:video.error.code,message:video.error.message}:null}))},evNames);
  await page.waitForFunction(()=>{const x=document.querySelector('#playerStage video');return x&&(x.readyState>=1||x.error)},null,{timeout:20000}).catch(()=>{});
  rec.duration=await v.evaluate(x=>x.duration);rec.requiredPlaybackSeconds=Number.isFinite(rec.duration)?Math.min(10,Math.max(1,rec.duration*.5)):10;rec.videoWidth=await v.evaluate(x=>x.videoWidth);rec.initial=await v.evaluate(x=>({readyState:x.readyState,networkState:x.networkState,paused:x.paused,error:x.error?{code:x.error.code,message:x.error.message}:null,buffered:Array.from({length:x.buffered.length},(_,i)=>[x.buffered.start(i),x.buffered.end(i)]),seekable:Array.from({length:x.seekable.length},(_,i)=>[x.seekable.start(i),x.seekable.end(i)]),frames:x.getVideoPlaybackQuality?x.getVideoPlaybackQuality().totalVideoFrames:x.webkitDecodedFrameCount||null}));
  const advance=()=>page.waitForFunction(t=>document.querySelector('#playerStage video')?.currentTime>t,rec.requiredPlaybackSeconds,{timeout:90000});
  if(await v.evaluate(x=>x.paused)){const retry=page.locator('#playerStage .play-retry');if(await retry.count())await retry.click();else{await v.focus();await page.keyboard.press('Space')}}
  await advance();rec.pastPlaybackTarget=true;rec.beforeProgrammaticSeek=await v.evaluate(x=>x.currentTime);
  if(Number.isFinite(rec.duration)&&rec.duration>14){const targetTime=rec.duration*.7;await v.evaluate((x,t)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('seeked event timeout')),15000);x.addEventListener('seeked',()=>{clearTimeout(timer);resolve()}, {once:true});x.currentTime=t}),targetTime);rec.programmaticSeek={target:targetTime,actual:await v.evaluate(x=>x.currentTime),seeked:true};const from=await v.evaluate(x=>x.currentTime);await page.waitForFunction(t=>document.querySelector('#playerStage video')?.currentTime>=t+3,from,{timeout:20000});rec.programmaticSeek.advancedAfter=true}else rec.programmaticSeek={skipped:'duration <= 14 seconds'};
  const box=await v.boundingBox();if(box){await page.mouse.move(box.x+box.width*.7,box.y+box.height-14);await page.waitForTimeout(300);const before=await v.evaluate(x=>x.currentTime);await page.mouse.click(box.x+box.width*.7,box.y+box.height-14);await page.waitForTimeout(350);const after=await v.evaluate(x=>x.currentTime);rec.timeline={before,after,delta:Number((after-before).toFixed(2)),coordinate:{x:Math.round(box.x+box.width*.7),y:Math.round(box.y+box.height-14)}};if(await v.evaluate(x=>x.paused)){await v.focus();await page.keyboard.press('Space')}const resumeFrom=await v.evaluate(x=>x.currentTime);await page.waitForTimeout(3000);rec.timeline.resumedTime=await v.evaluate(x=>x.currentTime);rec.timeline.resumedDelta=Number((rec.timeline.resumedTime-resumeFrom).toFixed(2));rec.timeline.meaningfulJump=Math.abs(rec.timeline.delta)>1;rec.timeline.resumed=rec.timeline.resumedDelta>.25}
  rec.final=await v.evaluate(x=>({time:x.currentTime,paused:x.paused,readyState:x.readyState,networkState:x.networkState,error:x.error?{code:x.error.code,message:x.error.message}:null,buffered:Array.from({length:x.buffered.length},(_,i)=>[x.buffered.start(i),x.buffered.end(i)]),seekable:Array.from({length:x.seekable.length},(_,i)=>[x.seekable.start(i),x.seekable.end(i)]),frames:x.getVideoPlaybackQuality?x.getVideoPlaybackQuality().totalVideoFrames:x.webkitDecodedFrameCount||null}));rec.events=await v.evaluate(x=>x.__diag||[]);rec.elapsedMs=Date.now()-started;
  if(!rec.pastPlaybackTarget)throw new Error('Playback did not pass 10 seconds');if(rec.programmaticSeek?.seeked&&!rec.programmaticSeek.advancedAfter)throw new Error('Playback did not advance after programmatic seek');
 }catch(e){rec.failure=String(e).slice(0,500);rec.elapsedMs=Date.now()-started;try{rec.events=await page.locator('#playerStage video').evaluate(x=>x.__diag||[]);rec.final=await page.locator('#playerStage video').evaluate(x=>({time:x.currentTime,paused:x.paused,readyState:x.readyState,networkState:x.networkState,error:x.error?{code:x.error.code,message:x.error.message}:null,buffered:Array.from({length:x.buffered.length},(_,i)=>[x.buffered.start(i),x.buffered.end(i)]),seekable:Array.from({length:x.seekable.length},(_,i)=>[x.seekable.start(i),x.seekable.end(i)]),frames:x.getVideoPlaybackQuality?x.getVideoPlaybackQuality().totalVideoFrames:x.webkitDecodedFrameCount||null}))}catch{}}
 output.videos.push(rec);
}
try{
 for(const id of ids){const list=clips(id);if(!list.length){output.videos.push({id,failure:'No native clip in manifest'});continue}const clip=list[0];await probeRange(id,clip.video,'bytes=0-1023');await probeRange(id,clip.video,'bytes=-4096');await target(id,clip)}
 console.log(JSON.stringify(output));if(output.videos.some(x=>x.failure||!x.pastPlaybackTarget||x.programmaticSeek?.seeked&&!x.programmaticSeek.advancedAfter))process.exitCode=1;
}catch(e){console.log(JSON.stringify({...output,fatal:String(e).slice(0,400)}));process.exitCode=1}
finally{await page.close();await browser.close()}

