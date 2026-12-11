const base=process.env.SITE_URL;
if(!base)throw new Error('Deployment did not return a URL');
const page=await fetch(base+'?verify='+Date.now());
if(!page.ok||!(await page.text()).includes('DEEPFOCUS'))throw new Error('Published page check failed');
for(const path of ['app.js','style.css','catalog.js','comments.js','comments-config.js']){
  const response=await fetch(new URL(path,base));
  if(!response.ok)throw new Error('Published asset unavailable: '+path);
  await response.body?.cancel();
}
const response=await fetch(new URL('media-index.json?verify='+Date.now(),base));
if(!response.ok)throw new Error('Published media index unavailable');
const index=await response.json();
const ids=Object.keys(index);
if(ids.length<61)throw new Error('Expected at least 61 playable references; found '+ids.length);
const clipList=entry=>entry.clips?.length?entry.clips:[{video:entry.video}];
const totalClips=ids.reduce((sum,id)=>sum+clipList(index[id]).length,0);
console.log('Verified published URL:',base);
console.log('Native playable references:',ids.length);
console.log('Native MP4 clip files:',totalClips);
const targets=['DgJKVS_I1pA','DgdkHSQkkhi'];
for(const id of targets){
  const entry=index[id];
  if(!entry)throw new Error('Carousel reference missing from media index: '+id);
  const clips=clipList(entry);
  for(const [i,clip] of clips.entries()){
    const video=await fetch(new URL(clip.video,base),{headers:{Range:'bytes=0-4095'}});
    if(!video.ok)throw new Error('Carousel MP4 unavailable: '+id+' clip '+(i+1));
    const bytes=Buffer.from(await video.arrayBuffer());
    if(!bytes.subarray(0,64).includes(Buffer.from('ftyp')))throw new Error('Carousel clip is not an MP4: '+id+' clip '+(i+1));
  }
  console.log('Carousel MP4 HTTP verification passed:',id,clips.length,'clips');
}
const first=ids.map(id=>({id,clip:clipList(index[id])[0]}))[0];
if(first&&!targets.includes(first.id)){
 const video=await fetch(new URL(first.clip.video,base),{headers:{Range:'bytes=0-4095'}});
 if(!video.ok)throw new Error('Published MP4 is not reachable');
 const bytes=Buffer.from(await video.arrayBuffer());
 if(!bytes.subarray(0,64).includes(Buffer.from('ftyp')))throw new Error('Published media is not an MP4');
 console.log('First native MP4 HTTP verification passed:',first.id);
}
