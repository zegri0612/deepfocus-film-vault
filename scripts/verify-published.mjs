const base=process.env.SITE_URL;
if(!base)throw new Error('Deployment did not return a URL');
const page=await fetch(base+'?verify='+Date.now());
if(!page.ok||!(await page.text()).includes('DEEPFOCUS'))throw new Error('Published page check failed');
for(const path of ['app.js','style.css','catalog.js']){
  const response=await fetch(new URL(path,base));
  if(!response.ok)throw new Error('Published asset unavailable: '+path);
  await response.body?.cancel();
}
const response=await fetch(new URL('media-index.json?verify='+Date.now(),base));
if(!response.ok)throw new Error('Published media index unavailable');
const index=await response.json();
console.log('Verified published URL:',base);
console.log('Published native media count:',Object.keys(index).length);
const first=Object.values(index)[0];
if(first){
  const video=await fetch(new URL(first.video,base),{headers:{Range:'bytes=0-4095'}});
  if(!video.ok)throw new Error('Published MP4 is not reachable');
  const bytes=Buffer.from(await video.arrayBuffer());
  if(!bytes.subarray(0,64).includes(Buffer.from('ftyp')))throw new Error('Published media is not an MP4');
  console.log('Native MP4 HTTP verification: passed');
}
