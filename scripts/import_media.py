"""Index verified public MP4s and import requested Instagram post/carousel clips."""
import argparse, concurrent.futures, json, os, pathlib, shutil, subprocess, sys, threading, uuid
p=argparse.ArgumentParser(); p.add_argument('--limit',type=int,default=1); p.add_argument('--index-only',action='store_true'); a=p.parse_args()
site=pathlib.Path('_site'); media=site/'media'; media.mkdir(parents=True,exist_ok=True); raw=pathlib.Path('.media-tmp'); raw.mkdir(exist_ok=True)
films=json.loads((site/'catalog.json').read_text(encoding='utf-8')); by_id={f['id']:f for f in films}; index={}; lock=threading.Lock(); total=0; failures=[]
def valid_mp4(path,timeout=20):
 if not path.is_file() or path.stat().st_size<=10000:return False
 if not shutil.which('ffprobe'):raise RuntimeError('ffprobe is required to validate cached media')
 r=subprocess.run(['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=codec_name','-of','default=nw=1:nk=1',str(path)],capture_output=True,text=True,timeout=timeout)
 return r.returncode==0 and r.stdout.strip()=='h264'
def clip_files(code):return sorted(media.glob(code+'-part-*.mp4'))
def add_index(code,film):
 main=media/(code+'.mp4')
 if not valid_mp4(main):
  if main.exists():main.unlink()
  return False
 clips=[main]
 for path in clip_files(code):
  if valid_mp4(path):clips.append(path)
  else:path.unlink(missing_ok=True)
 poster=media/(code+'.jpg'); entry={'video':'./media/'+main.name,**({'poster':'./media/'+poster.name} if poster.is_file() else {})}
 if len(clips)>1:entry['clips']=[{'video':'./media/'+p.name} for p in clips]
 index[code]=entry;return True

for code,film in by_id.items():
 try:
  if add_index(code,film):
   total+=(media/(code+'.mp4')).stat().st_size+sum(p.stat().st_size for p in clip_files(code))
 except Exception as e:failures.append({'id':code,'reason':'Cached file validation failed: '+str(e)[:600]})

def import_one(film):
 global total
 code=film['id']; main=media/(code+'.mp4'); poster=media/(code+'.jpg'); token=uuid.uuid4().hex; prefix=raw/(code+'-'+token)
 try:
  cmd=[sys.executable,'-m','yt_dlp','--impersonate','chrome','--no-warnings','--no-progress','--socket-timeout','12','--retries','1','--extractor-retries','1','--ignore-errors','--ignore-no-formats-error','--write-thumbnail','--convert-thumbnails','jpg','--format','best[ext=mp4][height<=720]/best[ext=mp4]/best','-o',str(prefix)+'.%(playlist_index)03d.%(ext)s','https://www.instagram.com/p/'+code+'/']
  res=subprocess.run(cmd,capture_output=True,text=True,timeout=75); candidates=sorted(f for f in raw.glob(prefix.name+'.*') if f.suffix.lower() in ('.mp4','.webm','.mkv','.mov'))
  if not candidates: 
   detail=res.stderr or res.stdout or 'No public video file returned'; lines=[line.strip() for line in detail.splitlines() if 'ERROR' in line.upper()]; raise RuntimeError((lines[0] if lines else detail.strip())[:700])
  sources=[]
  for n,source in enumerate(candidates,1):
   staged=raw/(code+'-'+token+f'-{n:03d}-validated.mp4')
   enc=subprocess.run(['ffmpeg','-nostdin','-v','error','-threads','1','-y','-i',str(source),'-vf','scale=w=min(iw\\,720):h=min(ih\\,1280):force_original_aspect_ratio=decrease:force_divisible_by=2','-c:v','libx264','-threads','2','-preset','veryfast','-pix_fmt','yuv420p','-crf','26','-maxrate','3M','-bufsize','6M','-c:a','aac','-b:a','128k','-movflags','+faststart',str(staged)],capture_output=True,timeout=300)
   if enc.returncode or not valid_mp4(staged):staged.unlink(missing_ok=True);continue
   sources.append((source,staged))
  if not sources:raise RuntimeError('No carousel clip passed native H.264 MP4 validation')
  finalpaths=[main]+[media/(code+f'-part-{i:03d}.mp4') for i in range(2,len(sources)+1)]
  copied=[]
  with lock:
   size=sum(staged.stat().st_size for _,staged in sources)
   if total+size>700*1024*1024:raise RuntimeError('700 MiB media cap reached')
   for (_,staged),dest in zip(sources,finalpaths):shutil.move(staged,dest);copied.append(dest)
   total+=size
  thumb=sources[0][0].with_suffix('.jpg')
  if thumb.is_file():shutil.copyfile(thumb,poster)
  record={'video':'./media/'+main.name,**({'poster':'./media/'+poster.name} if poster.is_file() else {})}
  if len(copied)>1:record['clips']=[{'video':'./media/'+p.name} for p in copied]
  print('Validated:',code,len(copied),'clip(s)',sum(x.stat().st_size for x in copied),'bytes',flush=True)
  return code,record,None
 except Exception as e:
  print('Unavailable:',code,str(e)[:700],flush=True);return code,None,str(e)[:700]
 finally:
  for temp in raw.glob(prefix.name+'.*'):temp.unlink(missing_ok=True)
  for temp in raw.glob(code+'-'+token+'-*-validated.mp4'):temp.unlink(missing_ok=True)

if not a.index_only:
 pending=[f for f in films[:max(1,min(len(films),a.limit))] if f['id'] not in index]
 with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
  for future in concurrent.futures.as_completed([pool.submit(import_one,f) for f in pending]):
   code,record,error=future.result()
   if record:index[code]=record
   elif error:failures.append({'id':code,'reason':error})
(site/'media-index.json').write_text(json.dumps(index,ensure_ascii=False),encoding='utf-8')
if not a.index_only:
 failure_map={x['id']:x['reason'] for x in failures}; missing=[{'id':f['id'],'reason':failure_map.get(f['id'],'No validated media file')} for f in films if f['id'] not in index]
 (site/'import-report.json').write_text(json.dumps({'ready_count':len(index),'missing':missing},ensure_ascii=False,indent=2),encoding='utf-8')
summary=f"## DEEPFOCUS media import\n\n- References: {len(films)}\n- Validated playable posts: {len(index)}\n- Import failures this run: {len(failures)}\n- Carousel clips remain separate files and play on this site.\n"
print(summary)
if os.getenv('GITHUB_STEP_SUMMARY'):
 with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as f:f.write(summary)

