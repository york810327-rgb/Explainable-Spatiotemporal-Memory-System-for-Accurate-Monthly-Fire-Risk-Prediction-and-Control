# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 恢复轨迹与"距边缘距离 vs 恢复速度"  (p2_recovery.py)

响应变量的口径（学姐定稿）：
    nbr_m1  = 火前基准（火年 -1，同一日历窗口）
    nbr_p0  = 火后当年
    nbr_p1..p5 = 火后第 1-5 年
    RRI_k   = (nbr_pk - nbr_p0) / (nbr_m1 - nbr_p0)      k = 1..5
    per-pixel 恢复速度 = 对 RRI_k ~ k 的线性斜率（只用至少 MIN_POINTS 个有效点的像元）
    **不用某一年的 NDVI 顶替**

输出：
    gee_p2_data/p2_trajectory.csv    每个距边缘分带的：年均 NBR、RRI、样本数
    gee_p2_data/p2_recovery.txt      完整报告（轨迹、分带、斜率、聚类 bootstrap）
"""

import os
import warnings
import numpy as np
import pandas as pd

warnings.simplefilter("ignore")

DATA_DIR = "gee_p2_data"
PIX_V9 = os.path.join(DATA_DIR, "P2_30m_2003_BLK1305_475_pixels_2003.csv")
MASTER = os.path.join(DATA_DIR, "p2_pixel_master.csv")
OUT_TRAJ = os.path.join(DATA_DIR, "p2_trajectory.csv")
OUT_TXT = os.path.join(DATA_DIR, "p2_recovery.txt")

YEARS = ["nbr_p1", "nbr_p2", "nbr_p3", "nbr_p4", "nbr_p5"]
K = np.arange(1, 6)
MIN_POINTS = 4           # 拟合恢复斜率至少要几个火后年份
RNG = np.random.default_rng(20261021)
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def fit_slope(k, rri):
    m = np.isfinite(rri)
    if m.sum() < MIN_POINTS:
        return np.nan
    return float(np.polyfit(k[m], rri[m], 1)[0])


def main():
    px = pd.read_csv(PIX_V9)
    mx = pd.read_csv(MASTER)[["pixel_key", "patch_id", "dist_to_edge"]].copy()
    mx["abs_dist_to_edge"] = mx.dist_to_edge.abs()
    df = px.merge(mx, on="pixel_key", how="left")

    log("=" * 84)
    log("P2 恢复轨迹与边缘效应（响应变量 = 恢复速度，不是单年 NDVI）")
    log("=" * 84)
    log(f"像元表：{len(df):,} 行（fire {int((df.pixel_class=='fire').sum()):,} / "
        f"control {int((df.pixel_class=='control').sum()):,}）")

    # ---- 数据可用性 ----
    log("")
    log("-" * 84)
    log("各年 NBR 的有效像元数（null = 该年窗口内有效观测不足）")
    log("-" * 84)
    for c in ["nbr_m1", "nbr_p0"] + YEARS:
        n = int(df[c].notna().sum())
        log(f"  {c:<8} {n:6,} / {len(df):,}  ({n/len(df)*100:5.1f}%)")
    df["n_pts"] = df[YEARS].notna().sum(axis=1)
    log(f"  火后 1-5 年有效点数分布：{df.n_pts.value_counts().sort_index().to_dict()}")

    # ---- 轨迹：fire vs control ----
    log("")
    log("-" * 84)
    log("平均 NBR 轨迹（只含 nbr_m1 与 nbr_p0 均非空的像元）")
    log("-" * 84)
    traj = df.dropna(subset=["nbr_m1", "nbr_p0"]).copy()
    rows = []
    for cls in ["fire", "control"]:
        g = traj[traj.pixel_class == cls]
        row = {"pixel_class": cls, "n": len(g),
               "nbr_m1": g.nbr_m1.mean(), "nbr_p0": g.nbr_p0.mean()}
        for y in YEARS:
            row[y] = g[y].mean()
        rows.append(row)
    tj = pd.DataFrame(rows)
    log(tj.round(4).to_string(index=False))
    log("")
    f0 = tj[tj.pixel_class == "fire"].iloc[0]
    c0 = tj[tj.pixel_class == "control"].iloc[0]
    log(f"  火烧像元：火前 {f0.nbr_m1:.3f} -> 火后当年 {f0.nbr_p0:.3f}"
        f"（跌幅 {f0.nbr_m1-f0.nbr_p0:.3f}）-> 第5年 {f0.nbr_p5:.3f}"
        f"（恢复到 {100*(f0.nbr_p5-f0.nbr_p0)/(f0.nbr_m1-f0.nbr_p0):.0f}%）")
    log(f"  对照像元：火前 {c0.nbr_m1:.3f} -> 火后当年 {c0.nbr_p0:.3f}"
        f"（跌幅 {c0.nbr_m1-c0.nbr_p0:.3f}）-> 第5年 {c0.nbr_p5:.3f}"
        f"（同期变化 {c0.nbr_p5-c0.nbr_p0:+.3f}）")
    log("  => 对照像元的同期变化就是'没有火烧时的自然波动'，是恢复量的必要对照基线。")

    # ---- RRI（相对恢复指数）----
    log("")
    log("-" * 84)
    log("相对恢复指数 RRI_k = (nbr_pk - nbr_p0) / (nbr_m1 - nbr_p0)")
    log("-" * 84)
    denom = (traj.nbr_m1 - traj.nbr_p0)
    ok = denom.abs() > 0.05           # 火前-火后差异太小的像元，RRI 分母不稳定，剔除
    log(f"  分母 |nbr_m1 - nbr_p0| > 0.05 的像元：{int(ok.sum()):,} / {len(traj):,}")
    traj = traj[ok].copy()
    denom = (traj.nbr_m1 - traj.nbr_p0)
    for i, y in enumerate(YEARS, start=1):
        traj[f"rri_{i}"] = (traj[y] - traj.nbr_p0) / denom
    traj["recovery_slope"] = [fit_slope(K, traj.loc[i, [f"rri_{j}" for j in range(1, 6)]
                                        ].to_numpy(dtype=float))
                              for i in traj.index]

    rri_cols = [f"rri_{j}" for j in range(1, 6)]
    log(f"  RRI 各年均值（fire / control）：")
    for j, y in enumerate(YEARS, start=1):
        a = traj.loc[traj.pixel_class == "fire", f"rri_{j}"].mean()
        b = traj.loc[traj.pixel_class == "control", f"rri_{j}"].mean()
        log(f"    第{j}年  fire {a:+.3f}   control {b:+.3f}   差值 {a-b:+.3f}")
    log("")
    log(f"  恢复斜率（RRI 对年的线性斜率，单位 /年）：")
    for cls in ["fire", "control"]:
        g = traj[(traj.pixel_class == cls) & traj.recovery_slope.notna()]
        log(f"    {cls:<8} n={len(g):6,}  中位 {g.recovery_slope.median():+.4f}  "
            f"均值 {g.recovery_slope.mean():+.4f}")

    # ---- 分带（学姐口径 0-60 / 60-150 / 150-300）----
    log("")
    log("-" * 84)
    log("距边缘分带：RRI 与恢复斜率（学姐分带 0-60 / 60-150 / 150-300 m）")
    log("-" * 84)
    edges = [0, 60, 150, 300, 1e9]
    labels = ["in 0-60", "in 60-150", "in 150-300", "in >300"]
    f = traj[traj.pixel_class == "fire"].copy()
    f["band"] = pd.cut(f.abs_dist_to_edge, edges, labels=labels, right=False)
    rows = []
    for b in labels:
        g = f[f.band == b]
        if not len(g):
            continue
        rows.append({
            "band": b, "n": len(g),
            "dist_median_m": round(float(g.abs_dist_to_edge.median())),
            "nbr_p0": round(float(g.nbr_p0.mean()), 4),
            "rri_1": round(float(g.rri_1.mean()), 4),
            "rri_3": round(float(g.rri_3.mean()), 4),
            "rri_5": round(float(g.rri_5.mean()), 4),
            "recovery_slope": round(float(g.recovery_slope.median()), 4),
            "n_patches": int(g.patch_id.nunique()),
        })
    bt = pd.DataFrame(rows)
    log(bt.to_string(index=False))
    bt.to_csv(OUT_TRAJ, index=False, encoding="utf-8-sig")
    log(f"\n已写出 {OUT_TRAJ}")

    # ---- 恢复斜率 ~ 距边缘距离（连续）----
    log("")
    log("-" * 84)
    log("恢复斜率 ~ 距边缘距离（连续），按斑块聚类 bootstrap")
    log("-" * 84)
    g = f.dropna(subset=["recovery_slope", "abs_dist_to_edge"])
    g = g[g.patch_id.notna() & (g.patch_id > 0)]
    x = g.abs_dist_to_edge.to_numpy(float)
    y = g.recovery_slope.to_numpy(float)
    pids = g.patch_id.to_numpy(int)
    log(f"  n = {len(g):,} 像元，斑块 {len(np.unique(pids))} 个")
    k, b = np.polyfit(x, y, 1)
    yhat = k * x + b
    r2 = 1 - ((y - yhat) ** 2).sum() / max(((y - y.mean()) ** 2).sum(), 1e-12)
    log(f"  斜率 {k:+.8f} /m（每 100 m {k*100:+.5f} /年）  R² = {r2:.4f}")
    idx_by = {p: np.where(pids == p)[0] for p in np.unique(pids)}
    boot = []
    for _ in range(600):
        pick = RNG.choice(list(idx_by), size=len(idx_by), replace=True)
        ii = np.concatenate([idx_by[p] for p in pick])
        if len(ii) < 20:
            continue
        kk, _ = np.polyfit(x[ii], y[ii], 1)
        if np.isfinite(kk):
            boot.append(kk)
    if len(boot) > 50:
        lo, hi = np.percentile(boot, [2.5, 97.5])
        log(f"  聚类 bootstrap 95% CI [{lo:+.8f}, {hi:+.8f}]  "
            f"{'排除 0（显著）' if (lo > 0 or hi < 0) else '含 0（不能确证）'}")
    else:
        log("  bootstrap 样本不足，跳过 CI")

    log("")
    log("-" * 84)
    log("判读要点")
    log("-" * 84)
    log("  1) 先看轨迹表：火烧像元应在 p0 出现明显跌幅，随后 p1..p5 回升；")
    log("     对照像元同期只应有小幅自然波动。若火烧像元 p0 跌幅很小，说明这批像元的火烧信号弱。")
    log("  2) 分带表看 RRI_5 与 recovery_slope 是否随距离单调变化：")
    log("     越靠内部恢复越慢 -> 边缘效应方向为'内部恢复慢'；反之则为'内部恢复快'。")
    log("  3) 连续斜率的 CI 才是正式结论；分带只用于画图。")

    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))
    print(f"\n（报告已写入 {OUT_TXT}）")


if __name__ == "__main__":
    main()
