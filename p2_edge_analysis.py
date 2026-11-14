# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 距边缘梯度分析 + 建模输入表  (p2_edge_analysis.py)

输入（p2_local_build.py 的输出）：
    gee_p2_data/p2_patch_registry.csv
    gee_p2_data/p2_pixel_master.csv

输出：
    gee_p2_data/p2_edge_bands.csv     距边缘分带的统计（场内 5 带 + 场外 3 带）
    gee_p2_data/p2_model_input.csv    Cox/GAM 输入表（每像元一行，含斑块属性与分带）

分析设计（依据实测形态，不是拍脑袋）：
    本项目 6,024 个候选像元里只有 1.9% 距边缘 >=150 m，57% 本身就是边界像元，
    斑块长宽比 1.4-4.8 —— 这一带的火烧迹地是"边缘主导"的细长/枝状形态。
    所以不采用"核心 vs 边缘"二分组，而用**连续的距边缘梯度**：
        场内：0-30 / 30-60 / 60-90 / 90-150 / >150 m
        场外：300-600 / 600-1000 / 1000-1500 m
    这样可用样本从 115 个核心像元扩大到全部 10,721 个像元。
"""

import os
import numpy as np
import pandas as pd

DATA_DIR = "gee_p2_data"
REG_CSV = os.path.join(DATA_DIR, "p2_patch_registry.csv")
PIX_CSV = os.path.join(DATA_DIR, "p2_pixel_master.csv")
OUT_BANDS = os.path.join(DATA_DIR, "p2_edge_bands.csv")
OUT_MODEL = os.path.join(DATA_DIR, "p2_model_input.csv")

# 场内分带（米）；场外分带取绝对值
INSIDE_BANDS = [(0, 30), (30, 60), (60, 90), (90, 150), (150, 1e9)]
OUTSIDE_BANDS = [(300, 600), (600, 1000), (1000, 1500)]


def band_label(d, bands, prefix):
    a = abs(d)
    for lo, hi in bands:
        if lo <= a < hi:
            return f"{prefix}{lo:g}-{hi:g}"
    return f"{prefix}other"


def main():
    reg = pd.read_csv(REG_CSV)
    pix = pd.read_csv(PIX_CSV)
    print("=" * 78)
    print("P2 距边缘梯度分析")
    print("=" * 78)
    print(f"输入：斑块 {len(reg)} 行，像元 {len(pix):,} 行")

    # ---- 合格斑块：过 1 ha MMU + 有 MCD 事件证据 + DOY 跨度合格 ----
    ok = reg[(reg.passes_mmu_1ha) &
             (reg.mcd_cells_in_300m > 0) &
             (reg.doy_span_ok)]
    print(f"\n合格斑块（>=1 ha + 有 MCD 证据 + DOY 跨度<={45} 天）：{len(ok)} 个")
    if len(ok):
        print(ok[["patch_id", "area_ha", "dnbr_p50", "core150_pixels",
                  "max_dist_to_edge_m", "mcd_cells_in_300m",
                  "burn_doy_p50", "doy_span"]].to_string(index=False))

    ok_ids = set(ok.patch_id.astype(int).tolist())

    # ---- 只保留：合格斑块内的 fire 像元 + 全部 control 像元 ----
    pix = pix.copy()
    pix["patch_id"] = pix.patch_id.fillna(0).astype(int)
    is_fire = pix.pixel_class == "fire"
    keep = (~is_fire) | pix.patch_id.isin(ok_ids)
    sub = pix[keep].copy()
    print(f"\n参与分析的像元：{len(sub):,}"
          f"（fire {int((sub.pixel_class=='fire').sum()):,}，"
          f"control {int((sub.pixel_class=='control').sum()):,}）")

    # ---- 分带 ----
    sub["band"] = [
        band_label(d, INSIDE_BANDS, "in_") if c == "fire" else band_label(d, OUTSIDE_BANDS, "out_")
        for d, c in zip(sub.dist_to_edge, sub.pixel_class)
    ]
    sub["side"] = np.where(sub.pixel_class == "fire", "inside", "outside")

    order = [f"in_{lo:g}-{hi:g}" for lo, hi in INSIDE_BANDS] + \
            [f"out_{lo:g}-{hi:g}" for lo, hi in OUTSIDE_BANDS]

    # ---- 分带统计 ----
    rows = []
    for b in order:
        g = sub[sub.band == b]
        if not len(g):
            continue
        rows.append({
            "band": b,
            "side": "inside" if b.startswith("in_") else "outside",
            "n_pixels": len(g),
            "area_ha": round(len(g) * 0.09, 1),
            "dist_median_m": round(float(np.abs(g.dist_to_edge).median()), 0),
            "dnbr_mean": round(float(g.dnbr.mean()), 4),
            "dnbr_p50": round(float(g.dnbr.median()), 4),
            "dnbr_p90": round(float(g.dnbr.quantile(0.9)), 4),
            "baseline_obs_median": float(g.baseline_obs.median()),
            "post_obs_median": float(g.post_obs.median()),
            "n_patches": int(g.patch_id.nunique()) if b.startswith("in_") else 0,
        })
    bands = pd.DataFrame(rows)
    print("\n" + "-" * 78)
    print("【距边缘分带统计】")
    print("-" * 78)
    print(bands.to_string(index=False))
    bands.to_csv(OUT_BANDS, index=False, encoding="utf-8-sig")
    print(f"\n已写出 {OUT_BANDS}")

    # ---- 场内梯度拟合：dnbr ~ dist_to_edge ----
    ins = sub[sub.side == "inside"]
    if len(ins) > 30:
        x = ins.dist_to_edge.to_numpy()
        y = ins.dnbr.to_numpy()
        coef = np.polyfit(x, y, 1)
        yhat = np.polyval(coef, x)
        ss_res = float(((y - yhat) ** 2).sum())
        ss_tot = float(((y - y.mean()) ** 2).sum())
        r2 = 1 - ss_res / ss_tot if ss_tot > 0 else float("nan")
        print("\n" + "-" * 78)
        print("【场内梯度拟合：dnbr = a + b * dist_to_edge】")
        print("-" * 78)
        print(f"  n = {len(ins):,} 像元")
        print(f"  b = {coef[0]:+.6f} /m   （每深入 100 m，dnbr 变化 {coef[0]*100:+.3f}）")
        print(f"  a = {coef[1]:.4f}")
        print(f"  R² = {r2:.4f}")
        # 分带均值做非参数核对（避免线性假设）
        inside_bands = bands[bands.side == "inside"]
        if len(inside_bands) >= 3:
            print("  分带均值核对：" + "  ".join(
                f"{r.band}:{r.dnbr_mean:.3f}" for r in inside_bands.itertuples()))

    # ---- 建模输入表 ----
    reg_small = reg[["patch_id", "area_ha", "dnbr_p50", "core150_pixels",
                     "max_dist_to_edge_m", "span_x_m", "span_y_m",
                     "mcd_cells_in_300m", "burn_doy_p50", "doy_span",
                     "passes_mmu_1ha", "passes_edge_analysis"]].copy()
    model = sub.merge(reg_small, on="patch_id", how="left")
    model["abs_dist_to_edge"] = model.dist_to_edge.abs()
    model["is_core150"] = (model.abs_dist_to_edge >= 150) & (model.side == "inside")
    # 响应变量占位（当前导出里没有恢复/风险响应，见下方说明）
    model["response_placeholder"] = np.nan
    cols = ["pixel_key", "pixel_class", "side", "band", "patch_id", "block_id",
            "lon", "lat", "x_m", "y_m", "dist_to_edge", "abs_dist_to_edge",
            "is_core150", "dnbr", "baseline_obs", "post_obs",
            "area_ha", "dnbr_p50", "span_x_m", "span_y_m",
            "mcd_cells_in_300m", "burn_doy_p50", "doy_span",
            "passes_edge_analysis", "response_placeholder"]
    model = model[[c for c in cols if c in model.columns]]
    model.to_csv(OUT_MODEL, index=False, encoding="utf-8-sig")
    print(f"\n已写出 {OUT_MODEL}  ({len(model):,} 行, {len(model.columns)} 列)")

    print("\n" + "-" * 78)
    print("【重要缺口】")
    print("-" * 78)
    print("  response_placeholder 为空：当前 GEE 导出里只有 dnbr / obs / 坐标，")
    print("  **没有任何恢复或风险响应变量**。距边缘效应的因变量（如火烧后逐年")
    print("  NBR/NDVI 恢复速率、或次年复燃概率）需要再补一次 GEE 导出，" )
    print("  这是「边缘效应」能不能做出来的决定性输入。")


if __name__ == "__main__":
    main()
