# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 导出脚本的公共配置生成（v10 EVENTS 块）

被 p2_build_export_v10.py 和 p2_slow_recovery_rank.py 共用：
    * load_formal_events()      18 个正式短名单事件 + 主火场 0.25° 子格并集
    * months_from_exports()     从 GEE 的月度计数 CSV 取主火月（没有则默认 [3,4]）
    * events_block()            生成 v10 的 EVENTS 数组文本
    * refresh_v10_months()      只替换 v10 里 >>> EVENTS_BEGIN / END 之间的内容
"""
import os
import pandas as pd

SUMMARY = "gee_p2_data/p2_candidate_complex_summary.csv"
FORMAL = "gee_p2_data/p2_event_shortlist_formal.csv"
COMP = "gee_p2_data/p2_fire_complexes.csv"
MEMBERS = "gee_p2_data/p2_complex_subcells.csv"
MONTHS_CSV = "gee_p2_data/P2_candidate_fire_months.csv"
V10 = "gee_p2_pixel_export_v10.js"

BEGIN = "// >>> EVENTS_BEGIN"
END = "// <<< EVENTS_END"


def load_formal_events():
    formal = pd.read_csv(FORMAL)
    summary = pd.read_csv(SUMMARY)
    comp = pd.read_csv(COMP).set_index("complex_id")
    members = pd.read_csv(MEMBERS)
    main_of = dict(zip(summary.cand, summary.main_complex))
    events = []
    for r in formal.itertuples():
        cid = main_of.get(r.event_id)
        if not cid:
            raise ValueError("正式短名单事件没有主火场：" + r.event_id)
        cells = members[members.complex_id == cid].sort_values(["sub_lat", "sub_lon"])
        events.append(dict(
            id=r.event_id, year=int(r.fire_year), region=r.region,
            lon=float(r.block_lon), lat=float(r.block_lat),
            complex=cid,
            area_km2=float(comp.loc[cid, "area_km2"]),
            cells=[[round(float(x.sub_lon), 2), round(float(x.sub_lat), 2)]
                   for x in cells.itertuples()],
        ))
    return events


def months_from_exports(events=None):
    """事件 id -> [主火月]。没有月度 CSV 时返回 {}（生成器会用默认值）。"""
    if events is None:
        events = load_formal_events()
    if not os.path.exists(MONTHS_CSV):
        return {}
    m = pd.read_csv(MONTHS_CSV)
    mcols = [f"m{i:02d}" for i in range(1, 13)]
    for c in mcols:
        if c not in m.columns:
            raise ValueError("月度计数 CSV 缺少列 " + c)
    main = {e["complex"]: e["id"] for e in events}
    out = {}
    for r in m.itertuples():
        cid = getattr(r, "complex_id")
        counts = [int(round(float(getattr(r, c) or 0))) for c in mcols]
        tot = sum(counts)
        if tot <= 0:
            continue
        mon = counts.index(max(counts)) + 1
        if cid in main:
            out[main[cid]] = [mon]
    return out


def events_block(events, months_map=None):
    months_map = months_map or {}
    lines = [BEGIN, "var EVENTS = ["]
    for i, e in enumerate(events):
        months = months_map.get(e["id"], [3, 4])
        cell_txt = ",".join("[%g,%g]" % (x, y) for x, y in e["cells"])
        comma = "," if i < len(events) - 1 else ""
        lines.append(
            "  { id: '%s', year: %d, region: '%s', complex: '%s', area_km2: %.1f, "
            "months: [%s], cells: [%s] }%s" % (
                e["id"], e["year"], e["region"], e["complex"], e["area_km2"],
                ",".join(str(m) for m in months), cell_txt, comma))
    lines.append("];")
    lines.append(END)
    return "\n".join(lines)


def refresh_v10_months(path=V10, months_map=None):
    """把 v10 中 EVENTS 块替换为最新火月配置；返回是否更新。"""
    if not os.path.exists(path):
        return False
    events = load_formal_events()
    if months_map is None:
        months_map = months_from_exports(events)
    if not months_map:
        return False
    with open(path, "r", encoding="utf-8") as fh:
        text = fh.read()
    i = text.find(BEGIN)
    j = text.find(END)
    if i < 0 or j < 0:
        return False
    j += len(END)
    new = events_block(events, months_map)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text[:i] + new + text[j:])
    return True
