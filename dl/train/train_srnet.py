"""训练逐帧 2x 超分/降噪网络，并导出浏览器能直接吃的形式。

用法（在本目录的父目录，也就是插件根目录下）：

    python dl/train/train_srnet.py --data dl/data/DIV2K_train_HR --out dl/weights --iters 12000

产出三样东西：
  dl/weights/sr2x.bin   权重（float16，按层顺序紧排，布局见 export_weights）
  dl/weights/sr2x.json  层结构 / 偏移 / 训练信息（浏览器读它再决定怎么灌纹理）
  dl/tests/fixture.json 一对输入输出，给 JS 参考实现做数值对齐（tests/dl-test.js 用）

退化模型就是"B站实况"的近似：2x 下采样会丢高频，码率压缩会带来块效应和高斯噪声，
所以训练对是 bicubic(LR) -> HR，而 LR 是 HR 经过下采样 + 模糊 + 噪声 + 网格量化得到的。
"""

import argparse
import json
import math
import os
import random
import time
import zipfile

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader
from PIL import Image

from srnet import SRNet, count_params

Image.MAX_IMAGE_PIXELS = None


# ---------------------------------------------------------------- 数据

def list_images(root):
    """root 可以是解压后的目录，也可以是 zip（DIV2K 官方发布的就是 zip）。"""
    if os.path.isdir(root):
        out = []
        for dirpath, _dirs, files in os.walk(root):
            for fn in files:
                if fn.lower().endswith(('.png', '.jpg', '.jpeg', '.webp')):
                    out.append(os.path.join(dirpath, fn))
        return sorted(out)
    if zipfile.is_zipfile(root):
        z = zipfile.ZipFile(root)
        return ['zip:' + n for n in z.namelist() if n.lower().endswith(('.png', '.jpg', '.jpeg'))]
    raise FileNotFoundError(root)


