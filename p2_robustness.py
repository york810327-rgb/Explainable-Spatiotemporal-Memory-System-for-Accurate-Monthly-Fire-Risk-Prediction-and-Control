# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 边缘梯度的稳健性检验（排除"混合像元伪影"）  (p2_robustness.py)

要排除的威胁：
    边缘 30 m 像元同时含烧过/未烧地面，光谱被稀释 -> dNBR 系统性偏低
    -> 可能伪造出"越往里烧得越重"的假梯度。

四个检验（从严到宽）：
    T1 像元级斜率（基准，n=4750）—— 已有：+0.001247 /m，R²=0.206
    T2 粗格聚合：90 m(3x3)、150 m(5x5) 块均值重算斜率
       —— 混合发生在 30 m 尺度；聚合成 90/150 m 后混合被平均掉，
          若梯度仍在，说明不是纯混合伪影
    T3 块内检验：只用最大斑块（patch 38，跨度 2760x1590 m，最大内部距离 228 m）
       单独拟合 —— 排除"斑块越大、内部越深、烧得越重"的斑块间混淆
    T4 按斑块聚类 bootstrap（1000 次）给斜率置信区间
       —— 像元不是独立样本，必须按斑块（簇）重抽样

输出：
    gee_p2_data/p2_robustness.txt
