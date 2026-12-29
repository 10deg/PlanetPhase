"""Compare a local snapshot of the deployed site with the current Pages build."""
import argparse
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta
import gzip
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from statistics import median
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock, Thread
import time
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright
from package import PAGES_VERSION
from verify import DATE, PACK, ROOT, choose, overview, wait_map


class Site:
    """All connections share a single byte budget. Simulate text compression on Pages."""
    def __init__(self, folder, rate):
        self.files = {p.name:p.read_bytes() for p in folder.iterdir()
                      if p.is_file() and p.suffix in ('.html','.js','.bin','.png','.webmanifest')}
        self.rate = rate * 1048576
        self.scheduled = 0
        self.lock = Lock()
        self.requests = []
        self.fail = set()
        self.sent = 0

    def limit(self, size):
        if self.rate:
            with self.lock:
                # Carry timer oversleep forward so one large response and
                # several concurrent short responses see the same bandwidth.
                now = time.perf_counter()
                self.scheduled = max(now-0.025,self.scheduled or now) + size/self.rate
                delay = self.scheduled - time.perf_counter()
            time.sleep(max(0,delay))
        with self.lock:
            self.sent += size


@contextmanager
def host(site):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = urlsplit(self.path).path
            if not path.startswith('/PlanetPhase/'):
                self.send_error(404)
                return
            name = path.removeprefix('/PlanetPhase/') or 'index.html'
            site.requests.append(name)
            if name not in site.files or name in site.fail:
                self.send_error(503 if name in site.fail else 404)
                return
            content = site.files[name]
            mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript',
                    '.webmanifest':'application/manifest+json','.png':'image/png'}.get(Path(name).suffix)
            self.send_response(200)
            self.send_header('Cache-Control','max-age=600')
            self.send_header('Content-Type',mime or 'application/octet-stream')
            if mime and mime!='image/png':
                content = gzip.compress(content,6,mtime=0)
                self.send_header('Content-Encoding','gzip')
            self.send_header('Content-Length',str(len(content)))
            self.end_headers()
            try:
                for offset in range(0,len(content),32768):
                    block=content[offset:offset+32768]
                    site.limit(len(block))
                    self.wfile.write(block)
            except (ConnectionResetError,BrokenPipeError):
                pass

        def log_message(self,*args):
            pass

    with ThreadingHTTPServer(('127.0.0.1',0),Handler) as http:
        thread = Thread(target=http.serve_forever,daemon=True)
        thread.start()
        try:
            yield 'http://127.0.0.1:%d/PlanetPhase/'%http.server_port
        finally:
            http.shutdown()
            thread.join()


# Mark the same UI conditions on both releases. No changes to application code.
CLOCK = """() => {
  window.sample={messages:[]};
  const observer=new MutationObserver(()=>{
    const label=document.getElementById('pp-loading');
    const bg=document.getElementById('pp-cache');
    const message=label && !label.hidden ? label.textContent : bg && !bg.hidden ? bg.title : '';
    if(message && sample.messages.at(-1)!==message) sample.messages.push(message);
    if(!label?.hidden || !window.PlanetMap) return;
    const t=Math.round(performance.now());
    sample.ui ||= t;
    if(document.querySelectorAll('.phase-card:not([aria-busy]) .phase-map[href]').length===(PlanetMap.moon.enabled?4:3)
       && document.querySelectorAll('.phase-percent').length===4
       && [...document.querySelectorAll('.phase-percent')].every(e=>e.textContent.endsWith('%'))) sample.four ||= t;
    if(document.getElementById('map-version').title==='基础数据已缓存，可离线打开') sample.offline ||= t;
    if(sample.four && sample.offline) observer.disconnect();
  });
  observer.observe(document,{childList:true,attributes:true,subtree:true,characterData:true});
}"""


def open_tab(pw,profile,offline=False):
    ctx = pw.chromium.launch_persistent_context(profile,headless=True,offline=offline,
        args=['--enable-unsafe-swiftshader'],viewport={'width':1600,'height':820})
    ctx.add_init_script('('+CLOCK+')()')
    p=ctx.new_page()
    p.on('pageerror',lambda e: print('Page error',e,flush=True))
    p.set_default_timeout(90000)
    return ctx,p


def measure(p,moon,version=PAGES_VERSION):
    overview(p,moon,version)
    p.wait_for_function('!!sample.four')
    return p.evaluate('[sample.ui,sample.four]')


def visit(p,url,moon=False,version=PAGES_VERSION):
    response=p.goto(url+DATE,wait_until='domcontentloaded')
    if not p.evaluate('navigator.onLine'):
        assert response.from_service_worker
    return measure(p,moon,version)


def ready(p):
    p.wait_for_function('!!sample.offline')
    return p.evaluate('sample.offline')


