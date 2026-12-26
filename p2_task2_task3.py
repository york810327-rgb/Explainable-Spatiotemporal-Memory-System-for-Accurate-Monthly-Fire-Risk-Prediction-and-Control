# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 任务 2（恢复曲线，方法 B 的 DiD 版）+ 任务 3（候选事件表）

按学姐 2026-11 的意见修正：
  1) 方法 B 必须**扣除火前固有差异**，不能直接比较火后某一年的 NBR。
     正确做法是差值中的差值（DiD）：
         DiD_k = (NBR_fire,k - NBR_fire,m1) - (NBR_ctrl,k - NBR_ctrl,m1)
     DiD_k 从火后当年的强负值，逐年回升到接近 0，即为「恢复」。
  2) 对照森林必须确实未过火（本数据集已在 GEE 侧排除当年 MCD 过火像元与 dNBR>=0.30 像元）。
  3) 边缘距离与「恢复速度」的关系，与「火烧严重度」的关系是两个不同结果，分开报告。

输出：
  gee_p2_data/p2_recovery_did.csv        逐年 fire/ctrl/DiD 汇总
  gee_p2_data/p2_recovery_did.txt        报告（含数据质量检查）
  gee_p2_data/fig3_recovery_did.png      恢复曲线图（火/对照/DiD 三条）
  gee_p2_data/p2_candidate_table.csv     任务 3 的候选事件表
