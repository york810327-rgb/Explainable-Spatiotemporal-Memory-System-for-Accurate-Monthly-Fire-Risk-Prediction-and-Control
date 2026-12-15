# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 恢复快慢的两种算法（同一份 2003 数据试跑对比）  (p2_recovery_methods.py)

背景：学姐定的响应变量是「火后 1–5 年 NBR 轨迹估计恢复速度」，但没说具体算法。
两种算法都在这里实现并对比，供她拍板：

  方法 A（相对恢复指数 RRI）
      RRI_k = (nbr_pk - nbr_p0) / (nbr_m1 - nbr_p0)      k = 1..5
      每个像元对 RRI_k ~ k 拟合斜率 -> recovery_A（单位：1/年）
      含义：火后当年到第 k 年，恢复到了「火烧跌幅」的百分之多少
      缺点：**分母是火烧跌幅**。对照像元没有跌幅（2003 年只有 0.083），
            分母接近 0 -> RRI 数值乱跳，**该方法只能用于火烧像元**。

  方法 B（相对对照的赤字衰减）
      deficit_k = 对照像元第 k 年平均 NBR - 该像元第 k 年 NBR
      每个像元对 deficit_k ~ k 拟合斜率 -> recovery_B（单位：NBR/年，负值=赤字在缩小=在恢复）
      含义：相对「没有火烧时本该有的 NBR」还差多少，以及这个差距缩小的速度
      优点：对照像元参与了反事实基线的构建（抵消区域气候年际波动），
            且对火烧像元与对照像元都定义良好。

输出：
    gee_p2_data/p2_recovery_methods.txt
    gee_p2_data/p2_recovery_methods.csv   （每像元一行，两种方法并列）
