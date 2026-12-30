"""逐帧超分/降噪网络的 PyTorch 定义 —— 与 content.js 里的 WebGL 实现逐层对应。

结构（残差式，只学"该补什么"，不学整张图）：

    x   = bicubic↑2(LR)                 3 通道，[0,1]
    h1  = relu(conv3x3(x,   W1, b1))    3 -> CH
    h2  = relu(conv3x3(h1,  W2, b2))    CH -> CH
    h3  = relu(conv3x3(h2,  W3, b3))    CH -> CH
    d   = conv3x3(h3, W4, b4)           CH -> 3
    y   = clamp(x + d, 0, 1)

四点必须和着色器完全一致，否则导出的权重在浏览器里就是错的：
1. 只有 3x3 卷积，padding=1（same），无 batch norm——BN 在推理时要融合，白添麻烦；
2. 激活只有 ReLU，且最后一层**不加**激活（学的是有符号的残差）；
3. 残差是加在"已经上采样过的输入"上，所以网络只负责补细节、去噪，不负责几何放大；
4. 权重按 [out, in, ky, kx] 排列（PyTorch 原生顺序），导出时按着色器需要的
   (in, ky, kx) x out 布局重排。
"""

import torch
import torch.nn as nn


class SRNet(nn.Module):
    def __init__(self, channels=8):
        super().__init__()
        self.channels = channels
        c = channels
        self.conv1 = nn.Conv2d(3, c, 3, padding=1, bias=True)
        self.conv2 = nn.Conv2d(c, c, 3, padding=1, bias=True)
        self.conv3 = nn.Conv2d(c, c, 3, padding=1, bias=True)
        self.conv4 = nn.Conv2d(c, 3, 3, padding=1, bias=True)
        self.act = nn.ReLU(inplace=True)

    def forward(self, x):
        h = self.act(self.conv1(x))
        h = self.act(self.conv2(h))
        h = self.act(self.conv3(h))
        d = self.conv4(h)
        return torch.clamp(x + d, 0.0, 1.0), d

    def layers(self):
        """按着色器执行顺序返回 (conv, 输入通道, 输出通道, 是否接激活)。"""
        c = self.channels
        return [
            (self.conv1, 3, c, True),
            (self.conv2, c, c, True),
            (self.conv3, c, c, True),
            (self.conv4, c, 3, False),
        ]


def count_params(model):
    return sum(p.numel() for p in model.parameters())
