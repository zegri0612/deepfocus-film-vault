"""Index verified public MP4s and import requested references with bounded concurrency."""
import argparse, concurrent.futures, json, os, pathlib, shutil, subprocess, sys, threading, uuid
p=argparse.ArgumentParser(); p.add_argument('--limit',type=int,default=1); p.add_argument('--index-only',action='store_true'); a=p.parse_args()
site=pathlib.Path('_site'); media=site/'media'; media.mkdir(parents=True,exist_ok=True); raw=pathlib.Path('.media-tmp'); raw.mkdir(exist_ok=True)
films=json.loads((site/'catalog.json').read_text(encoding='utf-8')); by_id={f['id']:f for f in films}; index={}; lock=threading.Lock(); total=0; failures=[]

def valid_mp4(path, timeout=20):
 if not path.is_file() or path.stat().st_size<=10000: return False
 if not shutil.which('ffprobe'): raise RuntimeError('ffprobe is required to validate cached media')
 r=subprocess.run(['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=codec_name','-of','default=nw=1:nk=1',str(path)],capture_output=True,text=True,timeout=timeout)
 return r.returncode==0 and r.stdout.strip()=='h264'

# Rebuild from every cached file; never trust stale index entries.
for code in by_id:
 output=media/(code+'.mp4'); poster=media/(code+'.jpg')
 try:
  if valid_mp4(output):
   index[code]={'video':'./media/'+output.name,**({'poster':'./media/'+poster.name} if poster.is_file() else {})}; total+=output.stat().st_size
  elif output.exists(): output.unlink()
 except Exception as e:
  failures.append({'id':code,'reason':'Cached file validation failed: '+str(e)[:600]})

def import_one(film):
 global total
 code=film['id']; output=media/(code+'.mp4'); poster=media/(code+'.jpg'); token=uuid.uuid4().hex; prefix=raw/(code+'-'+token); staged=raw/(code+'-'+token+'-validated.mp4')
 try:
  cmd=[sys.executable,'-m','yt_dlp','--impersonate','chrome','--no-playlist','--no-warnings','--no-progress','--socket-timeout','12','--retries','1','--extractor-retries','1','--write-thumbnail','--convert-thumbnails','jpg','--format','best[ext=mp4][height<=720]/best[ext=mp4]/best','-o',str(prefix)+'.%(ext)s','https://www.instagram.com/reel/'+code+'/']
  res=subprocess.run(cmd,capture_output=True,text=True,timeout=75); candidates=[f for f in raw.glob(prefix.name+'.*') if f.suffix.lower() in ('.mp4','.webm','.mkv','.mov')]
  if res.returncode or not candidates: detail=res.stderr or res.stdout or 'No public video file returned'; lines=[line.strip() for line in detail.splitlines() if 'ERROR' in line.upper()]; raise RuntimeError((lines[0] if lines else detail.strip())[:700])
  enc=subprocess.run(['ffmpeg','-nostdin','-v','error','-threads','1','-y','-i',str(candidates[0]),'-vf','scale=w=min(iw\\,720):h=min(ih\\,1280):force_original_aspect_ratio=decrease:force_divisible_by=2','-c:v','libx264','-threads','2','-preset','veryfast','-pix_fmt','yuv420p','-crf','26','-maxrate','3M','-bufsize','6M','-c:a','aac','-b:a','128k','-movflags','+faststart',str(staged)],capture_output=True,timeout=300)
  if enc.returncode or not valid_mp4(staged): raise RuntimeError('Native MP4 validation failed')
  size=staged.stat().st_size
  with lock:
   if total+size>700*1024*1024: raise RuntimeError('700 MiB media cap reached')
   shutil.move(staged,output); total+=size
  thumb=raw/(prefix.name+'.jpg')
  if thumb.is_file(): shutil.copyfile(thumb,poster)
  record={'video':'./media/'+output.name,**({'poster':'./media/'+poster.name} if poster.is_file() else {})}
  print('Validated:',code,size,'bytes',flush=True)
  return code,record,None
 except Exception as e:
  output.unlink(missing_ok=True); detail=str(e)[:700]; print('Unavailable:',code,detail,flush=True); return code,None,detail
 finally:
  for temp in raw.glob(prefix.name+'.*'): temp.unlink(missing_ok=True)
  staged.unlink(missing_ok=True)

if not a.index_only:
 pending=[f for f in films[:max(1,min(63,a.limit))] if f['id'] not in index]
 with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
  futures=[pool.submit(import_one,film) for film in pending]
  for future in concurrent.futures.as_completed(futures):
   code,record,error=future.result()
   if record: index[code]=record
   elif error: failures.append({'id':code,'reason':error})

(site/'media-index.json').write_text(json.dumps(index,ensure_ascii=False),encoding='utf-8')
if not a.index_only:
 failure_map={x['id']:x['reason'] for x in failures}
 missing=[{'id':f['id'],'reason':failure_map.get(f['id'],'No validated media file')} for f in films if f['id'] not in index]
 (site/'import-report.json').write_text(json.dumps({'ready_count':len(index),'missing':missing},ensure_ascii=False,indent=2),encoding='utf-8')
if not a.index_only:
 failure_map={x['id']:x['reason'] for x in failures}
 missing=[{'id':f['id'],'reason':failure_map.get(f['id'],'No validated media file')} for f in films if f['id'] not in index]
 (site/'import-report.json').write_text(json.dumps({'ready_count':len(index),'missing':missing},ensure_ascii=False,indent=2),encoding='utf-8')
summary=f"## DEEPFOCUS media import\n\n- References in gallery: {len(films)}\n- Validated playable files in published index: {len(index)}\n- Import failures this run: {len(failures)}\n- This reports validated files only; it does not claim all references are playable.\n"
print(summary)
if os.getenv('GITHUB_STEP_SUMMARY'):
 with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as f:f.write(summary)



