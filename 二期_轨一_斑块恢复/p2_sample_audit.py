# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 样本可行性审计表（学姐要求的交付物）  (p2_sample_audit.py)

回答的问题：
    不能只看像元数量。真正决定"能不能做论文级边缘效应分析"的是：
      多少独立事件 / 多少不同面积的斑块 / 多少斑块有可辨识的内部距离梯度。

关键口径（必须写进论文，避免混淆）：
    MCD 格数    = MCD64A1 的 500 m 过火像元数（1 格 = 0.25 km²），**不是斑块数、也不是事件数**
    斑块数      = 本地 8 邻域 BFS 在 30 m 候选像元上聚出的连通体
    有效斑块    = 面积 >= 1 ha ∧ 300 m 内有 MCD 事件证据 ∧ DOY 跨度 <= 45 天
    可辨识梯度  = 该斑块的最大内部距离（max_dist_to_edge）达到 60 / 90 / 150 m

火后五年覆盖的硬约束：
    研究期 2001-2019，要求火后第 1-5 年都有 Landsat → 火年 <= 2019 - 5 = 2014。
    因此 2015 年及以后的事件无法用于 5 年恢复轨迹，必须排除。

输出：
    gee_p2_data/p2_sample_feasibility_audit.csv
"""

import os
import pandas as pd
import numpy as np

DATA_DIR = "gee_p2_data"
CAT_CSV = os.path.join(DATA_DIR, "P2_fire_block_catalog.csv")
REG_CSV = os.path.join(DATA_DIR, "p2_patch_registry.csv")
OUT_CSV = os.path.join(DATA_DIR, "p2_sample_feasibility_audit.csv")

STUDY_END = 2019
POST_YEARS = 5
MAX_FIRE_YEAR = STUDY_END - POST_YEARS      # 2014
MIN_MCD_CELLS = 40                          # 事件筛选门槛：至少 40 个 500 m 过火格（10 km²）
GRADIENT_THRESHOLDS = [60, 90, 150]


def main():
    cat = pd.read_csv(CAT_CSV)
    reg = pd.read_csv(REG_CSV)

    # ---- 2003 事件：用实测的斑块统计 ----
    valid = reg[(reg.passes_mmu_1ha) &
                (reg.mcd_cells_in_300m > 0) &
                (reg.doy_span_ok)]
    measured = {
        "total_patches": len(reg),
        "patches_ge_1ha": int(reg.passes_mmu_1ha.sum()),
        "valid_patches": len(valid),
        "valid_patches_ge_9ha": int((valid.area_ha >= 9).sum()),
        "doy_span": float(reg.doy_span.dropna().max()) if reg.doy_span.notna().any() else np.nan,
    }
    for t in GRADIENT_THRESHOLDS:
        measured[f"valid_ge_{t}m"] = int((valid.max_dist_to_edge_m >= t).sum())

    # ---- 候选事件：火年 <= 2014 且 MCD 格数 >= 门槛 ----
    cand = cat[(cat.year <= MAX_FIRE_YEAR) & (cat.forest_cells >= MIN_MCD_CELLS)].copy()
    cand = cand.sort_values("forest_cells", ascending=False)

    rows = []
    for _, x in cand.iterrows():
        eid = f"EV{int(x.year)}_BLK{int(round(x.block_lon*10))}_{int(round(x.block_lat*10))}"
        is_2003 = (int(x.year) == 2003 and abs(x.block_lon - 130.5) < 1e-6
                   and abs(x.block_lat - 47.5) < 1e-6)
        row = {
            "event_id": eid,
            "fire_year": int(x.year),
            "block_lon": x.block_lon,
            "block_lat": x.block_lat,
            "mcd_cells_500m": int(x.forest_cells),
            "mcd_km2": round(float(x.forest_cells) * 0.25, 1),
            "forest_contiguity_peak": round(float(x.forest_contiguity_peak), 3),
            "post_years_available": int(min(POST_YEARS, STUDY_END - int(x.year))),
            "post_window": f"{int(x.year)+1}-{int(x.year)+POST_YEARS}",
            "geo_ok_5yr": bool(int(x.year) + POST_YEARS <= STUDY_END),
            "total_patches": measured["total_patches"] if is_2003 else "待统计",
            "patches_ge_1ha": measured["patches_ge_1ha"] if is_2003 else "待统计",
            "valid_patches": measured["valid_patches"] if is_2003 else "待统计",
            "valid_patches_ge_9ha": measured["valid_patches_ge_9ha"] if is_2003 else "待统计",
            "max_doy_span_days": round(measured["doy_span"], 1) if is_2003 else "待统计",
            "valid_ge_60m": measured["valid_ge_60m"] if is_2003 else "待统计",
            "valid_ge_90m": measured["valid_ge_90m"] if is_2003 else "待统计",
            "valid_ge_150m": measured["valid_ge_150m"] if is_2003 else "待统计",
            "status": "已实测" if is_2003 else "待跑 v8",
        }
        rows.append(row)

    audit = pd.DataFrame(rows)
    audit.to_csv(OUT_CSV, index=False, encoding="utf-8-sig")

    print("=" * 100)
    print("P2 样本可行性审计表")
    print("=" * 100)
    print(f"筛选条件：火年 <= {MAX_FIRE_YEAR}（需火后 {POST_YEARS} 年 Landsat）"
          f" 且 MCD 过火格数 >= {MIN_MCD_CELLS}（{MIN_MCD_CELLS*0.25:.0f} km²）")
    print(f"候选事件数：{len(audit)}")
    print()
    show = ["event_id", "fire_year", "mcd_cells_500m", "mcd_km2", "forest_contiguity_peak",
            "post_window", "valid_patches", "valid_patches_ge_9ha",
            "valid_ge_60m", "valid_ge_90m", "valid_ge_150m", "status"]
    print(audit[show].to_string(index=False))
    print()
    print(f"已写出：{OUT_CSV}")
    print()
    print("=" * 100)
    print("口径说明（务必写进论文，防止把像元数当事件级重复）")
    print("=" * 100)
    print("  MCD 格数  = 500 m 过火像元数（1 格 = 0.25 km²），不是斑块数、也不是事件数")
    print("  斑块数    = 30 m 候选像元上的 8 邻域连通体数")
    print("  有效斑块  = >=1 ha ∧ 300 m 内有 MCD 事件证据 ∧ DOY 跨度 <=45 天")
    print("  可辨识梯度= 斑块最大内部距离达到 60/90/150 m 的个数")
    print()
    print("  => 2003 事件真正的样本量：27 个有效斑块，其中")
    print(f"       12 个内部距离 >=60 m、6 个 >=90 m、3 个 >=150 m")
    print("     即：能同时辨识'距边缘 60/90/150 m'三级梯度的斑块只有 3 个。")
    print("     这是 1 个事件。若其他事件同量级，8 个事件约 20-25 个可用斑块——")
    print("     这属于 学姐 所说的'探索性研究'量级，而不是确证性研究。")


if __name__ == "__main__":
    main()