class PatchDataset(Dataset):
    """每次随机裁一块 HR patch，再退化出 LR。

    退化链（顺序有意）：先模糊再下采样，模拟镜头/编码前的高频损失；下采样之后再叠
    噪声和块效应，因为压缩噪声是在低分辨率码流里产生的，放大后才是现实的样子。
    """

    def __init__(self, files, patch=96, iters=None, seed=1234):
        self.files = files
        self.patch = patch
        self.iters = iters if iters else len(files)
        self.rng = random.Random(seed)

    def __len__(self):
        return self.iters

    def _load(self, path):
        if path.startswith('zip:'):
            raise RuntimeError('zip 路径需要先解压：python -c "import zipfile;zipfile.ZipFile(...).extractall()"')
        img = Image.open(path).convert('RGB')
        # DIV2K 是 2040x1356 这个量级，随机裁不需要整张解码后的 float 常驻
        return img

    def degrade(self, hr):
        """hr: HxWx3 float32 [0,1] -> lr_upsampled, hr (同尺寸)"""
        t = torch.from_numpy(hr).permute(2, 0, 1).unsqueeze(0)  # 1,3,H,W
        h, w = t.shape[-2:]
        lr = F.interpolate(t, size=(h // 2, w // 2), mode='bicubic', align_corners=False, antialias=True)

        # 1) 轻微模糊（模拟镜头/编解码前的高频损失）
        if self.rng.random() < 0.7:
            k = self.rng.choice([3, 5])
            sigma = self.rng.uniform(0.4, 1.1)
            lr = gaussian_blur(lr, k, sigma)

        # 2) 块效应：8x8 网格上做一次"码率不够"的量化（真实编码器的块边界近似）
        if self.rng.random() < 0.6:
            step = self.rng.choice([1 / 255 * 6, 1 / 255 * 10, 1 / 255 * 16])
            lr = torch.round(lr / step) * step
            # 块边界处留一点不连续，逼网络学去块
            bs = 8
            noise = torch.randn(1, 3, 1, max(1, lr.shape[-1] // bs)) * 0.01
            noise = F.interpolate(noise, size=lr.shape[-2:], mode='nearest')
            lr = lr + noise * (self.rng.random() < 0.5)

        # 3) 高斯噪声（暗部最明显）
        sigma_n = self.rng.uniform(0.0, 0.035)
        if sigma_n > 0:
            lr = lr + torch.randn_like(lr) * sigma_n

        lr = lr.clamp(0, 1)
        lr_up = F.interpolate(lr, size=(h, w), mode='bicubic', align_corners=False)
        return lr_up.clamp(0, 1), t

    def __getitem__(self, i):
        path = self.files[self.rng.randrange(len(self.files))]
        img = self._load(path)
        p = self.patch
        W, H = img.size
        if W < p or H < p:
            img = img.resize((max(p, W), max(p, H)), Image.BICUBIC)
            W, H = img.size
        x = self.rng.randrange(0, W - p + 1)
        y = self.rng.randrange(0, H - p + 1)
        # 随机 90 度旋转 + 翻转，等于是 8 倍数据量
        crop = img.crop((x, y, x + p, y + p))
        if self.rng.random() < 0.5:
            crop = crop.transpose(Image.FLIP_LEFT_RIGHT)
        if self.rng.random() < 0.5:
            crop = crop.transpose(Image.FLIP_TOP_BOTTOM)
        r = self.rng.randrange(4)
        if r:
            crop = crop.rotate(90 * r)
        hr = np.asarray(crop, dtype=np.float32) / 255.0
        lr_up, hr_t = self.degrade(hr)
        return lr_up.squeeze(0), hr_t.squeeze(0)


def gaussian_blur(t, k, sigma):
    ax = torch.arange(k, dtype=t.dtype) - (k - 1) / 2
    g = torch.exp(-(ax ** 2) / (2 * sigma * sigma))
    g = g / g.sum()
    t = F.conv2d(t, g.view(1, 1, 1, k).repeat(3, 1, 1, 1), padding=(0, k // 2), groups=3)
    t = F.conv2d(t, g.view(1, 1, k, 1).repeat(3, 1, 1, 1), padding=(k // 2, 0), groups=3)
    return t


# ---------------------------------------------------------------- 指标

def psnr(a, b):
    mse = torch.mean((a - b) ** 2).item()
    if mse <= 1e-12:
        return 99.0
    return 10 * math.log10(1.0 / mse)


def luma(t):
    return 0.299 * t[:, 0:1] + 0.587 * t[:, 1:2] + 0.114 * t[:, 2:3]


def edge_l1(a, b):
    ka = a[:, :, 1:, :] - a[:, :, :-1, :]
    kb = b[:, :, 1:, :] - b[:, :, :-1, :]
    return F.l1_loss(ka, kb)


def loss_fn(pred, target):
    # 亮度是主要观感，权重 1；色度给 0.35（色度错了最刺眼，但不必过度优化）
    yl = F.l1_loss(luma(pred), luma(target))
    cl = F.l1_loss(pred, target) - yl
    return yl + 0.35 * cl + 0.1 * edge_l1(pred, target)


# ---------------------------------------------------------------- 导出

def export_weights(model, path_bin, path_json, meta):
    """按着色器的读取布局导出。

    每个卷积层的权重纹理宽 in_ch*9、高 ceil(out_ch/4)，一个 texel 用 RGBA 装
    4 个**输出通道**在同一个 (in, ky, kx) 上的权重：

        texel(x, y).rgba = [w[4y+0, in, ky, kx], w[4y+1, ...], ...]
        x = in * 9 + ky * 3 + kx

    这样着色器算一个输出 texel 时，9 个 tap × in_ch 次采样都是连续行，缓存友好；
    out_ch 不是 4 的倍数时补 0（当前是 8 和 3，3 那一层最后一个通道补零）。
    """
    layers = []
    blob = bytearray()
    with torch.no_grad():
        for conv, cin, cout, relu in model.layers():
            w = conv.weight.detach().float()  # [cout, cin, 3, 3]
            b = conv.bias.detach().float()    # [cout]
            wh = (cout + 3) // 4
            ww = cin * 9
            wt = torch.zeros(wh, ww, 4, dtype=torch.float32)
            for o in range(cout):
                oy, oc = divmod(o, 4)
                for i in range(cin):
                    for ky in range(3):
                        for kx in range(3):
                            wt[oy, i * 9 + ky * 3 + kx, oc] = w[o, i, ky, kx]
            bt = torch.zeros(1, wh, 4, dtype=torch.float32)
            for o in range(cout):
                _, oc = divmod(o, 4)
                bt[0, o // 4, oc] = b[o]

            wb = wt.numpy().astype(np.float16).tobytes()
            bb = bt.numpy().astype(np.float16).tobytes()
            layers.append({
                'in': cin, 'out': cout, 'k': 3, 'relu': bool(relu),
                'w': [ww, wh], 'b': [wh, 1],
                'wOffset': len(blob), 'wBytes': len(wb),
                'bOffset': len(blob) + len(wb), 'bBytes': len(bb),
            })
            blob += wb + bb

    with open(path_bin, 'wb') as f:
        f.write(blob)
    doc = {
        'version': 1,
        'name': 'sr2x',
        'scale': 2,
        'channels': model.channels,
        'dtype': 'float16',
        'bytes': len(blob),
        'layers': layers,
        'trainedOn': meta.get('trainedOn'),
        'psnr': meta.get('psnr'),
        'note': '残差网络：输出 = bicubic(x) + conv 结果，只有 3x3 卷积 + ReLU',
    }
    with open(path_json, 'w', encoding='utf-8') as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)
    return doc


def dump_fixture(model, dataset, path, patch=32):
    """给 JS 参考实现留一对数值：输入是已经 bicubic 上采样过的图，JS 只跑卷积。"""
    model.eval()
    with torch.no_grad():
        lr_up, hr = dataset[0]
        dev = next(model.parameters()).device   # 模型在 cuda 上时输入也必须搬过去
        x = lr_up.unsqueeze(0)[:, :, :patch, :patch].to(dev)
        y, d = model(x)
        y, d = y.cpu(), d.cpu()
        x = x.cpu()
        fixture = {
            'patch': patch,
            'input': x[0].numpy().astype(np.float32).tolist(),
            'output': y[0].numpy().astype(np.float32).tolist(),
            'residual': d[0].numpy().astype(np.float32).tolist(),
            'tolerance': 2e-3,
        }
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(fixture, f)
    return fixture


# ---------------------------------------------------------------- 主流程

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True, help='DIV2K_train_HR 目录')
    ap.add_argument('--out', default='dl/weights')
    ap.add_argument('--channels', type=int, default=8)
    ap.add_argument('--patch', type=int, default=96)
    ap.add_argument('--batch', type=int, default=16)
    ap.add_argument('--iters', type=int, default=12000)
    ap.add_argument('--lr', type=float, default=2e-4)
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--val-every', type=int, default=1000)
    ap.add_argument('--seed', type=int, default=1234)
    ap.add_argument('--resume', default=None)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    random.seed(args.seed)
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    os.makedirs(args.out, exist_ok=True)
    os.makedirs(os.path.join(os.path.dirname(args.out) or '.', 'tests'), exist_ok=True)

    files = list_images(args.data)
    if not files:
        raise SystemExit('没找到图片：' + args.data)
    val_n = max(1, len(files) // 40)
    val_files, train_files = files[-val_n:], files[:-val_n]
    print('训练图 %d 张，验证图 %d 张，patch %d，channels %d，device %s'
          % (len(train_files), len(val_files), args.patch, args.channels, device))

    ds = PatchDataset(train_files, patch=args.patch, iters=args.iters * 4, seed=args.seed)
    dl = DataLoader(ds, batch_size=args.batch, shuffle=False, num_workers=args.workers,
                    drop_last=True, persistent_workers=(args.workers > 0))
    vds = PatchDataset(val_files, patch=args.patch, iters=16, seed=args.seed + 7)

    model = SRNet(args.channels).to(device)
    if args.resume and os.path.exists(args.resume):
        model.load_state_dict(torch.load(args.resume, map_location=device))
        print('已加载', args.resume)
    print('参数量 %d' % count_params(model))

    opt = torch.optim.Adam(model.parameters(), lr=args.lr, betas=(0.9, 0.99))
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.iters, eta_min=args.lr * 0.05)

    best = None
    t0 = time.time()
    it = 0
    run = 0.0
    while it < args.iters:
        for lr_up, hr in dl:
            if it >= args.iters:
                break
            lr_up = lr_up.to(device, non_blocking=True)
            hr = hr.to(device, non_blocking=True)
            pred, _ = model(lr_up)
            loss = loss_fn(pred, hr)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            sched.step()
            run += loss.item()
            it += 1
            if it % 50 == 0:
                print('iter %5d  loss %.4f  lr %.2e  %.1fs'
                      % (it, run / 50, sched.get_last_lr()[0], time.time() - t0), flush=True)
                run = 0.0
            if it % args.val_every == 0 or it == args.iters:
                model.eval()
                with torch.no_grad():
                    ps, pb = [], []
                    for j in range(len(vds)):
                        lr_up, hr = vds[j]
                        lr_up, hr = lr_up.unsqueeze(0).to(device), hr.unsqueeze(0).to(device)
                        pred, _ = model(lr_up)
                        ps.append(psnr(pred, hr))
                        pb.append(psnr(lr_up, hr))
                model.train()
                m_sr, m_bic = sum(ps) / len(ps), sum(pb) / len(pb)
                print('  [val] iter %5d  SR PSNR %.2f dB  bicubic %.2f dB  (+%.2f)'
                      % (it, m_sr, m_bic, m_sr - m_bic), flush=True)
                if best is None or m_sr > best:
                    best = m_sr
                    torch.save(model.state_dict(), os.path.join(args.out, 'sr2x.pt'))
                    export_weights(model, os.path.join(args.out, 'sr2x.bin'),
                                   os.path.join(args.out, 'sr2x.json'),
                                   {'trainedOn': 'DIV2K_train_HR (%d imgs)' % len(train_files),
                                    'psnr': {'sr': round(m_sr, 2), 'bicubic': round(m_bic, 2)}})
                    print('  [val] 已导出权重（当前最好）', flush=True)

    model.eval()
    dump_fixture(model, PatchDataset(val_files, patch=args.patch, iters=4, seed=99),
                 os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(args.out)), 'tests', 'fixture.json')))
    print('完成，权重在', args.out, '，fixture 已写入 dl/tests/fixture.json')


if __name__ == '__main__':
    main()
