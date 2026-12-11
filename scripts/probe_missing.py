"""Probe public metadata only; never prints media URLs or uses account cookies."""
import concurrent.futures
import json
import subprocess
import sys

IDS = ('De2GQjvSTC_', 'DgJKVS_I1pA', 'DgdkHSQkkhi')

def video_info(value):
    found = []
    def walk(node):
        if not isinstance(node, dict):
            return
        formats = node.get('formats') or []
        video = [f for f in formats if isinstance(f, dict) and f.get('vcodec') not in (None, 'none')]
        if video:
            found.append({
                'index': len(found),
                'id': node.get('id'),
                'type': node.get('_type') or node.get('extractor_key') or node.get('extractor'),
                'video_format_count': len(video),
                'extensions': sorted({f.get('ext') for f in video if f.get('ext')}),
            })
        entries = node.get('entries')
        if isinstance(entries, list):
            for entry in entries:
                walk(entry)
    walk(value)
    return found

def probe(code):
    url = f'https://www.instagram.com/p/{code}/'
    command = [sys.executable, '-m', 'yt_dlp', '--ignore-errors', '--ignore-no-formats-error',
               '--skip-download', '-J', '--no-warnings', '--impersonate', 'chrome',
               '--socket-timeout', '10', '--retries', '0', '--extractor-retries', '0', url]
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=50)
        if result.stdout.strip():
            try:
                info = json.loads(result.stdout)
                formats = video_info(info)
                return {'reference': code, 'parent_type': info.get('_type') or info.get('extractor_key') or info.get('extractor'), 'entries': formats, 'video_format_count': sum(x['video_format_count'] for x in formats)}
            except json.JSONDecodeError:
                pass
        message = next((line.strip() for line in (result.stderr or result.stdout).splitlines() if line.strip()), 'No metadata returned')
        return {'reference': code, 'error': message[:500]}
    except Exception as exc:
        return {'reference': code, 'error': str(exc).splitlines()[0][:500]}

with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
    for result in pool.map(probe, IDS):
        print(json.dumps(result, ensure_ascii=False, separators=(',', ':')))
