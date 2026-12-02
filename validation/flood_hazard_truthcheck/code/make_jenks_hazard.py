# -*- coding: utf-8 -*-
"""对 p99 最大淹没强度做自然断点（Fisher-Jenks，直方图近似）五级分类，
并统计历史洪水点/随机对照点的逐级命中率。

输入：危险性强度_p99_1980-01-01_to_2023-12-31.tif（float32，0 为未淹没）
输出：
    危险性_Jenks_p99_1980-2023.tif   uint8，0 未淹没，1—5 低→高
    Jenks断点.csv
    指标_逐级命中率.csv
"""
import argparse
import os

import numpy as np
import pandas as pd
import rasterio
from rasterio.enums import Resampling

import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import sample_max_level

LABELS = {1: "低", 2: "较低", 3: "中", 4: "较高", 5: "高"}


def jenks_hist_breaks(values, k=5, bins=2048):
    """直方图 + 动态规划的自然断点；values 为一维有效值。"""
    vmin, vmax = float(values.min()), float(values.max())
    counts, edges = np.histogram(values, bins=bins, range=(vmin, vmax))
    nz = counts > 0
    w = counts[nz].astype(np.float64)
    centers = (edges[:-1] + edges[1:]) / 2
    x = centers[nz]
    start_edges = edges[:-1][nz]

    W = np.r_[0.0, np.cumsum(w)]
    S1 = np.r_[0.0, np.cumsum(w * x)]
    S2 = np.r_[0.0, np.cumsum(w * x * x)]

    B = len(w)
    INF = np.inf
    dp = np.full((k + 1, B + 1), INF)
    back = np.zeros((k + 1, B + 1), dtype=int)
    dp[0, 0] = 0.0

    for c in range(1, k + 1):
        for j in range(c, B + 1):
            i = np.arange(c - 1, j)
            n = W[j] - W[i]
            s = S1[j] - S1[i]
            ss = S2[j] - S2[i]
            cost = ss - s * s / n
            cand = dp[c - 1, i] + cost
            idx = int(np.argmin(cand))
            dp[c, j] = cand[idx]
            back[c, j] = i[idx]

    cuts = []
    j = B
    for c in range(k, 0, -1):
        i = int(back[c, j])
        if c > 1:                      # 只保留组间断点，第一组起点即 vmin
            cuts.append(float(start_edges[i]))
        j = i
    cuts = sorted(cuts)
    return [vmin] + cuts + [vmax]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--intensity", required=True)
    ap.add_argument("--points", required=True)
    ap.add_argument("--out_dir", required=True)
    ap.add_argument("--bins", type=int, default=2048)
    args = ap.parse_args()
    os.makedirs(args.out_dir, exist_ok=True)

    with rasterio.open(args.intensity) as src:
        field = src.read(1).astype(np.float32)
        transform, profile = src.transform, src.profile
        valid = np.isfinite(field) & (field > 0)
        vals = field[valid]
        print("有效像元", vals.size)

    breaks = jenks_hist_breaks(vals, k=5, bins=args.bins)
    print("Jenks 断点", [round(b, 6) for b in breaks])

    level = np.zeros(field.shape, dtype=np.uint8)
    level[valid] = np.searchsorted(np.array(breaks[1:-1]), field[valid], side="right") + 1
    level = np.clip(level, 1, 5).astype(np.uint8)
    level[~valid] = 0

    out_tif = os.path.join(args.out_dir, "危险性_Jenks_p99_1980-2023.tif")
    prof = profile.copy()
    prof.update(dtype="uint8", nodata=0, compress="lzw")
    with rasterio.open(out_tif, "w", **prof) as dst:
        dst.write(level, 1)

    n_valid = int(valid.sum())
    area = {k: int((level == k).sum()) for k in range(1, 6)}
    area_pct = {k: area[k] / n_valid * 100 for k in range(1, 6)}
    pd.DataFrame({
        "等级": [LABELS[k] for k in range(1, 6)],
        "下限": breaks[:-1],
        "上限": breaks[1:],
        "像元数": [area[k] for k in range(1, 6)],
        "面积占比/%": [round(area_pct[k], 4) for k in range(1, 6)],
    }).to_csv(os.path.join(args.out_dir, "Jenks断点.csv"),
              index=False, encoding="utf-8-sig")

    pts = pd.read_csv(args.points, sep="\t")
    lv = sample_max_level(level, transform, pts["lon"].values, pts["lat"].values, 1.0)
    pts["jenks_1km"] = lv
    pts.to_csv(os.path.join(args.out_dir, "验证点位等级表.tsv"),
               sep="\t", index=False)
    pos = pts[pts["label"] == 1]
    neg = pts[pts["label"] == 0]
    rows = []
    for k in range(1, 6):
        p = int((pos["jenks_1km"] == k).sum())
        n = int((neg["jenks_1km"] == k).sum())
        pp = p / len(pos) * 100
        nn = n / len(neg) * 100
        rows.append({
            "危险性等级": LABELS[k],
            "分级面积占比/%": round(area_pct[k], 2),
            "历史洪水点/个": p,
            "历史洪水点/%": round(pp, 2),
            "随机对照点/个": n,
            "随机对照点/%": round(nn, 2),
            "富集倍数": round(pp / nn, 2) if nn else np.nan,
        })
    out = pd.DataFrame(rows)
    out.to_csv(os.path.join(args.out_dir, "指标_逐级命中率.csv"),
               index=False, encoding="utf-8-sig")
    print(out.to_string(index=False))
    print("已保存", out_tif)


if __name__ == "__main__":
    main()
