# -*- coding: utf-8 -*-
"""自然断点版图 1：危险性等级与历史洪水点/随机对照点分布。

输入：outputs_v2/危险性栅格/危险性_Jenks_p99_1980-2023.tif
      outputs_v2/验证点位等级表.tsv
输出：outputs_v2/图件/图1_危险性等级与验证样本分布.png|pdf
"""
import sys
from pathlib import Path as _Path
sys.path.insert(0, str(next(p for p in _Path(__file__).resolve().parents if (p / '_paths.py').exists())))
from _paths import project_root
import os

import geopandas as gpd
import matplotlib
matplotlib.use("Agg")
import matplotlib.patheffects as pe
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import rasterio
from matplotlib.colors import BoundaryNorm, ListedColormap
from matplotlib.lines import Line2D
from rasterio.enums import Resampling

BASE = str(project_root("research", "pipeline", "validate", "flood_hazard", "outputs_v2"))
HAZ = os.path.join(BASE, "危险性栅格", "危险性_Jenks_p99_1980-2023.tif")
PTS = os.path.join(BASE, "验证点位等级表.tsv")
BOUND = os.path.join(BASE, "图1_源文件", "青藏高原边界.geojson")
BASINS = os.path.join(BASE, "图1_源文件", "TP_Basins_China", "TP_China_basins.shp")
FIG = os.path.join(BASE, "图件")

COLORS = ["#ffffcc", "#fed976", "#fd8c3c", "#e2191c", "#800026"]
LABELS = ["低", "较低", "中", "较高", "高"]
BASIN_CN = {
    "Yellow": "黄河源区", "Yangtze": "长江源区", "Mekong": "澜沧江源区",
    "Brahmaputra": "雅鲁藏布江", "Salween": "怒江", "Inner Plateau": "羌塘内流区",
    "Hexi Corridor": "河西走廊", "Qaidam": "柴达木", "Tarim": "塔里木",
    "Indus": "印度河",
}
OFFSETS = {
    "黄河源区": (0.3, 0.5), "长江源区": (0.1, -0.7), "澜沧江源区": (0.4, -0.5),
    "雅鲁藏布江": (-0.2, 0.5), "怒江": (-1.2, -0.6), "羌塘内流区": (0.0, 0.7),
    "河西走廊": (0.2, 0.4), "柴达木": (-0.2, 0.4), "塔里木": (-0.3, 0.5),
    "印度河": (-0.4, 0.4),
}


def main():
    os.makedirs(FIG, exist_ok=True)
    with rasterio.open(HAZ) as s:
        small = s.read(1, out_shape=(780, 1740), resampling=Resampling.nearest)
        ext = (s.bounds.left, s.bounds.right, s.bounds.bottom, s.bounds.top)
        transform = s.transform
        bounds = s.bounds

    d = pd.read_csv(PTS, sep="\t")
    pos, neg = d[d.label == 1], d[d.label == 0]
    tp = gpd.read_file(BOUND)
    basins = gpd.read_file(BASINS)

    plt.rcParams.update({
        "font.sans-serif": ["Microsoft YaHei", "SimHei", "DejaVu Sans"],
        "axes.unicode_minus": False, "font.size": 8, "savefig.dpi": 300,
    })
    fig, ax = plt.subplots(figsize=(8, 4.6))
    cmap = ListedColormap(COLORS)
    norm = BoundaryNorm(np.arange(0.5, 6.5, 1), cmap.N)
    im = ax.imshow(np.where(small == 0, np.nan, small), extent=ext,
                   cmap=cmap, norm=norm, interpolation="nearest", zorder=1)

    basins.boundary.plot(ax=ax, color="#7f7f7f", lw=0.35, alpha=0.75, zorder=2)
    tp.boundary.plot(ax=ax, color="k", lw=0.65, zorder=4)
    ax.scatter(neg.lon, neg.lat, s=3, c="#2ca02c", alpha=0.42,
               linewidths=0, zorder=3)
    ax.scatter(pos.lon, pos.lat, s=7, c="#1f77b4", linewidths=0, zorder=5)

    for _, r in basins.iterrows():
        name = BASIN_CN.get(r.BasinName)
        if not name:
            continue
        p = r.geometry.representative_point()
        dx, dy = OFFSETS.get(name, (0, 0))
        ax.text(p.x + dx, p.y + dy, name, fontsize=6.3, color="#333333",
                ha="center", va="center", zorder=6,
                path_effects=[pe.withStroke(linewidth=1.6, foreground="white")])

    ax.set_xlim(bounds.left, bounds.right)
    ax.set_ylim(bounds.bottom, bounds.top)
    ax.set_aspect("equal")
    ax.set_xticks([75, 85, 95, 105])
    ax.set_yticks([25, 30, 35, 40])
    ax.set_xticklabels([f"{x}°E" for x in [75, 85, 95, 105]])
    ax.set_yticklabels([f"{y}°N" for y in [25, 30, 35, 40]])
    ax.tick_params(labelsize=7.5, length=3)
    ax.grid(linestyle="--", lw=0.35, alpha=0.35, zorder=0)
    for s in ax.spines.values():
        s.set_linewidth(0.6)

    # 指北针
    ax.annotate("N", xy=(0.955, 0.905), xytext=(0.955, 0.815),
                xycoords="axes fraction", ha="center", va="center",
                fontsize=9, fontweight="bold",
                arrowprops=dict(arrowstyle="-|>", color="k", lw=0.9))

    # 比例尺：500 km（约 35°N 处 5.5° 经度）
    x0, y0, km = 79.0, 26.7, 500
    deg = km / (111.32 * np.cos(np.deg2rad(35)))
    ax.plot([x0, x0 + deg], [y0, y0], color="k", lw=1.4, zorder=7,
            solid_capstyle="butt")
    for f in (0, 0.5, 1):
        ax.plot([x0 + deg * f, x0 + deg * f], [y0 - 0.12, y0 + 0.12],
                color="k", lw=1.0, zorder=7)
    ax.text(x0, y0 + 0.28, "0", ha="center", va="bottom", fontsize=6.5)
    ax.text(x0 + deg / 2, y0 + 0.28, "250", ha="center", va="bottom", fontsize=6.5)
    ax.text(x0 + deg, y0 + 0.28, "500 km", ha="center", va="bottom", fontsize=6.5)

    handles = [
        Line2D([0], [0], marker="o", color="none", markerfacecolor="#1f77b4",
               markersize=4.5, label="历史洪水点"),
        Line2D([0], [0], marker="o", color="none", markerfacecolor="#2ca02c",
               markersize=3.5, alpha=0.7, label="随机对照点"),
    ]
    ax.legend(handles=handles, loc="upper left", fontsize=7, frameon=True,
              framealpha=0.9, borderpad=0.4, handletextpad=0.4).set_zorder(9)

    cbar = fig.colorbar(im, ax=ax, orientation="horizontal", fraction=0.048,
                        pad=0.045, ticks=[1, 2, 3, 4, 5], aspect=45)
    cbar.ax.set_xticklabels(LABELS, fontsize=7.5)
    cbar.set_label("危险性等级", fontsize=8)
    cbar.ax.tick_params(length=2, pad=2)
    cbar.outline.set_linewidth(0.5)

    fig.subplots_adjust(left=0.055, right=0.985, top=0.98, bottom=0.17)
    for ext_name in ("png", "pdf"):
        fig.savefig(os.path.join(FIG, "图1_危险性等级与验证样本分布." + ext_name),
                    bbox_inches="tight", pad_inches=0.04)
    plt.close(fig)
    print("已保存图 1")


if __name__ == "__main__":
    main()
