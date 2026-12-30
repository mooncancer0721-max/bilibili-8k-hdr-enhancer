"""
训练流水线：等 DIV2K 下载完 → 解压 → 训练 → 导出权重与 fixture。

为什么要串成一条链：
  DIV2K_train_HR.zip 是预分配写的（文件大小一开始就是终值），"大小对了"完全
  不代表下完；能不能被 zipfile 打开才是唯一可靠的判据。这里就等这个信号，
  然后一路做到训练结束，避免人肉盯着。

用法：
  python dl/train/pipeline.py [--zip dl/data/DIV2K_train_HR.zip] [--iters 12000]
"""
import argparse
import os
import subprocess
import sys
import time
import zipfile


def zip_ready(path):
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
        return [n for n in names if n.lower().endswith('.png')]
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--zip', default='dl/data/DIV2K_train_HR.zip')
    ap.add_argument('--dir', default='dl/data/DIV2K_train_HR')
    ap.add_argument('--out', default='dl/weights')
    ap.add_argument('--iters', type=int, default=12000)
    ap.add_argument('--channels', type=int, default=8)
    ap.add_argument('--wait-minutes', type=int, default=240)
    args = ap.parse_args()

    zip_path = os.path.normpath(args.zip)
    total = os.path.getsize(zip_path) if os.path.exists(zip_path) else 0
    deadline = time.time() + args.wait_minutes * 60
    pngs = None
    while time.time() < deadline:
        pngs = zip_ready(zip_path)
        if pngs:
            break
        filled = 0
        try:
            with open(zip_path, 'rb') as f:
                step = max(1, total // 64)
                for off in range(0, total, step):
                    f.seek(off)
                    if any(f.read(min(step, 4096))):
                        filled += 1
        except OSError:
            pass
        print('等待下载… zip 未完成（约 %d%% 有数据）' % int(filled * 100 / 64), flush=True)
        time.sleep(30)

    if not pngs:
        print('超时：zip 仍未就绪，放弃', flush=True)
        return 1

    print('zip 就绪，共 %d 个 PNG' % len(pngs), flush=True)
    out_dir = os.path.normpath(args.dir)
    have = 0
    if os.path.isdir(out_dir):
        have = len([n for n in os.listdir(out_dir) if n.lower().endswith('.png')])
    if have < len(pngs):
        os.makedirs(out_dir, exist_ok=True)
        with zipfile.ZipFile(zip_path) as z:
            for i, name in enumerate(pngs):
                base = os.path.basename(name)
                dst = os.path.join(out_dir, base)
                if os.path.exists(dst):
                    continue
                with z.open(name) as src, open(dst, 'wb') as f:
                    while True:
                        buf = src.read(1 << 20)
                        if not buf:
                            break
                        f.write(buf)
                if (i + 1) % 100 == 0:
                    print('解压 %d/%d' % (i + 1, len(pngs)), flush=True)
    print('解压完成：%d 张' % len(os.listdir(out_dir)), flush=True)

    cmd = [sys.executable, os.path.join('dl', 'train', 'train_srnet.py'),
           '--data', out_dir, '--out', args.out,
           '--iters', str(args.iters), '--channels', str(args.channels)]
    print('训练：' + ' '.join(cmd), flush=True)
    rc = subprocess.call(cmd)
    print('训练结束 rc=%d' % rc, flush=True)
    return rc


if __name__ == '__main__':
    sys.exit(main())