def sky_and_maps(p):
    times=['1976-12-27T00:00:00Z','2076-12-27T23:59:59Z','2026-12-17T10:00:00Z']
    for year in range(1980,2080,5):
        for shift in (-1,0,1):
            dt=datetime(year,1,1)+timedelta(seconds=shift)
            times.append(dt.isoformat()+'Z')
    # Include both sides of midnight when the represented local year differs from UTC.
    times.extend(['2030-01-01T00:00:01&tz=14','2029-12-31T23:59:59&tz=-12'])
    return p.workers[0].evaluate("""async times=>{
      const out={};
      const endpoints=['/api/sky',...['moon','mercury','venus','mars'].map(k=>'/api/map/'+k+'/ephemeris')];
      for (const t of times) for(const name of endpoints){
        const path=name+'?when='+t+'&lat=39.9&lon=116.4&height=52'+(name==='/api/sky'?'':'&events=1');
        const r=typeof getResource==='function'?await getResource(path):api('get',path);
        if(r.status!==200) throw Error(path+' '+new TextDecoder().decode(r.bytes));
        out[path]=JSON.parse(new TextDecoder().decode(r.bytes));
      }
      return out;
    }""",times)


def run(pw,folder,rate,label):
    site=Site(folder,rate)
    optimized = label=='test'
    version = PAGES_VERSION if optimized else label
    with host(site) as url, TemporaryDirectory() as profile:
        ctx,p=open_tab(pw,profile)
        first=visit(p,url,version=version)
        before=site.sent
        cached=ready(p)
        print(label,'first UI, four, offline (ms)',*first,cached,'received MiB',
              round(before/2**20,2),round(site.sent/2**20,2),flush=True)
        if optimized:
            msg=p.evaluate('sample.messages')
            print('Progress updates',len(msg),msg[:2],msg[-2:],flush=True)
            assert any('下载相位数据' in m for m in msg)
            assert any('正在缓存地图和星历' in m for m in msg)
            assert all(Counter(site.requests)[k]==1 for k in site.files if k.endswith('.bin'))
        assert not any(k.endswith('.zip') for k in site.requests)
        site.rate=0
        p.reload(wait_until='domcontentloaded')
        print(label,'online reload',measure(p,False,version),flush=True)
        ctx.close()
        for lunar in [False,True]:
            runs=[]
            for i in range(3):
                ctx,p=open_tab(pw,profile,True)
                runs.append(visit(p,url,lunar,version))
                if i==0 and not lunar:
                    p.wait_for_timeout(450)
                    shots=[sha256(e.screenshot()).hexdigest() for e in p.locator('.phase-disc canvas').all()]
                    assert len(shots)==4
                    reports=sky_and_maps(p)
                    print(label,len(reports),'ephemeris and sky reports',flush=True)
                if i==2 and not lunar:
                    p.click('#moon-entry')
                    with p.expect_navigation(wait_until='domcontentloaded'):
                        choose(p,'#pp-import',PACK)
                    overview(p,True,version)
                if lunar:
                    if optimized: assert not p.workers[0].evaluate('loadedMoon')
                    start=time.perf_counter()
                    p.click('#moon-entry')
                    wait_map(p,'moon',version)
                    p.wait_for_function('PlanetMap.state.elevation.dem?.width===4096 && PlanetMap.state.features.length===10612')
                    runs[-1].append(round(1000*(time.perf_counter()-start)))
                    if optimized: assert p.workers[0].evaluate('loadedMoon')
                ctx.close()
            print(label,'moon' if lunar else 'basic','offline restart ms',runs,
                  'median',list(map(median,zip(*runs))),flush=True)
    return reports,shots


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--rate',type=float,default=1.5,help='shared MiB/s, 0 for unrestricted')
    parser.add_argument('--baseline',type=Path)
    parser.add_argument('--current',type=Path,default=ROOT/'dist/PlanetPhase-Pages')
    args=parser.parse_args()
    with sync_playwright() as pw, TemporaryDirectory() as temp:
        if args.baseline is None:
            # Pin the last monolithic deployment even after gh-pages advances.
            ref = '9dc9856f9b9ba9897d7cdc3c81e025395035c614'
            args.baseline = Path(temp)
            git = ['git','-C',str(ROOT)]
            for name in subprocess.check_output(git+['ls-tree','--name-only',ref],text=True).splitlines():
                if name.endswith(('.html','.js','.bin','.png','.webmanifest')):
                    (args.baseline/name).write_bytes(subprocess.check_output(git+['show',ref+':'+name]))
        old,original=run(pw,args.baseline,args.rate,'1.1.1')
        new,actual=run(pw,args.current,args.rate,'test')
        differences=[k for k in old if old[k]!=new[k]]
        for key in differences[:2]:
            print(key,[field for field in old[key] if old[key][field]!=new[key].get(field)])
        print('Different reports:',len(differences),'different phase discs:',
              sum(a!=b for a,b in zip(original,actual)),flush=True)
        assert not differences and original==actual