"""

import os
import warnings
import numpy as np
import pandas as pd

warnings.simplefilter("ignore")

DATA_DIR = "gee_p2_data"
PIX = os.path.join(DATA_DIR, "P2_30m_2003_BLK1305_475_pixels_2003.csv")
MASTER = os.path.join(DATA_DIR, "p2_pixel_master.csv")
OUT_TXT = os.path.join(DATA_DIR, "p2_recovery_methods.txt")
OUT_CSV = os.path.join(DATA_DIR, "p2_recovery_methods.csv")

YEARS = ["nbr_p1", "nbr_p2", "nbr_p3", "nbr_p4", "nbr_p5"]
K = np.arange(1, 6)
MIN_POINTS = 4
RNG = np.random.default_rng(20261026)
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def slope_k(arr):
    m = np.isfinite(arr)
    if m.sum() < MIN_POINTS:
        return np.nan
    return float(np.polyfit(K[m], arr[m], 1)[0])


def main():
    px = pd.read_csv(PIX)
    mx = pd.read_csv(MASTER)[["pixel_key", "patch_id", "dist_to_edge"]].copy()
    mx["abs_dist"] = mx.dist_to_edge.abs()
    df = px.merge(mx, on="pixel_key", how="left")

    log("=" * 84)
    log("恢复快慢：两种算法的对比（2003 黑龙江东部事件）")
    log("=" * 84)
    log(f"像元 {len(df):,}（fire {int((df.pixel_class=='fire').sum()):,} / "
        f"control {int((df.pixel_class=='control').sum()):,}）")

    # ---------- 对照像元的逐年均值：方法 B 的反事实基线 ----------
    ctrl = df[df.pixel_class == "control"]
    base_cols = ["nbr_m1", "nbr_p0"] + YEARS
    ctrl_mean = {c: float(ctrl[c].mean()) for c in base_cols}
    log("")
    log("对照像元逐年平均值（方法 B 的反事实基线）：")
    for c in base_cols:
        log(f"  {c:<8} {ctrl_mean[c]:.4f}")

    # ---------- 方法 A：RRI ----------
    denom = df.nbr_m1 - df.nbr_p0
    rri = np.full((len(df), 5), np.nan)
    for i, c in enumerate(YEARS):
        rri[:, i] = (df[c].to_numpy(float) - df.nbr_p0.to_numpy(float)) / denom.to_numpy(float)
    df["recovery_A"] = [slope_k(rri[i]) for i in range(len(df))]
    # 方法 A 只在分母够大时才有意义
    df["A_valid"] = denom.abs() > 0.10

    # ---------- 方法 B：赤字衰减 ----------
    dfi = np.full((len(df), 5), np.nan)
    for i, c in enumerate(YEARS):
        dfi[:, i] = ctrl_mean[c] - df[c].to_numpy(float)
    df["deficit_p1"] = dfi[:, 0]
    df["deficit_p5"] = dfi[:, 4]
    df["recovery_B"] = [slope_k(dfi[i]) for i in range(len(df))]

    # ---------- 对照像元的自检（应该接近 0） ----------
    log("")
    log("-" * 84)
    log("方法 B 的自检：对照像元的赤字与恢复斜率应接近 0")
    log("-" * 84)
    for cls in ["control", "fire"]:
        g = df[df.pixel_class == cls]
        log(f"  {cls:<8} deficit_p1 均值 {g.deficit_p1.mean():+.4f}   "
            f"deficit_p5 均值 {g.deficit_p5.mean():+.4f}   "
            f"recovery_B 中位 {g.recovery_B.median():+.4f}")

    # ---------- 两种方法的相关性 ----------
    log("")
    log("-" * 84)
    log("两法一致性（仅火烧像元，且方法 A 分母足够大的像元）")
    log("-" * 84)
    f = df[(df.pixel_class == "fire") & df.A_valid].copy()
    f = f[f.recovery_A.notna() & f.recovery_B.notna()]
    if len(f) > 30:
        # 方法 A 越大 = 恢复越快；方法 B 越负 = 赤字缩小越快 = 恢复越快 -> 预期负相关
        r = np.corrcoef(f.recovery_A, f.recovery_B)[0, 1]
        log(f"  n = {len(f):,}   Pearson r = {r:+.3f}")
        log("  说明：方法 A 越大代表恢复越快；方法 B 越负代表恢复越快，")
        log("        因此两法应当**负相关**；若 r 接近 0，说明两者衡量的不是同一件事。")
    else:
        log("  样本不足")

    # ---------- 与距边缘距离的关系（这才决定用哪种方法做建模） ----------
    log("")
    log("-" * 84)
    log("与距边缘距离的关系（决定建模用哪一种）")
    log("-" * 84)
    for label, col, sign in [("方法 A（RRI 斜率）", "recovery_A", +1),
                             ("方法 B（赤字衰减）", "recovery_B", -1)]:
        g = df[(df.pixel_class == "fire") & df[col].notna() & df.abs_dist.notna()]
        g = g[g.patch_id > 0]
        if len(g) < 50:
            log(f"  {label}: 样本不足")
            continue
        x = g.abs_dist.to_numpy(float)
        y = (g[col].to_numpy(float) * sign)     # 统一成「越大=恢复越快」
        k, b = np.polyfit(x, y, 1)
        yhat = k * x + b
        r2 = 1 - ((y - yhat) ** 2).sum() / max(((y - y.mean()) ** 2).sum(), 1e-12)
        pids = g.patch_id.to_numpy(int)
        idx_by = {p: np.where(pids == p)[0] for p in np.unique(pids)}
        boot = []
        for _ in range(500):
            pick = RNG.choice(list(idx_by), size=len(idx_by), replace=True)
            ii = np.concatenate([idx_by[p] for p in pick])
            if len(ii) < 20:
                continue
            kk, _ = np.polyfit(x[ii], y[ii], 1)
            if np.isfinite(kk):
                boot.append(kk)
        lo, hi = (np.percentile(boot, [2.5, 97.5]) if len(boot) > 50 else (np.nan, np.nan))
        log(f"  {label}: n={len(g):,}  斜率 {k:+.6f}/m   R² {r2:.4f}   "
            f"95% CI [{lo:+.6f}, {hi:+.6f}]  "
            f"{'排除 0' if (lo > 0 or hi < 0) else '含 0'}")

    # ---------- 结论 ----------
    log("")
    log("=" * 84)
    log("结论与建议（供学姐拍板）")
    log("=" * 84)
    log("  1) 方法 A 的分母是火烧跌幅，对照像元分母≈0 -> 数值不稳定，")
    log("     只能用于火烧像元，且须设 |nbr_m1 - nbr_p0| > 0.10 的入选门槛；")
    log("  2) 方法 B 对两类像元都定义良好，且用对照均值抵消了区域气候年际波动，")
    log("     建议作为主算法，方法 A 作为敏感性对照；")
    log("  3) 两者相关性见上；若相关性弱，说明「恢复到火烧前水平的百分比」与")
    log("     「相对反事实的赤字衰减」衡量的不是同一件事，论文里必须明确写用哪一个。")

    out = df[["pixel_key", "pixel_class", "patch_id", "abs_dist",
              "nbr_m1", "nbr_p0", "nbr_p5",
              "deficit_p1", "deficit_p5", "recovery_A", "recovery_B", "A_valid"]]
    out.to_csv(OUT_CSV, index=False, encoding="utf-8-sig")
    log("")
    log(f"已写出 {OUT_CSV}（{len(out):,} 行）")

    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))
    print(f"（报告已写入 {OUT_TXT}）")


if __name__ == "__main__":
    main()
