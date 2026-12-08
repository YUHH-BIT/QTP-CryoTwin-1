# -*- coding: utf-8 -*-
"""计算 1980—2023 年逐像元最大淹没强度（用于自然断点分级）。

强度 = 时段内日径流最大值。由于最大值必然 >= 任意分位阈值，
该场与 p99 危险性图的淹没强度场一致。

输出：float32 GeoTIFF，0 = 未淹没，>0 = 最大超阈径流。
"""
import argparse
import glob
import os
import time

import numpy as np
import rasterio


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--runoff_dir", required=True)
    ap.add_argument("--start", required=True)
    ap.add_argument("--end", required=True)
    ap.add_argument("--out_tif", required=True)
    ap.add_argument("--boundary", default="")
    args = ap.parse_args()

    files = sorted(glob.glob(os.path.join(args.runoff_dir, "*_runoff.tif")))
    files = [f for f in files if args.start <= os.path.basename(f)[:10] <= args.end]
    with rasterio.open(files[0]) as ref:
        H, W = ref.height, ref.width
        transform, crs, profile = ref.transform, ref.crs, ref.profile
    print("files", len(files), "grid", H, W)

    acc = np.zeros((H, W), dtype=np.float32)
    t0 = time.time()
    for i, f in enumerate(files, 1):
        with rasterio.open(f) as s:
            a = s.read(1).astype(np.float32)
        np.fmax(acc, a, out=acc)
        if i % 2000 == 0:
            print("  %d/%d %.0f s" % (i, len(files), time.time() - t0))

    if args.boundary and os.path.exists(args.boundary):
        import geopandas as gpd
        from rasterio.features import geometry_mask
        gdf = gpd.read_file(args.boundary).to_crs(crs)
        inside = geometry_mask([gdf.geometry.union_all()], out_shape=(H, W),
                               transform=transform, invert=True)
        acc[~inside] = 0.0
        print("boundary clipped, inside", int(inside.sum()))

    acc = np.where(np.isfinite(acc), acc, 0.0).astype(np.float32)
    out_profile = profile.copy()
    out_profile.update(count=1, dtype="float32", nodata=np.nan, compress="lzw")
    with rasterio.open(args.out_tif, "w", **out_profile) as dst:
        dst.write(acc, 1)
    print("saved", args.out_tif, "%.1f min" % ((time.time() - t0) / 60))


if __name__ == "__main__":
    main()
