"""Index only verified H.264 MP4s; optionally import public references."""
import argparse, json, os, pathlib, shutil, subprocess, sys
p=argparse.ArgumentParser(); p.add_argument('--limit',type=int,default=1); p.add_argument('--index-only',action='store_true'); a=p.parse_args()
site=pathlib.Path('_site'); media=site/'media'; media.mkdir(parents=True,exist_ok=True); raw=pathlib.Path('.media-tmp'); raw.mkdir(exist_ok=True)
films=json.loads((site/'catalog.json').read_text(encoding='utf-8')); by_id={f['id']:f for f in films}; index={}
def valid_mp4(path):
 if not path.is_file() or path.stat().st_size<=10000: return False
 if not shutil.which('ffprobe'): raise RuntimeError('ffprobe is required to validate cached media')
 r=subprocess.run(['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=codec_name','-of','default=nw=1:nk=1',str(path)],capture_output=True,text=True)
 return r.returncode==0 and r.stdout.strip()=='h264'
# Rebuild from every cached file; never trust stale index entries.
for code,film in by_id.items():
 output=media/(code+'.mp4'); poster=media/(code+'.jpg')
 if valid_mp4(output): index[code]={'video':'./media/'+output.name,**({'poster':'./media/'+poster.name} if poster.is_file() else {})}
 elif output.exists(): output.unlink()
failures=[]; total=sum((media/(code+'.mp4')).stat().st_size for code in index)
if not a.index_only:
 for film in films[:max(1,min(63,a.limit))]:
  code=film['id']; output=media/(code+'.mp4'); poster=media/(code+'.jpg')
  if code in index: continue
  if total>=700*1024*1024: print('700 MiB media cap reached.'); break
  print('Importing:',code,flush=True)
  try:
   cmd=[sys.executable,'-m','yt_dlp','--impersonate','chrome','--no-playlist','--no-warnings','--no-progress','--socket-timeout','20','--retries','1','--extractor-retries','1','--write-thumbnail','--convert-thumbnails','jpg','--format','best[ext=mp4][height<=720]/best[ext=mp4]/best','-o',str(raw/(code+'.%(ext)s')),film['url']]
   res=subprocess.run(cmd,capture_output=True,text=True,timeout=100); candidates=[f for f in raw.glob(code+'.*') if f.suffix.lower() in ('.mp4','.webm','.mkv','.mov')]
   if res.returncode or not candidates: raise RuntimeError((res.stderr or 'No public video file returned')[-500:])
   staged=raw/(code+'-validated.mp4'); enc=subprocess.run(['ffmpeg','-nostdin','-v','error','-y','-i',str(candidates[0]),'-vf','scale=w=min(iw\\,720):h=min(ih\\,1280):force_original_aspect_ratio=decrease:force_divisible_by=2','-c:v','libx264','-preset','fast','-crf','26','-maxrate','3M','-bufsize','6M','-c:a','aac','-b:a','128k','-movflags','+faststart',str(staged)],capture_output=True,timeout=240)
   if enc.returncode or not valid_mp4(staged): raise RuntimeError('Native MP4 validation failed')
   shutil.move(staged,output); thumb=raw/(code+'.jpg')
   if thumb.is_file(): shutil.copyfile(thumb,poster)
   index[code]={'video':'./media/'+output.name,**({'poster':'./media/'+poster.name} if poster.is_file() else {})}; total+=output.stat().st_size
   print('Validated and staged:',code,output.stat().st_size,'bytes',flush=True)
  except Exception as e:
   failures.append({'id':code,'reason':str(e)[:500]}); output.unlink(missing_ok=True); index.pop(code,None); print('Unavailable:',code,str(e)[:300],flush=True)
   if len(failures)>=3: break
(site/'media-index.json').write_text(json.dumps(index,ensure_ascii=False),encoding='utf-8')
summary=f"## DEEPFOCUS media import\n\n- References in gallery: {len(films)}\n- Validated playable files in published index: {len(index)}\n- Import failures this run: {len(failures)}\n- This reports validated files only; it does not claim all references are playable.\n"
print(summary)
if os.getenv('GITHUB_STEP_SUMMARY'):
 with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as f:f.write(summary)
