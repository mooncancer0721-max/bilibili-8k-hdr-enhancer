"""
续传版分块下载器：跳过已经下载过的块，用更多线程把 ETH 那点单连接限速摊薄。

为什么要"跳过已下载块"：ETH 每连接只有 40-50 KB/s，总带宽只能靠并发堆；
但上一次已经下了一部分（预分配文件里写过的块首尾必定非零），重下等于白等。

判据：块的**首尾各 4 KB** 都不是全零 → 认为这块下过。zip 里的图像数据不可能
连续 4 KB 全零，误判概率可以忽略；真误判了，最后 zipfile 会打不开，脚本会报错。
"""
import os
import sys
import threading
import time
import urllib.request

url = sys.argv[1]
out = sys.argv[2]
nthread = int(sys.argv[3])
chunk = int(sys.argv[4]) * 1024 * 1024

req = urllib.request.Request(url, method='HEAD')
with urllib.request.urlopen(req, timeout=30) as r:
    size = int(r.headers['Content-Length'])
print('size', size, flush=True)

n = (size + chunk - 1) // chunk
done = [0] * n
lock = threading.Lock()


def has_data(i):
    s = i * chunk
    e = min(size, s + chunk)
    with open(out, 'rb') as f:
        f.seek(s)
        head = f.read(min(4096, e - s))
        if not any(head):
            return False
        tail_at = max(s, e - 4096)
        f.seek(tail_at)
        tail = f.read(e - tail_at)
    return any(tail)


if os.path.exists(out) and os.path.getsize(out) == size:
    for i in range(n):
        if has_data(i):
            done[i] = 1
    print('续传：已有 %d/%d 块' % (sum(done), n), flush=True)
else:
    f = open(out, 'wb')
    f.truncate(size)
    f.close()

t0 = time.time()


def work(i):
    s = i * chunk
    e = min(size, s + chunk) - 1
    for _ in range(8):
        if done[i]:
            return
        try:
            rq = urllib.request.Request(url, headers={'Range': 'bytes=%d-%d' % (s, e)})
            with urllib.request.urlopen(rq, timeout=60) as r:
                data = r.read()
            if len(data) != e - s + 1:
                raise IOError('short %d' % len(data))
            with open(out, 'r+b') as g:
                g.seek(s)
                g.write(data)
            with lock:
                done[i] = 1
            return
        except Exception:
            time.sleep(1.0)
    print('chunk fail', i, flush=True)


idx = [i for i in range(n) if not done[i]]
pos = [0]


def worker():
    while True:
        with lock:
            if pos[0] >= len(idx):
                return
            i = idx[pos[0]]
            pos[0] += 1
        work(i)


ths = [threading.Thread(target=worker) for _ in range(nthread)]
for t in ths:
    t.start()
while any(t.is_alive() for t in ths):
    time.sleep(10)
    got = sum(done) * chunk / 1048576
    print('progress %.1f/%.1f MB  %.0f KB/s'
          % (min(got, size / 1048576), size / 1048576,
             sum(done) * chunk / max(1, time.time() - t0) / 1024), flush=True)
for t in ths:
    t.join()
print('done %d/%d' % (sum(done), n), flush=True)
