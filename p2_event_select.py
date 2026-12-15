# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 事件筛选批量工具  (p2_event_select.py)

输入：
    gee_p2_data/P2_event_scan_v3.csv        全国扫描结果（3° 格 × 年，含 burned_frac）
    gee_p2_data/p2_sample_feasibility_audit.csv  （可选）已实测的恢复可行性，用于交叉核对

输出：
    gee_p2_data/p2_event_candidates.csv     排序后的候选事件清单
    gee_p2_data/p2_event_candidates_EVENTS.txt  可直接粘进 v9 的 EVENTS 数组

为什么要有这个工具：
    之前每次挑事件都是手写，容易漏、也容易忘掉门槛。把"面积门槛 + 排序 +
    生成 GEE 参数"固化成脚本，队友换数据也能一键重跑。

门槛（写进论文的样本框）：
    burned_km2 >= MIN_KM2        事件规模够（默认 20 km²）
    lat 在 MIN_LAT..MAX_LAT      排除境外热带（缅甸/老挝）与高纬境外（俄罗斯）误入
    同一年同一格只保留一条

用法：
    python p2_event_select.py [扫描CSV路径] [--min-km2 20] [--top 40]
"""

import os
import sys
import numpy as np
import pandas as pd

DATA_DIR = "gee_p2_data"
DEFAULT_SCAN = os.path.join(DATA_DIR, "P2_event_scan_v3.csv")
OUT_CSV = os.path.join(DATA_DIR, "p2_event_candidates.csv")
OUT_ARRAY = os.path.join(DATA_DIR, "p2_event_candidates_EVENTS.txt")

MIN_KM2 = 20.0
TOP_N = 40
# 3° 格中心落在这个纬度带内才认为是中国境内事件
MIN_LAT, MAX_LAT = 21.0, 53.5
# 3° 格面积（km²）：经向 3×111.32×cos(lat)，纬向 3×110.57
def cell_area_km2(lat0):
    return (3 * 111.32 * np.cos(np.deg2rad(lat0 + 1.5))) * (3 * 110.57)


def main():
    scan = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else DEFAULT_SCAN
    args = sys.argv[1:]
    global MIN_KM2, TOP_N
    if "--min-km2" in args:
        MIN_KM2 = float(args[args.index("--min-km2") + 1])
    if "--top" in args:
        TOP_N = int(args[args.index("--top") + 1])

    print("=" * 84)
    print("P2 事件筛选（批量工具）")
    print("=" * 84)
    if not os.path.exists(scan):
        sys.exit(f"找不到扫描结果：{scan}")

    d = pd.read_csv(scan)
    print(f"读入扫描表：{len(d):,} 行  ({scan})")
    if "burned_frac" not in d.columns:
        sys.exit("扫描表缺少 burned_frac 列")

    # 本地算面积（GEE 只出比例，面积在这里算，避免 GEE 里做乘除）
    d["cell_km2"] = cell_area_km2(d.cell_lat.to_numpy(float))
    d["burned_km2"] = d.burned_frac * d.cell_km2

    n0 = len(d)
    d = d[(d.burned_km2 >= MIN_KM2) &
          (d.cell_lat >= MIN_LAT) & (d.cell_lat <= MAX_LAT)]
    print(f"面积门槛 {MIN_KM2} km² + 纬度带 {MIN_LAT}–{MAX_LAT}：{len(d):,} / {n0:,} 行保留")

    # 同格同年去重（保留面积最大的那条）
    d = d.sort_values("burned_km2", ascending=False)
    d = d.drop_duplicates(subset=["cid", "fire_year"], keep="first")

    # 排序：先按面积
    cand = d.sort_values("burned_km2", ascending=False).reset_index(drop=True)
    cand["rank"] = np.arange(1, len(cand) + 1)
    cand["block_lon"] = cand.cell_lon + 1.5      # 3° 格中心
    cand["block_lat"] = cand.cell_lat + 1.5
    cand["event_id"] = ("EV" + cand.fire_year.astype(int).astype(str) + "_" +
                        cand.block_lon.astype(int).astype(str) + "_" +
                        cand.block_lat.astype(int).astype(str))

    cand.to_csv(OUT_CSV, index=False, encoding="utf-8-sig")
    print(f"\n候选事件：{len(cand):,} 个 -> {OUT_CSV}")
    print()
    print(cand.head(20)[["rank", "event_id", "cell_lon", "cell_lat",
                         "fire_year", "burned_frac", "burned_km2"]].round(4).to_string(index=False))

    # ---- 生成可粘贴的 EVENTS 数组 ----
    top = cand.head(TOP_N)
    lines = []
    lines.append("// 由 p2_event_select.py 自动生成；火月需先用 v9 的 T1（mcd_counts）确认，")
    lines.append("// 这里默认 [3, 4]（春季火），若 T1 显示别的月份请改。")
    lines.append("var EVENTS = [")
    for i, r in enumerate(top.itertuples()):
        comma = "," if i < len(top) - 1 else ""
        lines.append("  { year: %d, lon: %.1f, lat: %.1f, months: [3, 4] }%s   // %s  %.0f km²"
                     % (r.fire_year, r.block_lon, r.block_lat, comma, r.event_id, r.burned_km2))
    lines.append("];")
    with open(OUT_ARRAY, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))
    print(f"\n已写出可直接粘贴的 EVENTS 数组（前 {len(top)} 个）-> {OUT_ARRAY}")
    print()
    print("\n".join(lines[:8]) + ("\n  ..." if len(lines) > 8 else ""))

    print()
    print("-" * 84)
    print("提醒")
    print("-" * 84)
    print("  1) 面积只能做粗排序：3° 格里可能混着许多小火灾（已知偏差），")
    print("     最终事件必须再用「连片性 + 恢复轨迹」筛一遍；")
    print("  2) 若扫描脚本未加 .clip(china)，境外格（缅甸/老挝/俄罗斯）会混进来，")
    print("     本工具已用纬度带做粗略拦截，但正解是修脚本；")
    print("  3) 相邻的候选可能是同一场火（3° 格相邻），合并前先看 block 距离。")


if __name__ == "__main__":
    main()
