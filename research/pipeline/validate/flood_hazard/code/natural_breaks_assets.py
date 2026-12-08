# -*- coding: utf-8 -*-
"""生成自然断点验证的 ROC 图与 PPT 表格图。"""
import os
import sys

import numpy as np
import pandas as pd
import rasterio
from sklearn.metrics import roc_curve, roc_auc_score

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import PROJ, sample_max_level

BASE = os.path.join(PROJ, "research", "pipeline", "validate", "flood_hazard", "outputs_v2")
NB_TIF = os.path.join(BASE, "危险性栅格", "危险性_自然断点_1980-2023.tif")
POINTS = os.path.join(BASE, "验证点位等级表.tsv")
FIG_DIR = os.path.join(BASE, "图件")

with rasterio.open(NB_TIF) as s:
    arr = s.read(1).astype(np.int16)
    transform = s.transform

df = pd.read_csv(POINTS, sep="\t")
pos = df[df["label"] == 1].reset_index(drop=True)
neg = df[df["label"] == 0].reset_index(drop=True)
lp = sample_max_level(arr, transform, pos["lon"].values, pos["lat"].values, 1.0)
ln = sample_max_level(arr, transform, neg["lon"].values, neg["lat"].values, 1.0)
lp = lp[lp >= 0]
ln = ln[ln >= 0]

y = np.r_[np.ones(len(lp)), np.zeros(len(ln))]
score = np.r_[lp, ln]
fpr, tpr, thr = roc_curve(y, score)
auc = roc_auc_score(y, score)
rng = np.random.default_rng(20261202)
boot = []
for _ in range(1000):
    ip = rng.integers(0, len(lp), len(lp))
    ineg = rng.integers(0, len(ln), len(ln))
    boot.append(roc_auc_score(
        np.r_[np.ones(len(lp)), np.zeros(len(ln))],
        np.r_[lp[ip], ln[ineg]]))
lo, hi = np.percentile(boot, [2.5, 97.5])
print("n_points", len(fpr), "AUC", round(auc, 4), "CI", round(lo, 4), round(hi, 4))
print("fpr", np.round(fpr, 4).tolist())
print("tpr", np.round(tpr, 4).tolist())
print("thr", thr.tolist())

# 找 >=5 与 >=4 的顶点
idx5 = int(np.argmin(np.abs(thr - 5))) if np.any(np.isfinite(thr)) else 1
idx4 = int(np.argmin(np.abs(thr - 4))) if np.any(np.isfinite(thr)) else 2


def roc_fig(path, figsize, fs):
    plt.rcParams.update({
        "font.sans-serif": ["Microsoft YaHei", "SimHei", "DejaVu Sans"],
        "axes.unicode_minus": False,
    })
    fig, ax = plt.subplots(figsize=figsize)
    ax.plot(fpr, tpr, color="#9b59b6", lw=2.0,
            label="危险性等级（AUC = %.3f，95%% CI %.3f—%.3f）" % (auc, lo, hi))
    ax.plot([0, 1], [0, 1], "k--", lw=1.0, label="随机基线（AUC = 0.5）")
    ax.scatter([fpr[idx5], fpr[idx4]], [tpr[idx5], tpr[idx4]],
               s=45, facecolor="white", edgecolor="#9b59b6", zorder=5)
    ax.annotate("≥5", (fpr[idx5], tpr[idx5]), xytext=(8, -12),
                textcoords="offset points", fontsize=fs, color="#9b59b6")
    ax.annotate("≥4", (fpr[idx4], tpr[idx4]), xytext=(8, 6),
                textcoords="offset points", fontsize=fs, color="#9b59b6")
    ax.set_xlabel("假阳性率", fontsize=fs)
    ax.set_ylabel("真阳性率", fontsize=fs)
    ax.tick_params(labelsize=fs - 1)
    ax.grid(alpha=0.25)
    ax.set_xlim(-0.02, 1.02)
    ax.set_ylim(-0.02, 1.02)
    ax.legend(frameon=False, loc="lower right", fontsize=fs - 2)
    fig.tight_layout()
    fig.savefig(path, dpi=200)
    plt.close(fig)
    print("saved", path)


roc_fig(os.path.join(FIG_DIR, "图2_自然断点ROC_Word.png"), (6.72, 6.0), 12)
roc_fig(os.path.join(FIG_DIR, "图2_自然断点ROC_PPT.png"), (8.13, 7.2), 15)

# ---------------- PPT 用三线表图 ----------------
labels = ["低", "较低", "中", "较高", "高"]
hist = [0.9, 11.5, 13.3, 46.7, 27.6]
rand = [5.9, 38.7, 29.1, 18.6, 7.7]
plt.rcParams.update({
    "font.sans-serif": ["SimSun", "Microsoft YaHei", "DejaVu Sans"],
    "axes.unicode_minus": False,
})
fig, ax = plt.subplots(figsize=(10, 4), dpi=300)
ax.set_xlim(0, 1)
ax.set_ylim(0, 1)
ax.axis("off")
# 三线
ax.plot([0.05, 0.95], [0.92, 0.92], color="black", lw=2.2)
ax.plot([0.05, 0.95], [0.78, 0.78], color="black", lw=1.2)
ax.plot([0.05, 0.95], [0.06, 0.06], color="black", lw=2.2)
# 表头
ys = [0.85, 0.70, 0.555, 0.41, 0.265, 0.12]
headers = ["危险性等级", "历史洪水点/%", "随机对照点/%"]
xs = [0.22, 0.52, 0.82]
for x, h in zip(xs, headers):
    ax.text(x, ys[0], h, ha="center", va="center", fontsize=22)
for i, lab in enumerate(labels):
    ax.text(xs[0], ys[i + 1], lab, ha="center", va="center", fontsize=22)
    ax.text(xs[1], ys[i + 1], "%.1f" % hist[i], ha="center", va="center", fontsize=22)
    ax.text(xs[2], ys[i + 1], "%.1f" % rand[i], ha="center", va="center", fontsize=22)
fig.savefig(os.path.join(FIG_DIR, "表1_自然断点_PPT.png"), dpi=300,
            facecolor="white")
plt.close(fig)
print("saved table")
