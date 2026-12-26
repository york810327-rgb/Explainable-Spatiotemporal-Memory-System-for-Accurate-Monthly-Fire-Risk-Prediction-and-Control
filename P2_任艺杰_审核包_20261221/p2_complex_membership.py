# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 单场火成员表（把 80 个 complex 的 0.25° 子格逐个落盘）

为什么需要：
    p2_fire_complexes.csv 只有每个火场的汇总（面积、候选列表），没有"哪些子格属于它"。
    而慢恢复预筛和 4-8 事件导出都要用「主火场的真实子格并集」做研究区，
    不能拿候选 3° 格或矩形 bbox 代替（会把同一年别的火场混进来）。

做法：
    与 p2_fire_complex.py 相同的 0.25° 子格 + 八邻域 BFS（同年才相连），
    再用 (year, 候选集合, 子格数) 与已交付的 p2_fire_complexes.csv 对齐，
    沿用已交付的 complex_id（C2004_001 等），不重新编号。

输出：
    gee_p2_data/p2_complex_subcells.csv
        complex_id, year, sub_lon, sub_lat, burn_frac
    gee_p2_data/p2_complex_membership_check.txt
"""
import numpy as np
import pandas as pd
from collections import deque

SUB = 0.25
MIN_FRAC = 0.02
SRC = "gee_p2_data/P2_candidate_subcells.csv"
COMP = "gee_p2_data/p2_fire_complexes.csv"
OUT = "gee_p2_data/p2_complex_subcells.csv"
OUT_TXT = "gee_p2_data/p2_complex_membership_check.txt"

_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


def main():
    sub = pd.read_csv(SRC)
    comp = pd.read_csv(COMP)
    d = sub[sub.burn_frac.notna() & (sub.burn_frac >= MIN_FRAC)].copy()
    d["year"] = d.cand.str[2:6].astype(int)
    d["row"] = np.rint(d.sub_lat / SUB).astype(int)
    d["col"] = np.rint(d.sub_lon / SUB).astype(int)

    # 每个 (year,row,col) 对应的候选集合（同一子格可能被多个候选覆盖）
    cells = {}
    for r in d.itertuples():
        cells.setdefault((r.year, r.row, r.col), set()).add(r.cand)
    log(f"有火子格 {len(cells):,} 个（按 年×行×列 去重）")

    # 按年 BFS；与 p2_fire_complex.py 同规则：八邻域，同年才连
    by_year = {}
    for (y, rr, cc) in cells:
        by_year.setdefault(y, set()).add((rr, cc))

    comps = []
    for y, keys in by_year.items():
        seen = set()
        for k0 in sorted(keys):          # 排序只影响编号，不影响成员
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
            cands = set()
            for (rr, cc) in members:
                cands |= cells[(y, rr, cc)]
            comps.append(dict(year=y, members=members, cands=tuple(sorted(cands))))
    log(f"BFS 复算火场数：{len(comps)}（应等于 {len(comp)}）")
    if len(comps) != len(comp):
        raise SystemExit("火场数不一致，停止")

    # 与已交付火场表对齐：key = (year, 候选集合, 子格数, 面积, 质心)
    #   p2_fire_complex.py 的 complex_id 依次按 BFS 生成，无法仅靠编号回溯；
    #   用面积+质心（均已四舍五入写到 CSV）联合匹配，确保编号沿用已交付版本。
    comp["cands_key"] = comp.candidates.fillna("").astype(str).apply(
        lambda s: tuple(sorted(x for x in s.split("|") if x)))

    def sub_cell_area(lat):
        return (SUB * 111.32 * np.cos(np.deg2rad(lat + SUB / 2))) * (SUB * 110.57)

    def comp_key(year, cands, cells_):
        rec = []
        for (rr, cc) in cells_:
            g = d[(d.year == year) & (d.row == rr) & (d.col == cc)]
            x = g.sort_values("burn_frac", ascending=False).iloc[0]
            rec.append((float(x.sub_lon), float(x.sub_lat), float(x.burn_frac)))
        area = sum(bf * sub_cell_area(la) for (_, la, bf) in rec)
        sw = sum(bf for (_, _, bf) in rec)
        clon = sum(lo * bf for (lo, _, bf) in rec) / sw
        clat = sum(la * bf for (_, la, bf) in rec) / sw
        return (year, tuple(sorted(cands)), len(cells_), round(area, 1),
                round(clon, 2), round(clat, 2))

    key2id = {}
    dup_keys = 0
    for r in comp.itertuples():
        k = (int(r.year), r.cands_key, int(r.n_subcells),
             round(float(r.area_km2), 1), round(float(r.centroid_lon), 2),
             round(float(r.centroid_lat), 2))
        if k in key2id:
            dup_keys += 1
        key2id[k] = r.complex_id
    log(f"已交付火场表 key 数：{len(key2id)}（重复 key {dup_keys}）")

    rows = []
    unmatched = []
    for c in comps:
        key = comp_key(c["year"], c["cands"], c["members"])
        cid = key2id.get(key)
        if cid is None:
            unmatched.append(key)
            continue
        for (rr, cc) in c["members"]:
            # 取该子格的行（同一子格多候选时取最大 burn_frac，面积权重口径一致）
            g = d[(d.year == c["year"]) & (d.row == rr) & (d.col == cc)]
            x = g.sort_values("burn_frac", ascending=False).iloc[0]
            rows.append(dict(complex_id=cid, year=c["year"],
                             sub_lon=float(x.sub_lon), sub_lat=float(x.sub_lat),
                             burn_frac=float(x.burn_frac)))
    if unmatched:
        log(f"!! {len(unmatched)} 个复算火场无法与已交付表对齐：")
        for k in unmatched[:20]:
            log("   " + repr(k))

    out = pd.DataFrame(rows).drop_duplicates(["complex_id", "sub_lon", "sub_lat"])
    out = out.sort_values(["complex_id", "sub_lat", "sub_lon"]).reset_index(drop=True)
    out.to_csv(OUT, index=False, encoding="utf-8-sig")
    log(f"写出 {OUT}：{len(out):,} 行，{out.complex_id.nunique()} 个火场")

    # 核对每个火场的子格数与已交付表
    cnt = out.groupby("complex_id").size().to_dict()
    bad = []
    for r in comp.itertuples():
        if cnt.get(r.complex_id, 0) != int(r.n_subcells):
            bad.append((r.complex_id, r.n_subcells, cnt.get(r.complex_id, 0)))
    if bad:
        log(f"!! 子格数不一致 {len(bad)} 个：{bad[:20]}")
    else:
        log("核对通过：80 个火场的子格数与 p2_fire_complexes.csv 完全一致")

    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))


if __name__ == "__main__":
    main()