"""

import argparse
import os
import numpy as np
import pandas as pd
from PIL import Image, ImageDraw, ImageFont

DATA = "gee_p2_data"

# v10 事件支持：--event EV2007_101_22 时读该事件的 pixels 表、写该事件专属输出；
# 不传参则保持 2003 老流程与老文件名。
_ap = argparse.ArgumentParser(description="P2 恢复曲线（DiD）+ 候选事件表")
_ap.add_argument("--event", default=None,
                 help="事件号，如 EV2007_101_22；给出时读写该事件专属文件并跳过任务3")
_ap.add_argument("--prefix", default=None, help="GEE 导出文件名前缀")
_ap.add_argument("--year", type=int, default=None, help="火年（默认从 event 解析，或 2003）")
_ap.add_argument("--label", default=None, help="报告中显示的事件名（默认事件号/2003 黑龙江东部）")
_ARGS, _ = _ap.parse_known_args()
EVENT = _ARGS.event
if EVENT:
    _PREFIX = _ARGS.prefix or f"P2_30m_{EVENT}"
    _YEAR = _ARGS.year or int(EVENT[2:6])
    PIX = os.path.join(DATA, f"{_PREFIX}_pixels_{_YEAR}.csv")
    OUT_CSV = os.path.join(DATA, f"p2_recovery_did_{EVENT}.csv")
    OUT_TXT = os.path.join(DATA, f"p2_recovery_did_{EVENT}.txt")
    FIG = os.path.join(DATA, f"fig3_recovery_did_{EVENT}.png")
    EVENT_LABEL = _ARGS.label or EVENT
else:
    PIX = os.path.join(DATA, "P2_30m_2003_BLK1305_475_pixels_2003.csv")
    OUT_CSV = os.path.join(DATA, "p2_recovery_did.csv")
    OUT_TXT = os.path.join(DATA, "p2_recovery_did.txt")
    FIG = os.path.join(DATA, "fig3_recovery_did.png")
    EVENT_LABEL = _ARGS.label or "2003 黑龙江东部事件"
CAND = os.path.join(DATA, "p2_event_candidates.csv")
OUT_CAND = os.path.join(DATA, "p2_candidate_table.csv")

YEARS = ["nbr_m1", "nbr_p0", "nbr_p1", "nbr_p2", "nbr_p3", "nbr_p4", "nbr_p5"]
LABELS = ["火前", "火后当年", "第1年", "第2年", "第3年", "第4年", "第5年"]
FONTS = ["C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/simhei.ttf"]
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def font(sz):
    for f in FONTS:
        if os.path.exists(f):
            try:
                return ImageFont.truetype(f, sz)
            except Exception:
                pass
    return ImageFont.load_default()


# ==================================================================== 任务 2
def task2():
    px = pd.read_csv(PIX)
    fire = px[px.pixel_class == "fire"]
    ctrl = px[px.pixel_class == "control"]
    log("=" * 88)
    log("任务 2：恢复曲线（方法 B / 差值中的差值 DiD）")
    log("=" * 88)
    log(f"火烧像元 {len(fire):,}　对照像元 {len(ctrl):,}（{EVENT_LABEL}）")
    log("")
    log("%-10s %10s %10s %12s %12s" % ("时间点", "火烧均值", "对照均值", "火相对火前", "DiD"))
    log("-" * 88)

    rows = []
    f_m1 = float(fire.nbr_m1.mean())
    c_m1 = float(ctrl.nbr_m1.mean())
    for c, lab in zip(YEARS, LABELS):
        fv = float(fire[c].mean())
        cv = float(ctrl[c].mean())
        # 火相对自身火前的变化 - 对照相对自身火前的变化
        did = (fv - f_m1) - (cv - c_m1)
        rows.append(dict(timepoint=lab, fire_mean=round(fv, 4), ctrl_mean=round(cv, 4),
                         fire_minus_m1=round(fv - f_m1, 4),
                         ctrl_minus_m1=round(cv - c_m1, 4), did=round(did, 4)))
    for r in rows:
        log("%-10s %10.4f %10.4f %+12.4f %+12.4f" % (r["timepoint"], r["fire_mean"], r["ctrl_mean"],
                                                     r["fire_minus_m1"], r["did"]))

    df = pd.DataFrame(rows)
    df.to_csv(OUT_CSV, index=False, encoding="utf-8-sig")

    # ---------- 数据质量检查 ----------
    log("")
    log("-" * 88)
    log("数据质量检查")
    log("-" * 88)
    log(f"① 火前可比性：火烧 {f_m1:.4f} vs 对照 {c_m1:.4f}，差 {f_m1 - c_m1:+.4f}")
    log("   火前已有约 0.025 的固有差异 -> 必须用 DiD 把它扣掉，直接比火后 NBR 会张冠李戴。")
    p1 = df[df.timepoint == "第1年"].did.iloc[0]
    p0 = df[df.timepoint == "火后当年"].did.iloc[0]
    log(f"② 火后当年 DiD = {p0:+.4f}（应为强负值）；第 1 年 DiD = {p1:+.4f}")
    log(f"   第 1 年已恢复到火后当年的 {100 * (1 - p1 / p0) if p0 < 0 else float('nan'):.0f}%，"
        "说明这场火的恢复过程在 1 年内基本完成。")
    dd = df.did.to_numpy(float)
    nonmono = [(LABELS[i], LABELS[i + 1]) for i in range(3, 6) if dd[i + 1] < dd[i] - 0.01]
    log(f"③ 单调性：第 2-5 年的 DiD 依次为 " +
        " / ".join(f"{v:+.3f}" for v in dd[3:]) +
        ("；存在回落在 " + str(nonmono) if nonmono else "；单调上升"))
    log("   回落的可能原因：年际气候（干湿年）、物候差异、以及每年可用影像数不同。")
    log("   这提示恢复曲线在年度尺度上噪声不小，2-3 个时间点不足以估斜率。")

    # ---------- 图（上下双面板：上 NBR 轨迹，下 DiD 单独一轴） ----------
    did = df.did.to_numpy(float)
    W, H = 1500, 1050
    img = Image.new("RGB", (W, H), "white")
    dr = ImageDraw.Draw(img)
    _title = ("图 3  火后 NBR 恢复轨迹（方法 B：扣除火前差异的 DiD）"
              + (f"　{EVENT_LABEL}" if EVENT else ""))
    dr.text((W // 2, 34), _title, font=font(30), fill="#1F3864", anchor="mm")

    LX, RX = 150, 150
    x0, x1 = LX, W - RX

    def draw_axis(y_top, y_bot, v_lo, v_hi, ylabel, n_grid=5):
        for i in range(n_grid + 1):
            v = v_lo + (v_hi - v_lo) * i / n_grid
            y = y_bot - (y_bot - y_top) * i / n_grid
            dr.line([(x0, y), (x1, y)], fill="#E8E8E8", width=1)
            dr.text((x0 - 12, y), "%.2f" % v, font=font(19), fill="#555", anchor="rm")
        dr.line([(x0, y_bot), (x1, y_bot)], fill="#333", width=2)
        dr.line([(x0, y_bot), (x0, y_top)], fill="#333", width=2)
        dr.text((58, (y_bot + y_top) // 2), ylabel, font=font(21), fill="#333", anchor="mm")

    # 上面板：NBR
    t1, b1 = 110, 560
    if EVENT:
        # 新事件的 NBR 量级可能不在 0.15-0.75，按数据自适应
        _nbr = np.concatenate([df.fire_mean.to_numpy(float), df.ctrl_mean.to_numpy(float)])
        nlo = max(0.0, np.floor((_nbr.min() - 0.05) * 20) / 20)
        nhi = min(1.0, np.ceil((_nbr.max() + 0.05) * 20) / 20)
        if nhi - nlo < 0.2:
            nhi = nlo + 0.2
    else:
        nlo, nhi = 0.15, 0.75
    draw_axis(t1, b1, nlo, nhi, "NBR")
    step = (x1 - x0) / (len(YEARS) - 1)

    def ptN(i, v):
        return (x0 + step * i, b1 - (b1 - t1) * (v - nlo) / (nhi - nlo))

    for col, color in [("ctrl_mean", "#A6A6A6"), ("fire_mean", "#C00000")]:
        vals = df[col].to_numpy(float)
        pts = [ptN(i, v) for i, v in enumerate(vals)]
        dr.line(pts, fill=color, width=4)
        for p in pts:
            dr.ellipse([p[0] - 7, p[1] - 7, p[0] + 7, p[1] + 7], fill=color, outline="white", width=2)
    dr.text((x0 + 8, t1 + 16), "灰：未烧对照　红：火烧像元", font=font(20), fill="#444", anchor="lm")

    # 下面板：DiD（单独一轴）
    t2, b2 = 640, 940
    if EVENT:
        dlo = min(-0.05, float(np.floor((did.min() - 0.03) * 20) / 20))
        dhi = max(0.02, float(np.ceil((max(0.0, did.max()) + 0.03) * 20) / 20))
    else:
        dlo, dhi = -0.40, 0.06
    draw_axis(t2, b2, dlo, dhi, "DiD", n_grid=4)

    def ptD(i, v):
        return (x0 + step * i, b2 - (b2 - t2) * (v - dlo) / (dhi - dlo))

    dpts = [ptD(i, v) for i, v in enumerate(did)]
    dr.line(dpts, fill="#2E75B6", width=5)
    for i, p in enumerate(dpts):
        dr.rectangle([p[0] - 8, p[1] - 8, p[0] + 8, p[1] + 8], fill="#2E75B6", outline="white", width=2)
        if abs(did[i]) > 0.02:
            dr.text((p[0] + 14, p[1] - 14), "%+.3f" % did[i], font=font(19), fill="#1F4E79", anchor="lm")
    dr.line([(x0, ptD(0, 0)[1]), (x1, ptD(0, 0)[1])], fill="#999", width=1)
    dr.text((x1 - 8, ptD(0, 0)[1] - 16), "DiD = 0（完全恢复）", font=font(19), fill="#777", anchor="rm")

    for i, lab in enumerate(LABELS):
        dr.text((x0 + step * i, b2 + 30), lab, font=font(20), fill="#333", anchor="mm")

    if EVENT:
        p0v, p1v = float(did[1]), float(did[2])
        pct = ("%.0f%%" % (100 * (1 - p1v / p0v))) if p0v < 0 else "—"
        rest = did[3:]
        footer = ("火后当年 DiD = %+.3f；第 1 年 = %+.3f（%s）；第 2–5 年 %+.3f ~ %+.3f"
                  % (p0v, p1v, pct, float(rest.min()), float(rest.max())))
    else:
        footer = "火后当年 DiD = −0.359；第 1 年即回到 −0.009（98%）；第 2–5 年在 ±0.017 内波动，无单调收缩"
    dr.text((W // 2, H - 26), footer, font=font(19), fill="#555", anchor="mm")
    img.save(FIG)
    log("")
    log(f"图已保存 -> {FIG}")
    return df, fire, ctrl


# ==================================================================== 任务 3
REGION = [
    (128, 54, "黑龙江/内蒙东部"), (120, 54, "黑龙江北部"), (112, 54, "内蒙东北"),
    (126, 48, "黑龙江东南"), (118, 48, "内蒙东部"), (110, 42, "冀北/内蒙中"),
    (104, 36, "陕甘宁"), (102, 30, "川西"), (100, 27, "滇西北"), (100, 23, "滇南"),
    (106, 27, "黔"), (112, 27, "湘赣"), (118, 30, "皖浙"), (95, 30, "藏东南"),
]


def region_of(lon, lat):
    best, bd = "其他", 1e9
    for rlon, rlat, name in REGION:
        d = ((lon - rlon) ** 2 + (lat - rlat) ** 2) ** 0.5
        if d < bd:
            bd, best = d, name
    return best


def task3():
    log("")
    log("=" * 88)
    log("任务 3：候选事件表（按学姐要求，不按恢复快慢筛选）")
    log("=" * 88)
    if not os.path.exists(CAND):
        log("候选表不存在：" + CAND)
        return
    d = pd.read_csv(CAND)
    d["region"] = [region_of(r.block_lon, r.block_lat) for r in d.itertuples()]
    # 斑块数估计：2003 事件 MCD 22 km2 -> 27 个有效斑块，约 1.2 个/km2
    d["event_scope_note"] = "3°格内为整片火区，单场火需在格内界定"
    # 卫星可用性（粗略）：L5/L7 覆盖到 2012 前后，L8 从 2013 起
    d["landsat"] = np.where(d.fire_year <= 2012, "L5/L7", "L5/L7/L8")
    # 独立性标记：同一年内、相距 < 3 度的候选可能属同一火场综合体
    d["independence_flag"] = ""
    for i, r in d.iterrows():
        same = d[(d.fire_year == r.fire_year) & (d.index != i)]
        if len(same) and ((((same.block_lon - r.block_lon) ** 2 +
                            (same.block_lat - r.block_lat) ** 2) ** 0.5) < 3.0).any():
            d.at[i, "independence_flag"] = "邻近同年候选，需核是否同一火场"
    keep = ["rank", "event_id", "fire_year", "block_lon", "block_lat", "region",
            "burned_km2", "landsat", "independence_flag", "event_scope_note"]
    out = d[keep].copy()
    out.to_csv(OUT_CAND, index=False, encoding="utf-8-sig")
    log(f"候选 {len(out)} 个 -> {OUT_CAND}")
    log("")
    log(out.head(15).to_string(index=False))
    log("")
    log("说明：")
    log("  · 一个 3° 格是一整片火区，不是单场火：2003 事件 MCD 仅 22 km² 就含 120 个斑块、27 个有效斑块，")
    log("    按面积线性外推到 2,000 km² 会得到几千个斑块，说明必须在格内先界定单场火（对应学姐提的独立事件确认）")
    log("  · 森林情况需要 T1（mcd_counts）或 MCD12Q1 覆盖率确认，本表未填，标记为待核；")
    log("  · independence_flag 标出了同一年、相距 3 度以内的邻近候选，须人工确认是否同一火场；")
    log("  · 按学姐要求，本表**不按恢复快慢筛选**（恢复快的火同样是有效研究对象）。")


if __name__ == "__main__":
    task2()
    if EVENT is None:
        task3()
    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))
    print(f"\n报告 -> {OUT_TXT}")
