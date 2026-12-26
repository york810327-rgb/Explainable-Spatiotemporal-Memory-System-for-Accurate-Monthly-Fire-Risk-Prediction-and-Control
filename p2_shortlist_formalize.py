# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 正式短名单生成 + 四字段口径统一

输入（gee_p2_data/）：
  p2_event_shortlist_v2.csv          29 个候选（筛查清单）
  p2_candidate_complex_summary.csv   单场火界定：每个候选的主火场 / 是否共场（仅 25 个有火候选）
  p2_event_candidates.csv            候选总表（含 MCD 指标 + 单场火字段）
  P2_candidate_metrics.csv           29 个候选的 MCD 侧指标原始表

输出（gee_p2_data/）：
  p2_event_shortlist_v2.csv          回填 independence_flag（独立 / 共场 / 无有效火）
  p2_event_shortlist_v3.csv          29 个候选的完整判读（独立性 + 正式短名单状态 + MCD 覆盖率状态）
  p2_event_shortlist_formal.csv      正式短名单：18 个独立火场候选（供分析与补充 MCD 覆盖率用）
  p2_event_candidates.csv            删掉与 forest_burn_rate 重复的 forest_share，回填独立性
  P2_candidate_metrics.csv           forest_share -> forest_burn_rate（口径：n_burn_cells / n_forest_cells）

说明：
  · forest_burn_rate = n_burn_cells / n_forest_cells，即「森林被烧掉的比例」，不是过火区里森林占比。
  · MCD 覆盖率（查漏判）需要 Landsat dNBR ∩ MCD（口径同 gee_p2_threshold_metrics_v2.js），
    MCD 侧单独算不出，本轮 29 个候选均未交；建议只对最终进入分析的 2–3 场补算。
  · 独立性判定来自 0.25° 子格 BFS（门槛 burn_frac >= 0.02，同年 + 相邻 = 同一场火）。
"""
import pandas as pd

SHORTLIST = "gee_p2_data/p2_event_shortlist_v2.csv"
CAND = "gee_p2_data/p2_event_candidates.csv"
COMPLEX = "gee_p2_data/p2_candidate_complex_summary.csv"
METRICS = "gee_p2_data/P2_candidate_metrics.csv"
OUT_V3 = "gee_p2_data/p2_event_shortlist_v3.csv"
OUT_FORMAL = "gee_p2_data/p2_event_shortlist_formal.csv"

NO_FIRE = "无有效火（子格过火比例<0.02）"
MCD_STATUS = "未交（待对最终 2–3 场补算）"
FORMAL_STATUS = "正式短名单（独立火场候选）"
SHARED_STATUS = "待合并（与其他候选共场）"
DROP_STATUS = "剔除（无有效火）"


def main():
    s = pd.read_csv(SHORTLIST)
    c = pd.read_csv(COMPLEX)
    m = c[["cand", "n_complex", "main_complex", "main_area_km2", "verdict"]]
    d = s.merge(m, left_on="event_id", right_on="cand", how="left").drop(columns=["cand"])

    d["independence_flag"] = d["verdict"].fillna(NO_FIRE)
    d["shortlist_status"] = SHARED_STATUS
    d.loc[d["independence_flag"] == "独立火场候选", "shortlist_status"] = FORMAL_STATUS
    d.loc[d["independence_flag"] == NO_FIRE, "shortlist_status"] = DROP_STATUS
    d["mcd_coverage_status"] = MCD_STATUS

    # v2：回填独立性标记（保留原 29 行筛查清单）
    flag_map = dict(zip(d["event_id"], d["independence_flag"]))
    s2 = s.copy()
    s2["independence_flag"] = s2["event_id"].map(flag_map)
    s2.to_csv(SHORTLIST, index=False, encoding="utf-8-sig")

    # v3：29 个候选的完整判读
    v3 = d.drop(columns=["verdict"]).copy()
    v3["n_complex"] = v3["n_complex"].astype("Int64")
    cols = ["rank", "event_id", "fire_year", "block_lon", "block_lat", "region",
            "burned_km2", "forest_burn_rate", "cropland_nbhd", "landsat",
            "independence_flag", "main_complex", "main_area_km2", "n_complex",
            "shortlist_status", "mcd_coverage_status"]
    v3 = v3[cols]
    v3.to_csv(OUT_V3, index=False, encoding="utf-8-sig")

    # 正式短名单：18 个独立火场候选，按原筛查排名保留 screening_rank，另给 formal_rank
    formal = v3[v3["independence_flag"] == "独立火场候选"].copy().reset_index(drop=True)
    formal.insert(0, "formal_rank", range(1, len(formal) + 1))
    formal = formal.rename(columns={"rank": "screening_rank"})
    formal.to_csv(OUT_FORMAL, index=False, encoding="utf-8-sig")

    # 候选总表：去掉重复的 forest_share，回填独立性；无火候选的 verdict 也补上
    cd = pd.read_csv(CAND)
    if "forest_share" in cd.columns:
        cd = cd.drop(columns=["forest_share"])
    cd["independence_flag"] = cd["event_id"].map(flag_map)
    cd["verdict"] = cd["verdict"].fillna(NO_FIRE)
    cd.to_csv(CAND, index=False, encoding="utf-8-sig")

    # MCD 侧指标表：列名统一为 forest_burn_rate（不改数值）
    met = pd.read_csv(METRICS)
    if "forest_share" in met.columns:
        met = met.rename(columns={"forest_share": "forest_burn_rate"})
        met.to_csv(METRICS, index=False, encoding="utf-8")

    print("候选总数:", len(v3))
    print("独立性分布:", v3["independence_flag"].value_counts().to_dict())
    print("正式短名单:", len(formal), "->", OUT_FORMAL)


if __name__ == "__main__":
    main()
