# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 慢恢复预筛「复核」本地比较

输入：
    gee_p2_data/P2_candidate_recovery_recheck.csv   （gee_p2_candidate_recovery_v2.js 导出）
    gee_p2_data/P2_candidate_recovery_metrics.csv   （旧固定窗口版，做对比）
    gee_p2_data/p2_candidate_metrics.csv
    gee_p2_data/p2_candidate_complex_summary.csv
    gee_p2_data/p2_event_shortlist_formal.csv
输出：
    gee_p2_data/p2_recovery_recheck_rank.csv
    gee_p2_data/p2_recovery_recheck_report.txt
"""
import os
import sys
import numpy as np
import pandas as pd

NEW = "gee_p2_data/P2_candidate_recovery_recheck.csv"
OLD = "gee_p2_data/P2_candidate_recovery_metrics.csv"
CANDS = "gee_p2_data/p2_candidate_metrics.csv"
SUMMARY = "gee_p2_data/p2_candidate_complex_summary.csv"
FORMAL = "gee_p2_data/p2_event_shortlist_formal.csv"
OUT_RANK = "gee_p2_data/p2_recovery_recheck_rank.csv"
OUT_TXT = "gee_p2_data/p2_recovery_recheck_report.txt"

TH_DROP, TH_REC1, TH_MCD = 0.15, 0.70, 50
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def main():
    if not os.path.exists(NEW):
        sys.stderr.write(
            "\n[未运行] 找不到 %s\n"
            "请先在 GEE 运行 gee_p2_candidate_recovery_v2.js，"
            "下载 P2_candidate_recovery_recheck.csv 到 gee_p2_data/ 后重跑本脚本。\n" % NEW)
        sys.exit(2)

    new = pd.read_csv(NEW)
    old = pd.read_csv(OLD) if os.path.exists(OLD) else None
    cand = pd.read_csv(CANDS)
    summ = pd.read_csv(SUMMARY)
    formal = pd.read_csv(FORMAL)

    new = new.loc[:, ~new.columns.str.startswith("system:")]
    new["complex_id"] = new["complex_id"].astype(str).str.strip()
    num_new = [c for c in new.columns if c != "complex_id"]
    for c in num_new:
        new[c] = pd.to_numeric(new[c], errors="coerce")

    rename_new = {c: "new_" + c for c in new.columns if c != "complex_id"}
    new = new.rename(columns=rename_new).rename(columns={"complex_id": "main_complex"})
    new = new.drop_duplicates("main_complex")

    df = cand.merge(
        summ[["cand", "main_complex", "main_area_km2", "verdict"]],
        left_on="event_id", right_on="cand", how="left").drop(columns=["cand"])
    df["main_complex"] = df["main_complex"].fillna("")
    df["verdict"] = df["verdict"].fillna("无有效火")
    df["in_formal"] = df["event_id"].isin(set(formal.event_id))
    df = df.merge(new, on="main_complex", how="left")

    if old is not None:
        old = old.loc[:, ~old.columns.str.startswith("system:")]
        old["complex_id"] = old["complex_id"].astype(str).str.strip()
        keep = ["complex_id", "n_seed_cells", "n_cand_030", "drop_m1_p0", "recovery_1yr_ratio"]
        old = old[[c for c in keep if c in old.columns]].drop_duplicates("complex_id")
        old = old.rename(columns={c: "old_" + c for c in old.columns if c != "complex_id"})
        old = old.rename(columns={"complex_id": "main_complex"})
        df = df.merge(old, on="main_complex", how="left")

    # 旧固定窗口口径（全 MCD seed 均值）
    df["old_pass_drop"] = df.get("old_drop_m1_p0") >= TH_DROP
    df["old_pass_rec1"] = (df.get("old_drop_m1_p0") > 0) & (df.get("old_recovery_1yr_ratio") <= TH_REC1)
    df["old_pass_mcd"] = df.get("old_n_seed_cells") >= TH_MCD
    df["old_pass_cand"] = df.get("old_n_cand_030") > 0
    df["old_eligible"] = (df.old_pass_drop & df.old_pass_rec1
                          & df.old_pass_mcd & df.old_pass_cand)

    # 新：火月窗口 + seed 均值
    df["new_pass_drop_seed"] = df["new_drop_seed_m1_p0"] >= TH_DROP
    df["new_pass_rec1_seed"] = ((df["new_drop_seed_m1_p0"] > 0)
                                & (df["new_rec1_seed"] <= TH_REC1))
    df["new_pass_mcd"] = df["new_n_seed_cells"] >= TH_MCD
    df["new_pass_cand"] = df["new_n_cand_030"] > 0
    df["new_eligible_seed"] = (df.new_pass_drop_seed & df.new_pass_rec1_seed
                               & df.new_pass_mcd & df.new_pass_cand).fillna(False)

    # 新：火月窗口 + cand 均值（dNBR>=0.30 候选）
    df["new_pass_drop_cand"] = df["new_drop_cand_m1_p0"] >= TH_DROP
    df["new_pass_rec1_cand"] = ((df["new_drop_cand_m1_p0"] > 0)
                                & (df["new_rec1_cand"] <= TH_REC1))
    df["new_eligible_cand"] = (df.new_pass_drop_cand & df.new_pass_rec1_cand
                               & df.new_pass_mcd & df.new_pass_cand).fillna(False)

    # 跨境裁切导致 MCD 格下降的标记
    df["border_clip_flag"] = (df.get("new_n_seed_cells") < df.get("old_n_seed_cells") * 0.90)

    f = df[df.in_formal].copy()
    log("=" * 100)
    log("P2 / 轨一 —— 慢恢复预筛复核（火月窗口 + seed/cand 两套均值 + 中国境内裁切）")
    log("=" * 100)
    log(f"正式短名单 {len(f)} 个；旧固定窗口版 {0 if old is None else 1} 套；"
        f"新复核版 {len(new)} 行")
    log("门槛仍为：跌幅 >= %.2f ∧ 1年恢复比 <= %.2f ∧ 有 dNBR>=0.30 候选 ∧ MCD 格 >= %d"
        % (TH_DROP, TH_REC1, TH_MCD))

    def count_line(label, mask):
        log(f"  {label:<38} {int(mask.sum()):2d} / {len(f)}")

    log("")
    log("-" * 100)
    log("【门槛通过对比（18 个正式短名单）】")
    log("-" * 100)
    count_line("旧：固定窗口 + seed 均值（drop>=0.15）", f.old_pass_drop)
    count_line("旧：固定窗口 + seed 均值（四门槛全过）", f.old_eligible)
    count_line("新：火月窗口 + seed 均值（drop>=0.15）", f.new_pass_drop_seed)
    count_line("新：火月窗口 + seed 均值（四门槛全过）", f.new_eligible_seed)
    count_line("新：火月窗口 + cand 均值（drop>=0.15）", f.new_pass_drop_cand)
    count_line("新：火月窗口 + cand 均值（四门槛全过）", f.new_eligible_cand)

    for col, lab in [("old_drop_m1_p0", "旧固定窗口 seed 最大跌幅"),
                     ("new_drop_seed_m1_p0", "新火月窗口 seed 最大跌幅"),
                     ("new_drop_cand_m1_p0", "新火月窗口 cand 最大跌幅")]:
        if col in f.columns and f[col].notna().any():
            i = f[col].idxmax()
            log(f"  {lab}: {f.loc[i, col]:.4f}（{f.loc[i, 'event_id']}）")

    log("")
    log("-" * 100)
    log("【18 个正式短名单 — 新旧对比】")
    log("-" * 100)
    cols = ["event_id", "fire_year", "main_complex",
            "old_drop_m1_p0", "new_drop_seed_m1_p0", "new_drop_cand_m1_p0",
            "new_rec1_cand", "new_n_cand_030", "old_n_seed_cells",
            "new_n_seed_cells", "border_clip_flag",
            "new_eligible_seed", "new_eligible_cand"]
    show = f[[c for c in cols if c in f.columns]].copy()
    for c in ["old_drop_m1_p0", "new_drop_seed_m1_p0", "new_drop_cand_m1_p0",
              "new_rec1_cand"]:
        if c in show.columns:
            show[c] = show[c].round(4)
    log(show.sort_values("new_drop_cand_m1_p0", ascending=False).to_string(index=False))

    log("")
    log("-" * 100)
    log("【复核结论】")
    log("-" * 100)
    n_seed = int(f.new_eligible_seed.sum())
    n_cand = int(f.new_eligible_cand.sum())
    if n_cand > 0:
        log(f"新口径（火月窗口 + dNBR>=0.30 候选均值）有 {n_cand} 个达标：")
        sub = f[f.new_eligible_cand].sort_values("new_rec1_cand")
        log(sub[["event_id", "main_complex", "new_drop_cand_m1_p0", "new_rec1_cand",
                 "new_n_cand_030", "new_n_seed_cells"]].round(4).to_string(index=False))
        log("→ 旧 0/18 很可能是「固定窗口 / 全 MCD 格平均」造成的稀释；论文恢复主线可保留。")
        log("  但必须先确认用哪套口径（cand 均值还是 seed 均值）再写进方法；")
        if "new_n_cand_030" in f.columns:
            tiny = f[f.new_eligible_cand & (f.new_n_cand_030 < 10)]
            if len(tiny):
                log("  ⚠️ 其中候选像元 <10 的（边界分析样本太少，需谨慎）：" +
                    ", ".join(tiny.event_id.tolist()))
    elif n_seed > 0:
        log(f"火月窗口 + seed 均值有 {n_seed} 个达标，但 cand 均值口径 0 个；")
        log("→ 需要人工核对窗口与像元选择的组合。")
    else:
        log("换火月窗口、换 cand 均值后仍为 0/18：")
        log("→ 支持「29 候选里没有可用的慢恢复火场」的结论；论文主线按任务口径需要转。")
    if bool(f.border_clip_flag.any()):
        log("")
        log("⚠️ 以下正式候选在境内裁切后 MCD 过火格减少 >10%，其指标可能受跨境影响：")
        log("   " + ", ".join(f.loc[f.border_clip_flag, "event_id"].tolist()))
        log("   当前短名单/复合体仍是「裁切前」版本；建议先用中国境内裁切版")
        log("   gee_p2_candidate_metrics.js / gee_p2_candidate_complex.js 重跑，")
        log("   重建 29 候选 → 火场 → 18 短名单后，再确认这两个达标事件。")

    out_cols = ["event_id", "fire_year", "main_complex", "in_formal",
                "old_drop_m1_p0", "old_recovery_1yr_ratio", "old_n_seed_cells",
                "new_fire_month", "new_drop_seed_m1_p0", "new_rec1_seed",
                "new_drop_cand_m1_p0", "new_rec1_cand", "new_rec5_cand",
                "new_n_cand_030", "new_n_seed_cells",
                "old_pass_drop", "old_pass_rec1", "old_pass_mcd", "old_pass_cand",
                "old_eligible", "new_pass_drop_seed", "new_pass_rec1_seed",
                "new_pass_drop_cand", "new_pass_rec1_cand", "new_pass_mcd",
                "new_pass_cand", "new_eligible_seed", "new_eligible_cand",
                "border_clip_flag"]
    df[[c for c in out_cols if c in df.columns]].to_csv(OUT_RANK, index=False,
                                                         encoding="utf-8-sig")
    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))
    log("")
    log("输出：" + OUT_RANK)
    log("报告：" + OUT_TXT)


if __name__ == "__main__":
    main()
