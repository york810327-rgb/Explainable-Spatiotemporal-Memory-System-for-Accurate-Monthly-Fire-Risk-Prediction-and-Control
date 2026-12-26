# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 单场火界定（本地 BFS）：把 3° 候选格里的"整片火区"拆成单场火

输入：gee_p2_data/P2_candidate_subcells.csv（cand, sub_lon, sub_lat, burn_frac）
输出：gee_p2_data/p2_fire_complexes.csv        每场火一行（跨候选合并后）
      gee_p2_data/p2_candidate_complex_summary.csv  每个候选：主火场 + 火场数 + 是否与别的候选共场
      gee_p2_data/p2_complex_report.txt
"""
import os
import numpy as np
import pandas as pd
from collections import deque

SRC = "gee_p2_data/P2_candidate_subcells.csv"
OUT_C = "gee_p2_data/p2_fire_complexes.csv"
OUT_S = "gee_p2_data/p2_candidate_complex_summary.csv"
OUT_T = "gee_p2_data/p2_complex_report.txt"
SUB = 0.25
MIN_FRAC = 0.02          # 子格过火比例门槛（低于此视为噪声，不参与聚类）
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def sub_cell_area(lat):
    """0.25° 子格面积（km²）"""
    return (SUB * 111.32 * np.cos(np.deg2rad(lat + SUB / 2))) * (SUB * 110.57)


def main():
    d = pd.read_csv(SRC)
    log("=" * 88)
    log("单场火界定（BFS on 0.25° 子格）")
    log("=" * 88)
    log(f"输入 {len(d):,} 行，候选 {d.cand.nunique()} 个，子格 {d.sub_lon.nunique()}×{d.sub_lat.nunique()} 网格")
    log(f"聚类门槛：子格 burn_frac >= {MIN_FRAC}")

    # 只保留有火的子格
    d = d[d.burn_frac.notna() & (d.burn_frac >= MIN_FRAC)].copy()
    log(f"有效（有火）子格：{len(d):,}")

    # 全局按 (cand, row, col) 索引；同年才可能连成一场火
    d["row"] = np.rint(d.sub_lat / SUB).astype(int)
    d["col"] = np.rint(d.sub_lon / SUB).astype(int)

    # 先按 cand 建图，再跨 cand 合并（同 year 且相邻 = 同一场）
    # 用全局字典：key = (row, col)；值为该处涉及的候选集合
    cells = {}
    for r in d.itertuples():
        k = (r.row, r.col)
        cells.setdefault(k, []).append(r)

    log("")
    log("提示：候选之间的合并按「同年 + 子格相邻」判定；不同年的火不可能一场。")
    log("")

    # ---- 按年份分组做 BFS（仅同年合并）----
    # 由于同一 (row,col) 可能出现在多个候选，先记录每个 (row,col) 出现的年份集合
    year_of_cand = d.groupby("cand").fire_year.first() if "fire_year" in d.columns else None

    # 若没有 fire_year 列，按候选名解析年份（EV2004_98_22 -> 2004）
    def cand_year(name):
        try:
            return int(name[2:6])
        except Exception:
            return -1

    d["year"] = d.cand.map(cand_year)

    # BFS 按年分图
    comps = []
    visited = set()
    idx = d.set_index(["year", "row", "col"])
    keys_by_year = {}
    for (y, row, col) in idx.index:
        keys_by_year.setdefault(y, set()).add((row, col))

    for y, keys in keys_by_year.items():
        seen = set()
        for k0 in keys:
            if k0 in seen:
                continue
            q = deque([k0])
            seen.add(k0)
            members = []
            while q:
                rr, cc = q.popleft()
                members.append((rr, cc))
                for dr in (-1, 0, 1):
                    for dc in (-1, 0, 1):
                        if dr == 0 and dc == 0:
                            continue
                        nk = (rr + dr, cc + dc)
                        if nk in keys and nk not in seen:
                            seen.add(nk)
                            q.append(nk)
            comps.append({"year": y, "members": members})

    log(f"BFS 得到的火场（complex）数量：{len(comps)}")

    # ---- 每个 complex 的属性 ----
    rows = []
    for i, c in enumerate(comps, start=1):
        sub = d[(d.year == c["year"]) & d.apply(lambda x: (x.row, x.col) in set(c["members"]), axis=1)]
        if len(sub) == 0:
            continue
        # 去重（同一子格被多个候选覆盖时只算一次）
        sub = sub.sort_values("burn_frac", ascending=False).drop_duplicates(["row", "col"])
        area = float((sub.burn_frac * sub.apply(lambda x: sub_cell_area(x.sub_lat), axis=1)).sum())
        cen_lon = float((sub.sub_lon * sub.burn_frac).sum() / sub.burn_frac.sum())
        cen_lat = float((sub.sub_lat * sub.burn_frac).sum() / sub.burn_frac.sum())
        cands = sorted(set(sub.cand))
        rows.append({
            "complex_id": f"C{c['year']}_{i:03d}",
            "year": int(c["year"]),
            "n_subcells": len(sub),
            "area_km2": round(area, 1),
            "centroid_lon": round(cen_lon, 2),
            "centroid_lat": round(cen_lat, 2),
            "n_candidates_touching": len(cands),
            "candidates": "|".join(cands),
        })

    comp = pd.DataFrame(rows).sort_values("area_km2", ascending=False).reset_index(drop=True)
    comp.insert(0, "rank", np.arange(1, len(comp) + 1))
    comp.to_csv(OUT_C, index=False, encoding="utf-8-sig")

    log("")
    log("=== 最大的 20 场火 ===")
    log(comp.head(20)[["rank", "complex_id", "year", "area_km2", "n_subcells",
                       "n_candidates_touching", "candidates"]].to_string(index=False))

    # ---- 每个候选的汇总 ----
    sums = []
    for cand, g in d.groupby("cand"):
        # 该候选涉及的 complex（取该候选有火的子格所在的 complex）
        hit = comp[comp.candidates.str.contains(cand, regex=False, na=False)]
        main = hit.sort_values("area_km2", ascending=False).head(1)
        sums.append({
            "cand": cand,
            "year": int(g.year.iloc[0]),
            "n_complex": len(hit),
            "main_complex": main.complex_id.iloc[0] if len(main) else "",
            "main_area_km2": float(main.area_km2.iloc[0]) if len(main) else np.nan,
            "shared_with": main.candidates.iloc[0] if len(main) else "",
            "verdict": ("与其他候选共场" if (len(main) and "|" in str(main.candidates.iloc[0]))
                        else "独立火场候选"),
        })
    summary = pd.DataFrame(sums).sort_values("main_area_km2", ascending=False).reset_index(drop=True)
    summary.insert(0, "rank", np.arange(1, len(summary) + 1))
    summary.to_csv(OUT_S, index=False, encoding="utf-8-sig")

    log("")
    log("=== 每个候选的主火场（前 20）===")
    log(summary.head(20)[["rank", "cand", "year", "main_complex", "main_area_km2",
                          "n_complex", "verdict"]].to_string(index=False))

    n_shared = int((summary.verdict == "与其他候选共场").sum())
    log("")
    log("=" * 88)
    log(f"结论：{len(summary)} 个候选中，{n_shared} 个与别的候选共用一场火（需合并/剔除），"
        f"{len(summary) - n_shared} 个为独立火场候选")
    log(f"输出：{OUT_C} / {OUT_S}")

    with open(OUT_T, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))


if __name__ == "__main__":
    main()
