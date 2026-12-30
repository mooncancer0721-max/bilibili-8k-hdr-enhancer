import os, sys, threading, urllib.request, time
url, out, nthread, chunk = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])*1024*1024
req = urllib.request.Request(url, method='HEAD')
with urllib.request.urlopen(req, timeout=30) as r:
    size = int(r.headers['Content-Length'])
print('size', size, flush=True)
n = (size + chunk - 1)//chunk
done = [0]*n
lock = threading.Lock()
f = open(out, 'wb'); f.truncate(size); f.close()
t0 = time.time()
def work(i):
    s = i*chunk; e = min(size, s+chunk)-1
    for attempt in range(6):
        try:
            rq = urllib.request.Request(url, headers={'Range': 'bytes=%d-%d' % (s, e)})
            with urllib.request.urlopen(rq, timeout=60) as r:
                data = r.read()
            assert len(data) == e-s+1, len(data)
            with open(out, 'r+b') as g:
                g.seek(s); g.write(data)
            with lock:
                done[i] = 1
            return
        except Exception as ex:
            time.sleep(1.5)
    print('chunk fail', i, flush=True)
idx = list(range(n)); pos = [0]
def worker():
    while True:
        with lock:
            if pos[0] >= len(idx): return
            i = idx[pos[0]]; pos[0] += 1
        work(i)
ths = [threading.Thread(target=worker) for _ in range(nthread)]
[t.start() for t in ths]
while any(t.is_alive() for t in ths):
    time.sleep(5)
    got = sum(done)*chunk/1048576
    print('progress %.1f/%.1f MB  %.0f KB/s' % (min(got, size/1048576), size/1048576, (sum(done)*chunk)/max(1,time.time()-t0)/1024), flush=True)
[t.join() for t in ths]
print('done', sum(done), '/', n, flush=True)
