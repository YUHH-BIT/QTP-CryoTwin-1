# -*- coding: utf-8 -*-
"""自然断点（Jenks）危险性分级 + 空间分布图预览。

输入：连续性淹没强度场（1980—2023 年逐像元最大径流）。
输出：
    危险性_自然断点_1980-2023.tif
    图1_自然断点危险性等级.png/pdf
    自然断点分级结果.csv
"""
import argparse
import os
import sys

import numpy as np
import pandas as pd
import geopandas as gpd
import rasterio
import jenkspy
from sklearn.metrics import roc_auc_score

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import ListedColormap, BoundaryNorm
from matplotlib.patches import Patch
from matplotlib.lines import Line2D
from matplotlib.patches import Polygon, Rectangle
import matplotlib.patheffects as pe

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import PROJ, sample_max_level

BASE = os.path.join(PROJ, "research", "pipeline", "validate", "flood_hazard", "outputs_v2")
INTENSITY = os.path.join(BASE, "危险性栅格", "淹没强度_1980-2023.tif")
POINTS = os.path.join(BASE, "验证点位等级表.tsv")
BOUNDARY = os.path.join(PROJ, "data", "raw", "geo", "boundary", "TP_China.geojson")
BASINS = os.path.join(PROJ, "data", "raw", "geo", "hydrology", "TP_basins.geojson")
OUT_TIF = os.path.join(BASE, "危险性栅格", "危险性_自然断点_1980-2023.tif")
OUT_FIG = os.path.join(BASE, "图件", "图1_自然断点危险性等级.png")
OUT_CSV = os.path.join(BASE, "自然断点分级结果.csv")

