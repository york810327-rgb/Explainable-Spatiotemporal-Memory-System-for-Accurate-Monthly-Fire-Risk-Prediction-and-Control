# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 29 候选慢恢复火场排序（本地）

输入（GEE 跑 gee_p2_candidate_recovery.js 后放到 gee_p2_data/）：
    P2_candidate_recovery_metrics.csv   22 个主火场的 NBR / 跌幅 / 恢复比
    P2_candidate_fire_months.csv        22 个主火场的逐月森林 MCD 过火格数
本地已有：
    p2_candidate_metrics.csv            29 候选的 MCD 侧指标
    p2_candidate_complex_summary.csv    候选 -> 主火场（含共场/独立判定）
    p2_event_shortlist_formal.csv       18 个正式短名单

输出：
    gee_p2_data/p2_candidate_recovery_rank.csv     29 候选（慢恢复优先排序 + 门槛标志）
    gee_p2_data/p2_candidate_recovery_report.txt   结论报告
    gee_p2_pixel_export_v10.js                     EVENTS 火月自动回填为主火月

用法：
    python p2_slow_recovery_rank.py
    python p2_slow_recovery_rank.py --no-v10        # 只排序，不改 v10
"""
import argparse
import os
import sys
from datetime import datetime

import numpy as np
import pandas as pd

import p2_export_config as cfg

CANDS = "gee_p2_data/p2_candidate_metrics.csv"
SUMMARY = "gee_p2_data/p2_candidate_complex_summary.csv"
FORMAL = "gee_p2_data/p2_event_shortlist_formal.csv"
DEF_METRICS = "gee_p2_data/P2_candidate_recovery_metrics.csv"
DEF_MONTHS = "gee_p2_data/P2_candidate_fire_months.csv"
OUT_RANK = "gee_p2_data/p2_candidate_recovery_rank.csv"
OUT_TXT = "gee_p2_data/p2_candidate_recovery_report.txt"

TH_DROP = 0.15
TH_REC1 = 0.70
TH_MCD = 50
MCOLS = [f"m{i:02d}" for i in range(1, 13)]

_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def exists_or_die(path, hint):
    if not os.path.exists(path):
        raise SystemExit(f"找不到 {path}：{hint}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--metrics", default=DEF_METRICS)
    ap.add_argument("--months", default=DEF_MONTHS)
    ap.add_argument("--out-rank", default=OUT_RANK)
    ap.add_argument("--out-report", default=OUT_TXT)
    ap.add_argument("--no-v10", action="store_true")
    args = ap.parse_args()

    for p, hint in [(CANDS, "先跑 gee_p2_candidate_metrics.js"),
                    (SUMMARY, "先跑 p2_fire_complex.py"),
                    (FORMAL, "先跑 p2_shortlist_formalize.py")]:
        exists_or_die(p, hint)
    if not os.path.exists(args.metrics):
        sys.stderr.write(
            "\n[未运行] 找不到 %s\n"
            "请先在 GEE 运行 gee_p2_candidate_recovery.js，把这两个 CSV 放进 gee_p2_data/：\n"
            "  P2_candidate_recovery_metrics.csv\n"
            "  P2_candidate_fire_months.csv\n"
            "再重跑本脚本。\n" % args.metrics)
        sys.exit(2)

    cand = pd.read_csv(CANDS)
    summ = pd.read_csv(SUMMARY)
    formal = pd.read_csv(FORMAL)
    mt = pd.read_csv(args.metrics)
    mn = pd.read_csv(args.months) if os.path.exists(args.months) else None

    # GEE 导出可能带 system:index / .geo，直接丢掉
    mt = mt.loc[:, ~mt.columns.str.startswith("system:")]
    need = ["complex_id", "n_seed_cells", "n_cand_030", "nbr_m1", "nbr_p0", "nbr_p1",
            "nbr_p2", "nbr_p3", "nbr_p4", "nbr_p5", "drop_m1_p0",
            "recovery_1yr_ratio", "recovery_5yr_ratio"]
    miss = [c for c in need if c not in mt.columns]
    if miss:
        raise SystemExit("GEE 指标 CSV 缺列：" + ", ".join(miss))

    mt = mt[need].copy()
    mt["complex_id"] = mt["complex_id"].astype(str).str.strip()
    for c in need[1:]:
        mt[c] = pd.to_numeric(mt[c], errors="coerce")
    mt = mt.drop_duplicates("complex_id")
    mt = mt.rename(columns={c: "rec_" + c for c in need if c != "complex_id"})
    mt = mt.rename(columns={"complex_id": "main_complex"})

    if mn is not None:
        mn = mn.loc[:, ~mn.columns.str.startswith("system:")]
        mn["complex_id"] = mn["complex_id"].astype(str).str.strip()
        for c in MCOLS:
            if c not in mn.columns:
                raise SystemExit("月度计数 CSV 缺列：" + c)
            mn[c] = pd.to_numeric(mn[c], errors="coerce").fillna(0)
        mn = mn[["complex_id"] + MCOLS].drop_duplicates("complex_id")
        mn = mn.rename(columns={c: "rec_" + c for c in MCOLS})
        mn = mn.rename(columns={"complex_id": "main_complex"})
    else:
        mn = pd.DataFrame(columns=["main_complex"] + ["rec_" + c for c in MCOLS])

    df = cand.merge(
        summ[["cand", "n_complex", "main_complex", "main_area_km2", "shared_with", "verdict"]],
        left_on="event_id", right_on="cand", how="left").drop(columns=["cand"])
    df["main_complex"] = df["main_complex"].fillna("")
    df["verdict"] = df["verdict"].fillna("无有效火（子格过火比例均 <0.02，剔除）")
    df["in_formal"] = df["event_id"].isin(set(formal["event_id"]))
    fr = formal.set_index("event_id")["formal_rank"].to_dict()
    df["formal_rank"] = df["event_id"].map(fr)
    # 区域：优先用 29 候选总表（p2_event_candidates.csv），没有则用正式短名单
    full_path = "gee_p2_data/p2_event_candidates.csv"
    reg_map = {}
    if os.path.exists(full_path):
        full = pd.read_csv(full_path)
        reg_map.update(dict(zip(full["event_id"], full["region"])))
    reg_map.update(dict(zip(formal["event_id"], formal["region"])))
    df["region"] = df["event_id"].map(reg_map).fillna("—")

    df = df.merge(mt, on="main_complex", how="left")
    df = df.merge(mn, on="main_complex", how="left")
    for c in MCOLS:
        df["rec_" + c] = pd.to_numeric(df.get("rec_" + c), errors="coerce").fillna(0)

    # ---------------- 口径与门槛
    has_metrics = df["rec_n_seed_cells"].notna()
    df["has_fire"] = has_metrics & (df["rec_n_seed_cells"] > 0)
    df["pass_drop"] = df["rec_drop_m1_p0"] >= TH_DROP
    df["pass_rec1"] = (df["rec_drop_m1_p0"] > 0) & (df["rec_recovery_1yr_ratio"] <= TH_REC1)
    df["pass_cand030"] = df["rec_n_cand_030"] > 0
    df["pass_mcd50"] = df["rec_n_seed_cells"] >= TH_MCD
    for c in ["pass_drop", "pass_rec1", "pass_cand030", "pass_mcd50"]:
        df[c] = df[c].fillna(False).astype(bool)
    df["eligible_mainline"] = (df["has_fire"] & df["pass_drop"] & df["pass_rec1"]
                               & df["pass_cand030"] & df["pass_mcd50"])

    # 火月：主火月 + 集中度
    mvals = df[["rec_" + c for c in MCOLS]].to_numpy(dtype=float)
    tot = mvals.sum(axis=1)
    dom = np.where(tot > 0, mvals.argmax(axis=1) + 1, 0).astype(int)
    share = np.where(tot > 0, mvals.max(axis=1) / np.maximum(tot, 1), np.nan)
    df["dominant_month"] = dom
    df["dominant_month_share"] = np.round(share, 3)
    df["fire_months_all"] = [
        ",".join(str(j + 1) for j in range(12) if v[j] > 0) if t > 0 else ""
        for v, t in zip(mvals, tot)]
    # v10 用单一主火月（本地管线只按单一火月验证过）
    df["export_month"] = np.where(dom > 0, dom, np.nan)
    # 单一主火月占比 >= 50% 视为可只取主火月导出（v10 当前只支持单月）
    df["month_concentrated"] = (tot > 0) & (share >= 0.50)

    # ---------------- 排序
    df["slow_rank_29"] = np.nan
    df["slow_rank_formal"] = np.nan
    valid = df["has_fire"] & (df["rec_drop_m1_p0"] > 0)
    df.loc[valid, "slow_rank_29"] = df.loc[valid, "rec_recovery_1yr_ratio"].rank(
        method="min", ascending=True)
    mf = valid & df["in_formal"]
    df.loc[mf, "slow_rank_formal"] = df.loc[mf, "rec_recovery_1yr_ratio"].rank(
        method="min", ascending=True)

    # 导出质量（不看恢复快慢）：只要求有 dNBR>=0.30 候选、MCD 格 >=50、主火月可单独导出；
    # 不要求跌幅/恢复比过门槛（学姐口径：不按恢复快慢排除）
    df["export_quality_ok"] = (df["in_formal"] & df["has_fire"]
                               & df["pass_cand030"] & df["pass_mcd50"]
                               & df["month_concentrated"])
    q = df[df["export_quality_ok"]].sort_values(
        ["rec_n_cand_030", "rec_n_seed_cells", "main_area_km2"],
        ascending=[False, False, False]).copy()
    q["export_quality_rank"] = np.arange(1, len(q) + 1)
    df["export_quality_rank"] = df["event_id"].map(
        dict(zip(q["event_id"], q["export_quality_rank"])))

    # 排序输出：慢恢复优先（无火/未回收放最后）
    df = df.sort_values(
        ["slow_rank_29", "event_id"], na_position="last").reset_index(drop=True)
    df["rank_in_csv"] = np.arange(1, len(df) + 1)

    cols = ["rank_in_csv", "event_id", "fire_year", "region", "area_km2",
            "forest_burn_rate", "cropland_nbhd", "in_formal", "formal_rank",
            "verdict", "main_complex", "main_area_km2",
            "has_fire", "slow_rank_29", "slow_rank_formal", "eligible_mainline",
            "rec_n_seed_cells", "rec_n_cand_030", "rec_drop_m1_p0",
            "rec_recovery_1yr_ratio", "rec_recovery_5yr_ratio",
            "pass_drop", "pass_rec1", "pass_cand030", "pass_mcd50",
            "dominant_month", "dominant_month_share", "month_concentrated",
            "fire_months_all", "export_month", "export_quality_ok", "export_quality_rank",
            "rec_nbr_m1", "rec_nbr_p0", "rec_nbr_p1", "rec_nbr_p2",
            "rec_nbr_p3", "rec_nbr_p4", "rec_nbr_p5"]
    out = df[[c for c in cols if c in df.columns]].copy()
    out.to_csv(args.out_rank, index=False, encoding="utf-8-sig")

    # ---------------- 报告
    log("=" * 96)
    log("P2 / 轨一 —— 慢恢复火场预筛排序")
    log("生成时间：" + datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    log("=" * 96)
    log(f"候选 {len(df)} 个；正式短名单 {int(df.in_formal.sum())} 个；"
        f"GEE 指标 {len(mt)} 行（主火场 {mt.main_complex.nunique()} 个）；"
        f"月度计数 {'有' if mn is not None and len(mn) else '无'}")
    log("门槛：跌幅 >= %.2f ∧ 1年恢复比 <= %.2f ∧ dNBR>=0.30 候选 > 0 ∧ MCD 格 >= %d"
        % (TH_DROP, TH_REC1, TH_MCD))
    log("口径：固定 6/1–9/30 窗口；掩膜=当年全部森林 MCD 过火像元；"
        "研究区=候选主火场 0.25° 子格并集")
    log("注意：固定窗口对秋季火（9 月后）不敏感，可能低估；正式导出另用火月窗口。")

    f = df[df.in_formal]
    log("")
    log("-" * 96)
    log("【18 个正式短名单】门槛通过情况")
    log("-" * 96)
    hasm = int((f.has_fire & f.rec_n_seed_cells.notna()).sum())
    log(f"  有效火且指标已回收 {hasm}/18；待回收 {int(f.rec_n_seed_cells.isna().sum())}")
    for c, lab in [("pass_drop", "跌幅>=0.15"), ("pass_rec1", "1年恢复比<=0.70"),
                   ("pass_cand030", "有 dNBR>=0.30 候选"), ("pass_mcd50", "MCD 格>=50")]:
        log(f"  {lab:<20} 通过 {int(f[c].sum()):2d}/18")
    log(f"  四道门槛全过（慢恢复达标） {int(f.eligible_mainline.sum()):2d}/18"
        f"；参考：29 候选中 {int(df.eligible_mainline.sum())} 个")
    if len(f):
        _imax = f["rec_drop_m1_p0"].idxmax()
        log(f"  正式短名单最大跌幅 {f.loc[_imax, 'rec_drop_m1_p0']:.4f}"
            f"（{f.loc[_imax, 'event_id']}）；门槛 0.15 以上 {int(f.pass_drop.sum())} 个")

    slow = f[f.eligible_mainline].sort_values("rec_recovery_1yr_ratio")
    log("")
    log("-" * 96)
    log("【慢恢复达标（正式短名单，按 1 年恢复比升序 = 慢恢复优先）】")
    log("-" * 96)
    if len(slow):
        show = slow[["event_id", "fire_year", "region", "main_complex", "main_area_km2",
                     "rec_drop_m1_p0", "rec_recovery_1yr_ratio", "rec_recovery_5yr_ratio",
                     "rec_n_seed_cells", "rec_n_cand_030", "dominant_month"]].copy()
        for c in ["rec_drop_m1_p0", "rec_recovery_1yr_ratio", "rec_recovery_5yr_ratio"]:
            show[c] = show[c].round(4)
        log(show.to_string(index=False))
    else:
        log("  （无）")

    log("")
    log("-" * 96)
    log("【18 个正式短名单 —— 全部排序（含未过门槛）】")
    log("-" * 96)
    show = f.sort_values(["slow_rank_formal", "event_id"], na_position="last")[
        ["formal_rank", "event_id", "fire_year", "region", "verdict", "main_complex",
         "rec_drop_m1_p0", "rec_recovery_1yr_ratio", "rec_recovery_5yr_ratio",
         "rec_n_seed_cells", "rec_n_cand_030", "eligible_mainline", "dominant_month",
         "dominant_month_share"]].copy()
    for c in ["rec_drop_m1_p0", "rec_recovery_1yr_ratio", "rec_recovery_5yr_ratio"]:
        show[c] = show[c].round(4)
    log(show.to_string(index=False))

    log("")
    log("-" * 96)
    log("【导出建议（质量优先，不按恢复快慢排除；需学姐最终定 4–8 场）】")
    log("-" * 96)
    if len(q):
        qq = q[["export_quality_rank", "event_id", "fire_year", "region", "main_complex",
                "main_area_km2", "rec_n_seed_cells", "rec_n_cand_030",
                "dominant_month", "dominant_month_share", "eligible_mainline"]].head(8)
        log(qq.to_string(index=False))
        log("")
        log("先跑 2–3 场建议（质量前 3）：" + ", ".join(q.event_id.head(3).tolist()))
        if len(slow):
            extra = slow[~slow.event_id.isin(q.event_id.head(8).tolist())]
            if len(extra):
                log("⚠️ 慢恢复达标但不在质量前 8 的事件：" + ", ".join(extra.event_id.tolist())
                    + "（若论文主线为恢复，建议纳入 4–8 场）")
        else:
            log("⚠️ 正式短名单中暂无慢恢复达标事件：按任务口径，论文主线需要转。")
    else:
        log("  （无满足质量门槛的事件：检查 月度计数/MCD 格/跌幅）")

    log("")
    log("-" * 96)
    log("【29 个候选 —— 前 15（慢恢复优先）】")
    log("-" * 96)
    t = df.head(15)[["rank_in_csv", "event_id", "fire_year", "region", "in_formal",
                     "verdict", "rec_drop_m1_p0", "rec_recovery_1yr_ratio",
                     "rec_n_seed_cells", "eligible_mainline"]].copy()
    for c in ["rec_drop_m1_p0", "rec_recovery_1yr_ratio"]:
        t[c] = t[c].round(4)
    log(t.to_string(index=False))
    log("")
    log("无有效火候选（4 个，已剔除）：" +
        ", ".join(df.loc[df.verdict.str.startswith("无有效火"), "event_id"].tolist()))
    log("共场候选（7 个，需合并/剔除）：" +
        ", ".join(df.loc[df.verdict.str.contains("共场"), "event_id"].tolist()))

    log("")
    log(f"输出：{args.out_rank}")
    log(f"报告：{args.out_report}")

    with open(args.out_report, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))

    if not args.no_v10:
        ok = cfg.refresh_v10_months()
        log(("已回填 v10 火月（主火月）" if ok else
             "未找到 v10 或月度计数，跳过火月回填（v10 仍为默认 [3,4]）"))


if __name__ == "__main__":
    main()