"""

import os
import numpy as np
import pandas as pd

DATA_DIR = "gee_p2_data"
PIX_CSV = os.path.join(DATA_DIR, "p2_pixel_master.csv")
REG_CSV = os.path.join(DATA_DIR, "p2_patch_registry.csv")
OUT_TXT = os.path.join(DATA_DIR, "p2_robustness.txt")

CELL_M = 30.0
RNG = np.random.default_rng(20261019)
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def slope(x, y):
    """返回 (斜率, 截距, R2)。"""
    if len(x) < 3:
        return np.nan, np.nan, np.nan
    k, b = np.polyfit(x, y, 1)
    yhat = k * x + b
    ss_res = float(((y - yhat) ** 2).sum())
    ss_tot = float(((y - y.mean()) ** 2).sum())
    return float(k), float(b), float(1 - ss_res / ss_tot) if ss_tot > 0 else np.nan


def main():
    pix = pd.read_csv(PIX_CSV)
    reg = pd.read_csv(REG_CSV)
    valid_ids = set(reg[(reg.passes_mmu_1ha) & (reg.mcd_cells_in_300m > 0)
                        & (reg.doy_span_ok)].patch_id.astype(int))
    f = pix[(pix.pixel_class == "fire") & (pix.patch_id.isin(valid_ids))].copy()
    log("=" * 80)
    log("P2 边缘梯度稳健性检验")
    log("=" * 80)
    log(f"参与检验的 fire 像元：{len(f):,}（{len(valid_ids)} 个有效斑块内）")
    log("")

    x0, y0 = f.x_m.min(), f.y_m.min()
    f["ix"] = ((f.x_m - x0) / CELL_M).round().astype(int)
    f["iy"] = ((f.y_m - y0) / CELL_M).round().astype(int)

    # ---------------------------------------------------------------- T1 像元级
    k1, b1, r1 = slope(f.dist_to_edge.to_numpy(), f.dnbr.to_numpy())
    log("-" * 80)
    log("T1 像元级斜率（基准）")
    log("-" * 80)
    log(f"  n = {len(f):,}  斜率 = {k1:+.6f} /m  （每 100 m {k1*100:+.3f}）  R² = {r1:.3f}")

    # ------------------------------------------------------- T2 粗格聚合
    log("")
    log("-" * 80)
    log("T2 粗格聚合（把混合效应平均掉）")
    log("-" * 80)
    log("  做法：块内候选像元的 dnbr 与 dist_to_edge 取均值；要求块内 >=5 个候选像元")
    for blk, label in [(3, "90 m (3x3)"), (5, "150 m (5x5)")]:
        g = f.copy()
        g["bx"] = g.ix // blk
        g["by"] = g.iy // blk
        agg = g.groupby(["bx", "by"]).agg(
            n=("dnbr", "size"),
            dnbr=("dnbr", "mean"),
            dist=("dist_to_edge", "mean"),
            patch=("patch_id", "nunique"),
        ).reset_index()
        agg = agg[agg.n >= 5]
        kk, bb, rr = slope(agg.dist.to_numpy(), agg.dnbr.to_numpy())
        log(f"  {label}：块数 {len(agg):,}（每块均值像元 {agg.n.mean():.1f}）  "
            f"斜率 = {kk:+.6f} /m（每 100 m {kk*100:+.3f}）  R² = {rr:.3f}")

    # ---------------------------------------------------------- T3 块内检验
    log("")
    log("-" * 80)
    log("T3 单个最大斑块内检验（排除斑块间混淆）")
    log("-" * 80)
    big = f[f.patch_id == 38]
    if len(big) > 50:
        kk, bb, rr = slope(big.dist_to_edge.to_numpy(), big.dnbr.to_numpy())
        log(f"  patch 38：n = {len(big):,}，dist 范围 {big.dist_to_edge.min():.0f}~"
            f"{big.dist_to_edge.max():.0f} m")
        log(f"    斜率 = {kk:+.6f} /m（每 100 m {kk*100:+.3f}）  R² = {rr:.3f}")
        # 分带均值（非参数核对）
        bands = [0, 30, 60, 90, 150, 1e9]
        for i in range(len(bands) - 1):
            s = big[(big.dist_to_edge >= bands[i]) & (big.dist_to_edge < bands[i + 1])]
            if len(s):
                log(f"    {bands[i]:3.0f}-{bands[i+1] if bands[i+1]<1e9 else 'inf':>4} m: "
                    f"n={len(s):4d}  dnbr 均值 {s.dnbr.mean():.3f}")
    else:
        log("  patch 38 像元太少，跳过")

    # ------------------------------------------- T4 按斑块聚类 bootstrap
    log("")
    log("-" * 80)
    log("T4 按斑块聚类 bootstrap（1000 次）")
    log("-" * 80)
    pids = f.patch_id.unique()
    boot = []
    for _ in range(1000):
        pick = RNG.choice(pids, size=len(pids), replace=True)
        parts = [f[f.patch_id == p] for p in pick]
        s = pd.concat(parts, ignore_index=True)
        kk, _, _ = slope(s.dist_to_edge.to_numpy(), s.dnbr.to_numpy())
        if np.isfinite(kk):
            boot.append(kk)
    boot = np.array(boot)
    lo, hi = np.percentile(boot, [2.5, 97.5])
    log(f"  斜率中位 {np.median(boot):+.6f} /m，95% CI [{lo:+.6f}, {hi:+.6f}]")
    log(f"  CI 是否排除 0：{'是（梯度显著）' if lo > 0 or hi < 0 else '否（不能排除 0）'}")

    # ---------------------------------------------------------------- 结论
    log("")
    log("=" * 80)
    log("结论")
    log("=" * 80)
    verdict = []
    verdict.append(f"像元级斜率 {k1:+.6f}/m（每 100 m {k1*100:+.3f}，R² {r1:.2f}）")
    verdict.append("粗格聚合后斜率是否保持同号同量级：见 T2")
    verdict.append(f"块内检验（patch 38）：见 T3")
    verdict.append(f"聚类 bootstrap 95% CI [{lo:+.6f}, {hi:+.6f}]，"
                   f"{'排除 0' if (lo > 0 or hi < 0) else '未排除 0'}")
    for v in verdict:
        log("  - " + v)
    log("")
    log("  判读：若 T2（90/150 m）与 T3（块内）斜率仍显著为正、且 T4 的 CI 排除 0，")
    log("        则可认为梯度不是 30 m 混合像元伪影，可以进入论文主分析。")
    log("        若 T2 或 T3 塌到 0，则边缘效应必须改用更粗的分辨率或")
    log("        '距 MCD 事件边界距离' 来定义。")

    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))
    print(f"\n（报告已写入 {OUT_TXT}）")


if __name__ == "__main__":
    main()
