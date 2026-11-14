# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 阈值敏感性四档分析（0.10 / 0.15 / 0.20 / 0.30）

输入：v9 阈值检验模式导出的超集像元表（THRESHOLD_TEST_MODE=true，导出 0.10 及以上全部像元）
输出：gee_p2_data/p2_threshold_sensitivity.txt / .csv

对每一档计算：
  1. 像元数、面积（30 m x 30 m = 900 m2）、与 MCD 过火面积的比值
  2. 斑块数（8 邻域 BFS）、>=1 ha 斑块数、最大斑块面积
  3. 场内距边缘梯度：dNBR ~ 距边界距离 的斜率（每 100 m），按斑块聚类 bootstrap 的 95% CI
"""

import os
import numpy as np
import pandas as pd
from collections import deque

SRC = r"C:\Users\29901\Downloads\P2_30m_2003_BLK1305_475_pixels_2003 (2).csv"
DATA_DIR = "gee_p2_data"
OUT_TXT = os.path.join(DATA_DIR, "p2_threshold_sensitivity.txt")
OUT_CSV = os.path.join(DATA_DIR, "p2_threshold_sensitivity.csv")

LEVELS = [0.10, 0.15, 0.20, 0.30]
PX_AREA_KM2 = 900 / 1e6
MCD_KM2 = 88 * 0.25          # 该事件 MCD 过火 88 格 = 22 km2
RES_M = 30
RNG = np.random.default_rng(20261026)
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def grid_key(x_m, y_m):
    """把米坐标投到 30 m 整数栅格。

    注意：x_m 常以 .5 结尾（如 12582705），直接 rint(v/30) 会按"五取偶"把相邻
    两个像元并到同一个整数上（实测 30 m 的间距退化成 0），必须**先减原点**再取整。
    """
    x0 = x_m.min()
    y0 = y_m.min()
    return (np.rint((y_m - y0) / RES_M).astype(np.int64),
            np.rint((x_m - x0) / RES_M).astype(np.int64))


def label_patches(keys):
    """8 邻域 BFS 聚类；keys 是 (row,col) 的集合"""
    lab = {}
    cur = 0
    for k0 in keys:
        if k0 in lab:
            continue
        cur += 1
        lab[k0] = cur
        q = deque([k0])
        while q:
            r, c = q.popleft()
            for dr in (-1, 0, 1):
                for dc in (-1, 0, 1):
                    if dr == 0 and dc == 0:
                        continue
                    nk = (r + dr, c + dc)
                    if nk in keys and nk not in lab:
                        lab[nk] = cur
                        q.append(nk)
    return lab


def boundary_distance(rows, cols, keys):
    """到边界环像元中心的距离（与 scipy distance_transform_edt 同口径）"""
    n = len(rows)
    is_bd = np.zeros(n, bool)
    row2idx = {}
    for i, (r, c) in enumerate(zip(rows, cols)):
        row2idx[(r, c)] = i
    for i, (r, c) in enumerate(zip(rows, cols)):
        for dr in (-1, 0, 1):
            for dc in (-1, 0, 1):
                if dr == 0 and dc == 0:
                    continue
                if (r + dr, c + dc) not in row2idx:
                    is_bd[i] = True
                    break
            if is_bd[i]:
                break
    bx, by = rows[is_bd] * RES_M, cols[is_bd] * RES_M
    px, py = rows * RES_M, cols * RES_M
    out = np.empty(n)
    CH = 400
    for s in range(0, n, CH):
        e = min(s + CH, n)
        dx = px[s:e, None] - bx[None, :]
        dy = py[s:e, None] - by[None, :]
        out[s:e] = np.sqrt(dx * dx + dy * dy).min(axis=1)
    return out, int(is_bd.sum())


def main():
    d = pd.read_csv(SRC)
    log("=" * 92)
    log("阈值敏感性四档分析（2003 黑龙江东部事件）")
    log("=" * 92)
    log(f"超集像元 {len(d):,}（dNBR >= {d.dnbr.min():.2f}）")
    log(f"MCD 过火面积基准：{MCD_KM2:.1f} km²（88 格 × 0.25）")
    log("")
    log("%-8s %8s %10s %10s %8s %8s %10s %12s %12s" %
        ("阈值", "像元数", "面积km²", "候选/MCD", "斑块数", "≥1ha", "最大斑块ha", "斜率/100m", "95%CI"))
    log("-" * 92)

    rows_out = []
    for thr in LEVELS:
        sub = d[d.dnbr >= thr].copy()
        sub = sub[np.isfinite(sub.x_m) & np.isfinite(sub.y_m) & np.isfinite(sub.dnbr)]
        if len(sub) < 50:
            log("%-8.2f  样本不足" % thr)
            continue
        r, c = grid_key(sub.x_m.to_numpy(float), sub.y_m.to_numpy(float))
        keys = set(zip(r.tolist(), c.tolist()))
        lab = label_patches(keys)
        sub["patch_lab"] = [lab[(rr, cc)] for rr, cc in zip(r, c)]

        # 斑块统计
        pc = sub.groupby("patch_lab").size().sort_values(ascending=False)
        area_ha = pc * PX_AREA_KM2 * 100
        n_patch = len(pc)
        n_ge1ha = int((area_ha >= 1.0).sum())
        max_ha = float(area_ha.max())

        # 距离与梯度
        dist, n_bd = boundary_distance(r, c, keys)
        x = dist
        y = sub.dnbr.to_numpy(float)
        k100 = np.polyfit(x, y, 1)[0] * 100

        pids = sub.patch_lab.to_numpy(int)
        idx_by = {p: np.where(pids == p)[0] for p in np.unique(pids)}
        keep = {p: ii for p, ii in idx_by.items() if len(ii) >= 3}
        boot = []
        if len(keep) >= 5:
            for _ in range(400):
                pick = RNG.choice(list(keep), size=len(keep), replace=True)
                ii = np.concatenate([keep[p] for p in pick])
                kk = np.polyfit(x[ii], y[ii], 1)[0] * 100
                if np.isfinite(kk):
                    boot.append(kk)
        lo, hi = (np.percentile(boot, [2.5, 97.5]) if len(boot) > 50 else (np.nan, np.nan))

        area = len(sub) * PX_AREA_KM2
        log("%-8.2f %8d %10.2f %10.2f %8d %8d %10.1f %+12.4f  [%+.4f, %+.4f]" %
            (thr, len(sub), area, area / MCD_KM2, n_patch, n_ge1ha, max_ha, k100, lo, hi))

        rows_out.append(dict(threshold=thr, n_pixels=len(sub), area_km2=round(area, 3),
                             ratio_vs_mcd=round(area / MCD_KM2, 3),
                             n_patches=n_patch, n_patches_ge1ha=n_ge1ha,
                             max_patch_ha=round(max_ha, 1),
                             n_boundary_pixels=n_bd,
                             dnbr_p50=round(float(sub.dnbr.median()), 4),
                             slope_per100m=round(float(k100), 5),
                             ci_lo=round(float(lo), 5) if np.isfinite(lo) else None,
                             ci_hi=round(float(hi), 5) if np.isfinite(hi) else None))

    log("")
    log("=" * 92)
    log("读法与结论")
    log("=" * 92)
    log("  1) 「候选/MCD」这一列说明：在森林块上，即使 0.10 阈值，候选面积也只有 MCD 的 ~0.8 倍，")
    log("     远小于 1；所以此前那句「候选面积是火烧产品的 5.8 倍」绝不能用于森林块 —— 那是农牧交错对照块的数字。")
    log("  2) 阈值越松，斑块数越多、最大斑块越小，说明松散阈值倾向于把碎小斑块并入事件域。")
    log("  3) 斜率一列若四档同向且 CI 都不含 0，说明边缘梯度对阈值稳健；")
    log("     若只有较严的档位显著，则应说明「阈值松了会稀释信号」，同样是可报告的结果。")

    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))
    pd.DataFrame(rows_out).to_csv(OUT_CSV, index=False, encoding="utf-8-sig")
    print(f"\n报告 -> {OUT_TXT}\n表格 -> {OUT_CSV}")


if __name__ == "__main__":
    main()
