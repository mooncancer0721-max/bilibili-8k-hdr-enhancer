"""用导出的权重重新生成 tests/fixture.json。

为什么需要单独一步：训练脚本在最后一轮回写 fixture，而权重是从**验证集最优**那一轮导出的
（"--val-every" 只在变好时导出）。两者不是同一个模型状态，于是 dl-test 里的
「CPU 参考实现与 PyTorch 输出一致」会差 ~0.019 —— 这个差值不是 JS 实现的问题，
是 fixture 和权重对不上。

用法：
  python dl/train/dump_fixture.py --weights dl/weights --data dl/data/DIV2K_train_HR --patch 32
"""
import argparse
import json
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from srnet import SRNet  # noqa: E402
import train_srnet as T  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--weights', default='dl/weights')
    ap.add_argument('--data', default='dl/data/DIV2K_train_HR')
    ap.add_argument('--patch', type=int, default=32)
    ap.add_argument('--out', default='dl/tests/fixture.json')
    args = ap.parse_args()

    meta = json.load(open(os.path.join(args.weights, 'sr2x.json'), encoding='utf-8'))
    ch = meta.get('channels', 8)
    model = SRNet(channels=ch)
    state = torch.load(os.path.join(args.weights, 'sr2x.pt'), map_location='cpu')
    model.load_state_dict(state)
    model.eval()
    print('权重载入：channels=%d，%d 层' % (ch, len(model.layers())))

    files = T.list_images(args.data)
    if not files:
        raise SystemExit('找不到训练图：%s' % args.data)
    ds = T.PatchDataset(files, patch=args.patch * 2, iters=1, seed=7)
    lr_up, hr = ds[0]

    with torch.no_grad():
        x = lr_up.unsqueeze(0)[:, :, :args.patch, :args.patch]
        y, d = model(x)

    fixture = {
        'patch': args.patch,
        'input': x[0].numpy().astype(np.float32).tolist(),
        'output': y[0].numpy().astype(np.float32).tolist(),
        'residual': d[0].numpy().astype(np.float32).tolist(),
        'tolerance': 2e-3,
    }
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump(fixture, f)

    # 自检：同一模型跑两遍必须完全一致（防止随机性混进来）
    with torch.no_grad():
        y2, _ = model(x)
    drift = float((y2 - y).abs().max())
    print('fixture 已写入 %s（patch=%d，自检漂移 %.3g）' % (args.out, args.patch, drift))


if __name__ == '__main__':
    main()