COLORS = ["#ffffcc", "#fed976", "#fd8d3c", "#e31a1c", "#800026"]
LABELS = ["低", "较低", "中", "较高", "高"]
BASIN_NAME_MAP = {
    "湄公河": "澜沧江",
    "萨尔温江": "怒江",
    "藏北内流区": "羌塘内流区",
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n_classes", type=int, default=5)
    ap.add_argument("--sample", type=int, default=200000)
    ap.add_argument("--seed", type=int, default=20261202)
    ap.add_argument("--fig_w", type=float, default=10.5)
    ap.add_argument("--fig_h", type=float, default=6.6)
    ap.add_argument("--out_fig", default=OUT_FIG)
    args = ap.parse_args()

    with rasterio.open(INTENSITY) as s:
        arr = s.read(1).astype(np.float32)
        transform, crs = s.transform, s.crs
        profile = s.profile
    valid = np.isfinite(arr) & (arr > 0)
    vals = arr[valid]
    print("valid cells", vals.size, "min/max", float(vals.min()), float(vals.max()))

    rng = np.random.default_rng(args.seed)
    n = min(args.sample, vals.size)
    sample = vals if n == vals.size else rng.choice(vals, size=n, replace=False)
    breaks = np.asarray(jenkspy.jenks_breaks(sample, n_classes=args.n_classes),
                        dtype=np.float64)
    print("jenks breaks", breaks.tolist())

    idx = np.digitize(vals, breaks[1:-1], right=True)
    level = np.zeros(arr.shape, dtype=np.uint8)
    level[valid] = (idx + 1).astype(np.uint8)

    out_profile = profile.copy()
    out_profile.update(count=1, dtype="uint8", nodata=0, compress="lzw")
    with rasterio.open(OUT_TIF, "w", **out_profile) as dst:
        dst.write(level, 1)
    print("saved", OUT_TIF)

    # 面积构成
    counts = np.bincount(level[valid], minlength=args.n_classes + 1)[1:]
    area_pct = 100.0 * counts / counts.sum()
    print("area %", np.round(area_pct, 2).tolist())

    # 点位验证
    df = pd.read_csv(POINTS, sep="\t")
    pos = df[df["label"] == 1].reset_index(drop=True)
    neg = df[df["label"] == 0].reset_index(drop=True)
    lp = sample_max_level(level, transform, pos["lon"].values, pos["lat"].values, 1.0)
    ln = sample_max_level(level, transform, neg["lon"].values, neg["lat"].values, 1.0)
    lp = lp[lp >= 0]
    ln = ln[ln >= 0]
    pc = np.bincount(lp, minlength=args.n_classes + 1)[1:]
    nc = np.bincount(ln, minlength=args.n_classes + 1)[1:]
    pp = 100.0 * pc / pc.sum()
    nn = 100.0 * nc / nc.sum()
    auc = roc_auc_score(np.r_[np.ones(len(lp)), np.zeros(len(ln))], np.r_[lp, ln])

    high_cov = 100.0 * pc[-1] / pc.sum()
    high_rand = 100.0 * nc[-1] / nc.sum()
    ge4 = 100.0 * (pc[-2] + pc[-1]) / pc.sum()
    ge4_rand = 100.0 * (nc[-2] + nc[-1]) / nc.sum()
    high_area = area_pct[-1]
    ge4_area = area_pct[-2] + area_pct[-1]
    print("point %", np.round(pp, 1).tolist(), "/", np.round(nn, 1).tolist())
    print("AUC %.3f" % auc)
    print("high: %.1f%% vs %.1f%% (%.2fx), area %.1f%%"
          % (high_cov, high_rand, high_cov / high_rand, high_area))
    print(">=4: %.1f%% vs %.1f%% (%.2fx), area %.1f%%"
          % (ge4, ge4_rand, ge4 / ge4_rand, ge4_area))

    rows = ["等级,面积占比/%,历史洪水点/%,随机对照点/%"]
    for i in range(args.n_classes):
        rows.append("%s,%.2f,%.1f,%.1f" % (LABELS[i], area_pct[i], pp[i], nn[i]))
    with open(OUT_CSV, "w", encoding="utf-8-sig") as f:
        f.write("\n".join(rows) + "\n")

    # ---------------- 制图 ----------------
    plt.rcParams.update({
        "font.sans-serif": ["Microsoft YaHei", "SimHei", "DejaVu Sans"],
        "axes.unicode_minus": False, "font.size": 10,
    })
    tp = gpd.read_file(BOUNDARY).to_crs("EPSG:4326")
    basins = gpd.read_file(BASINS).to_crs("EPSG:4326")

    fig, ax = plt.subplots(figsize=(args.fig_w, args.fig_h))
    cmap = ListedColormap(COLORS)
    norm = BoundaryNorm(np.arange(0.5, args.n_classes + 1.5), args.n_classes)
    masked = np.ma.masked_where(level == 0, level)
    ax.imshow(masked, extent=(transform.c, transform.c + transform.a * arr.shape[1],
                              transform.f + transform.e * arr.shape[0], transform.f),
              cmap=cmap, norm=norm, interpolation="nearest", zorder=1)

    basins.boundary.plot(ax=ax, color="#888888", linewidth=0.4, zorder=2)
    tp.boundary.plot(ax=ax, color="black", linewidth=0.8, zorder=4)

    ax.scatter(neg["lon"], neg["lat"], s=6, c="#2ca25f", alpha=0.75,
               linewidths=0, label="随机对照点", zorder=5)
    ax.scatter(pos["lon"], pos["lat"], s=10, c="#2171b5", alpha=0.95,
               linewidths=0, label="历史洪水点", zorder=6)

    # 流域名称（取最大面、裁剪到 TP 内、手工避让）
    tp_geom = tp.geometry.union_all()
    label_offsets = {
        "柴达木盆地诸河": (-1.4, 0.6),
        "河西走廊诸河": (0.4, 0.5),
        "长江": (0.6, 0.2),
        "澜沧江": (0.5, -0.5),
        "怒江": (-0.6, -0.4),
        "雅鲁藏布江": (0.0, 0.4),
        "恒河": (0.0, -0.3),
    }
    for _, row in basins.iterrows():
        name = BASIN_NAME_MAP.get(row.get("BasinName", ""), row.get("BasinName", ""))
        if not name or name == "阿姆河":
            continue
        geom = row.geometry
        if geom.geom_type == "MultiPolygon":
            geom = max(geom.geoms, key=lambda g: g.area)
        p = geom.representative_point()
        if not tp_geom.contains(p):
            continue
        dx, dy = label_offsets.get(name, (0.0, 0.0))
        ax.text(p.x + dx, p.y + dy, name, fontsize=8, color="#222222",
                ha="center", va="center", zorder=7,
                path_effects=[pe.withStroke(linewidth=2, foreground="white")])

    ax.set_xlim(73.3, 104.8)
    ax.set_ylim(25.7, 39.9)
    ax.set_xticks([80, 90, 100])
    ax.set_xticklabels(["80° 东", "90° 东", "100° 东"])
    ax.set_yticks([25, 30, 35, 40])
    ax.set_yticklabels(["25° 北", "30° 北", "35° 北", "40° 北"])
    ax.tick_params(top=True, right=True, labeltop=True, labelright=True,
                   direction="out", length=3, labelsize=9)
    ax.set_xlabel("")
    ax.set_ylabel("")

    # 图例
    handles1 = [
        Line2D([], [], marker="o", color="none", markerfacecolor="#2ca25f",
               markersize=5, label="随机对照点"),
        Line2D([], [], marker="o", color="none", markerfacecolor="#2171b5",
               markersize=6, label="历史洪水点"),
        Patch(facecolor="none", edgecolor="black", label="青藏高原"),
    ]
    leg1 = ax.legend(handles=handles1, loc="lower left", title="图例",
                     frameon=False, fontsize=9, title_fontsize=10,
                     bbox_to_anchor=(0.01, 0.02))
    handles2 = [Patch(facecolor=c, edgecolor="none") for c in COLORS]
    leg2 = ax.legend(handles2, LABELS, loc="lower left",
                     title="危险性等级（自然断点）", frameon=False, fontsize=9,
                     title_fontsize=10, bbox_to_anchor=(0.13, 0.02))
    ax.add_artist(leg1)
    ax.add_artist(leg2)

    # 指北针
    ax.add_patch(Polygon([[0.955, 0.93], [0.975, 0.98], [0.935, 0.98]],
                         closed=True, transform=ax.transAxes,
                         facecolor="black", edgecolor="black", zorder=8))
    ax.text(0.955, 0.905, "N", transform=ax.transAxes, ha="center",
            va="bottom", fontsize=12, zorder=8)

    # 比例尺（约 730 km，30°N 处 1° 经度约 96 km）
    x0, y0, dx = 83.0, 26.4, 730.0 / 96.0
    ax.add_patch(Rectangle((x0, y0), dx / 2, 0.18, facecolor="black",
                           edgecolor="black", zorder=8))
    ax.add_patch(Rectangle((x0 + dx / 2, y0), dx / 2, 0.18,
                           facecolor="white", edgecolor="black", zorder=8))
    ax.text(x0, y0 - 0.15, "0", ha="center", va="top", fontsize=8)
    ax.text(x0 + dx / 2, y0 - 0.15, "365", ha="center", va="top", fontsize=8)
    ax.text(x0 + dx, y0 - 0.15, "730 千米", ha="center", va="top", fontsize=8)

    fig.tight_layout()
    fig.savefig(args.out_fig, dpi=300)
    fig.savefig(args.out_fig.replace(".png", ".pdf"))
    plt.close(fig)
    print("saved", args.out_fig)


if __name__ == "__main__":
    main()
