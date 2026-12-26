# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 本地后处理：BFS 聚类 + 斑块注册表 + 有符号边缘距离  (p2_local_build.py)

输入（GEE v8 导出，放在 gee_p2_data/）：
    P2_30m_2003_BLK1305_475_pixels_2003.csv       候选像元（pixel_class=fire/control）
    P2_30m_2003_BLK1305_475_mcd_pixels_2003.csv   500 m MCD 过火像元（燃烧日）

输出（gee_p2_data/）：
    p2_patch_registry.csv    每个斑块一行（面积、dnbr、core150、事件时间证据、合格标志）
    p2_pixel_master.csv      每个像元一行（patch_id、有符号 dist_to_edge、is_core150…）
    p2_build_summary.txt     断言结果与关键统计

为什么要本地做（而不是 GEE）：
    reduceToVectors + 逐斑块 reduceRegion 在实测密度下单月近 9000 次服务端缩减，跑不完；
    本地 BFS 是 O(n) 确定性算法，可复现、可加断言、能把"剔除多少碎斑块"写进审计表。

组会红线（脚本开头硬断言，不通过直接抛错）：
    len(df) > 0 ；pixel_key 唯一 ；像元间距 == 30.0 ± 0.1 m ；lon/lat 与 pixel_key 互咬
"""

import argparse
import os
import sys
import numpy as np
import pandas as pd

# ----------------------------------------------------------------------------- 参数
DATA_DIR = "gee_p2_data"

# v10 事件导出支持：--event EV2007_101_22 时自动用该事件的文件名与专属输出；
# 不传参则保持 2003 老流程，读写与原来完全一致。
_ap = argparse.ArgumentParser(description="P2 本地后处理（BFS + 斑块注册表 + 边缘距离）")
_ap.add_argument("--event", default=None,
                 help="事件号，如 EV2007_101_22；给出时读写该事件专属文件")
_ap.add_argument("--prefix", default=None,
                 help="GEE 导出文件名前缀（默认 P2_30m_<event> 或 2003 老前缀）")
_ap.add_argument("--year", type=int, default=None,
                 help="火年（默认从 event 解析，或 2003）")
_ARGS, _ = _ap.parse_known_args()
EVENT = _ARGS.event
if EVENT:
    PREFIX = _ARGS.prefix or f"P2_30m_{EVENT}"
    YEAR = _ARGS.year or int(EVENT[2:6])
else:
    PREFIX = _ARGS.prefix or "P2_30m_2003_BLK1305_475"
    YEAR = _ARGS.year or 2003
PIXELS_CSV = f"{PREFIX}_pixels_{YEAR}.csv"
MCD_CSV = f"{PREFIX}_mcd_pixels_{YEAR}.csv"

CELL_M = 30.0                 # Landsat 像元边长（米）
PIXEL_AREA_HA = (CELL_M * CELL_M) / 10000.0   # 0.09 ha

MMU_HA = 1.0                  # 最小制图单元：>= 1 ha 进注册表
EDGE_ANALYSIS_HA = 9.0        # >= 9 ha 且内缩后有核心区 -> 可做边缘距离分析
CORE_M = 150.0                # 内缩距离
MCD_BUFFER_M = 300.0          # 斑块取 MCD 时间证据时的缓冲半径
DOY_SPAN_MAX = 45             # 事件时间跨度上限（p90 - p10）

if EVENT:
    OUT_REGISTRY = os.path.join(DATA_DIR, f"p2_patch_registry_{EVENT}.csv")
    OUT_MASTER = os.path.join(DATA_DIR, f"p2_pixel_master_{EVENT}.csv")
    OUT_SUMMARY = os.path.join(DATA_DIR, f"p2_build_summary_{EVENT}.txt")
else:
    OUT_REGISTRY = os.path.join(DATA_DIR, "p2_patch_registry.csv")
    OUT_MASTER = os.path.join(DATA_DIR, "p2_pixel_master.csv")
    OUT_SUMMARY = os.path.join(DATA_DIR, "p2_build_summary.txt")

NEIGHBORS8 = [(-1, -1), (-1, 0), (-1, 1),
              (0, -1), (0, 1),
              (1, -1), (1, 0), (1, 1)]

_report = []


def log(msg=""):
    print(msg)
    _report.append(str(msg))


def die(msg):
    log("!! 断言失败：" + msg)
    with open(OUT_SUMMARY, "w", encoding="utf-8") as f:
        f.write("\n".join(_report))
    raise AssertionError(msg)


# ----------------------------------------------------------------------------- 读入
log("=" * 78)
log("P2 本地后处理：BFS 聚类 + 斑块注册表 + 有符号边缘距离")
log("=" * 78)
log(f"事件：{EVENT or PREFIX}　火年：{YEAR}　输入：{PIXELS_CSV}")

pix_path = os.path.join(DATA_DIR, PIXELS_CSV)
mcd_path = os.path.join(DATA_DIR, MCD_CSV)
if not os.path.exists(pix_path):
    die(f"找不到 {pix_path}（请先把 GEE 导出的 pixels CSV 放进 {DATA_DIR}/）")

px = pd.read_csv(pix_path)
log(f"读入像元表：{len(px):,} 行  ({pix_path})")
log("  pixel_class 分组：" + str(px.pixel_class.value_counts().to_dict()))

fire = px[px.pixel_class == "fire"].copy()
ctrl = px[px.pixel_class == "control"].copy()

# 单一火月硬门槛：v10 的 months 若填了多个月，同一空间像元可能以不同 fire_month
# 导出两次（pixel_key 不同）。BFS 用 (ix,iy) 网格索引，会把它压成一个格子，面积虚高。
if len(fire):
    _dup = int(fire.groupby(["x_m", "y_m"]).size().max())
    if _dup > 1:
        die(f"同一空间像元出现 {_dup} 次（多火月重复行）。请把 v10 的 months 改成单一主火月，"
            f"或先在导出表按 (x_m, y_m) 去重（保留哪个月需先定口径）。")

# --------------------------------------------------------------------- 组会硬断言
log("")
log("-" * 78)
log("【入口断言】")
log("-" * 78)

# 1) 非空
if not len(px) > 0:
    die("len(df) == 0")
if not len(fire) > 0:
    die("fire 像元为 0")
log(f"  [1] len(df) > 0                 OK  (fire={len(fire):,}, control={len(ctrl):,})")

# 2) 硬主键唯一
dup = int(px.pixel_key.duplicated().sum())
if dup != 0:
    die(f"pixel_key 有 {dup} 个重复")
log(f"  [2] pixel_key 唯一              OK")

# 3) 像元间距 30 m
#    注意：候选像元是散布的，列与列之间本来会有大空隙。
#    正确的断言是"所有间隔都是 30 m 的整数倍，且最小间隔正好 30 m"，
#    而不是"所有相邻间隔都等于 30 m"（后者在有空洞的栅格上必然失败）。
xs = np.sort(fire.x_m.unique())
ys = np.sort(fire.y_m.unique())
dx = np.diff(xs)
dy = np.diff(ys)
dx_ok = bool(np.abs(dx / CELL_M - np.round(dx / CELL_M)).max() < 0.01 and abs(dx.min() - CELL_M) < 0.1)
dy_ok = bool(np.abs(dy / CELL_M - np.round(dy / CELL_M)).max() < 0.01 and abs(dy.min() - CELL_M) < 0.1)
if not (dx_ok and dy_ok):
    die(f"像元间距不是 {CELL_M} m 的整数倍（dx={dx.min():.2f}~{dx.max():.2f}，"
        f"dy={dy.min():.2f}~{dy.max():.2f}）—— 投影或缩放错位，所有距离不可信")
log(f"  [3] 间距为 30 m 整数倍且最小 30 m  OK  (dx: {len(dx)} 个间隔, "
    f"min {dx.min():.0f}, max {dx.max():.0f} m)")

# 4) lon/lat 与 pixel_key 互咬
expect = (px.lon.mul(1e6).round().astype("int64").astype(str) + "_" +
          px.lat.mul(1e6).round().astype("int64").astype(str))
got = px.pixel_key.str.split("_").str[-2:].str.join("_")
bad = int((expect != got).sum())
if bad != 0:
    die(f"{bad} 行的 lon/lat 与 pixel_key 不一致")
log(f"  [4] lon/lat 与 pixel_key 咬合    OK")

# 5) 关键列无缺失
for col in ["x_m", "y_m", "dnbr", "baseline_obs", "post_obs"]:
    n = int(px[col].isna().sum())
    if n != 0:
        die(f"列 {col} 有 {n} 个缺失")
log(f"  [5] 关键列无缺失               OK")

# ------------------------------------------------------------------ 栅格索引与聚类
log("")
log("-" * 78)
log("【8 邻域 BFS 聚类】")
log("-" * 78)

x0, y0 = xs.min(), ys.min()
fire["ix"] = ((fire.x_m - x0) / CELL_M).round().astype(int)
fire["iy"] = ((fire.y_m - y0) / CELL_M).round().astype(int)
# 索引必须严格落在整数格点上，否则说明坐标有抖动
resx = np.abs(fire.x_m - (x0 + fire.ix * CELL_M)).max()
resy = np.abs(fire.y_m - (y0 + fire.iy * CELL_M)).max()
if max(resx, resy) > 0.5:
    die(f"像元坐标不能精确落到 {CELL_M} m 格点（最大残差 {max(resx, resy):.2f} m）")

cell2row = {(int(r.ix), int(r.iy)): idx for idx, r in fire.iterrows()}
patch_of = {}
patch_id = 0
stack = []
for key in cell2row:
    if key in patch_of:
        continue
    patch_id += 1
    patch_of[key] = patch_id
    stack.append(key)
    while stack:
        cx, cy = stack.pop()
        for ox, oy in NEIGHBORS8:
            nk = (cx + ox, cy + oy)
            if nk in cell2row and nk not in patch_of:
                patch_of[nk] = patch_id
                stack.append(nk)

fire["patch_id"] = [patch_of[(int(r.ix), int(r.iy))] for r in fire.itertuples()]
n_patch = patch_id
sizes = fire.groupby("patch_id").size()
log(f"  斑块总数：{n_patch:,}")
log(f"  像元数分布：min={sizes.min()} 中位={int(sizes.median())} max={sizes.max():,}")
for thr_ha in [0.5, 1.0, 2.0, 9.0, 20.0]:
    n = int((sizes * PIXEL_AREA_HA >= thr_ha).sum())
    area = float((sizes * PIXEL_AREA_HA)[sizes * PIXEL_AREA_HA >= thr_ha].sum())
    log(f"    >= {thr_ha:5.1f} ha 的斑块：{n:5d} 个，合计 {area:9.1f} ha")

# ----------------------------------------------------- 边界像元与有符号边缘距离
log("")
log("-" * 78)
log("【边界像元与距边缘距离（30 m 网格上精确欧氏距离）】")
log("-" * 78)


def edge_mask_of(df):
    """斑块内、8 邻域中存在非本斑块像元的像元 -> 边界像元。"""
    cells = set(zip(df.ix, df.iy))
    pids = dict(zip(zip(df.ix, df.iy), df.patch_id))
    is_edge = np.zeros(len(df), dtype=bool)
    for i, (x, y, pid) in enumerate(zip(df.ix, df.iy, df.patch_id)):
        for ox, oy in NEIGHBORS8:
            nk = (x + ox, y + oy)
            if nk not in cells or pids[nk] != pid:
                is_edge[i] = True
                break
    return is_edge


fire = fire.reset_index(drop=True)
fire["is_edge"] = edge_mask_of(fire)
log(f"  边界像元：{int(fire.is_edge.sum()):,} / {len(fire):,} "
    f"({fire.is_edge.mean()*100:.1f}%)")

edge_xy = fire.loc[fire.is_edge, ["x_m", "y_m"]].to_numpy()


def min_dist_to(query_xy, ref_xy, chunk=256):
    """query 每点到 ref 集合的最小欧氏距离（分块，纯 numpy）。"""
    out = np.empty(len(query_xy), dtype=float)
    for s in range(0, len(query_xy), chunk):
        blk = query_xy[s:s + chunk]
        d2 = ((blk[:, None, 0] - ref_xy[None, :, 0]) ** 2 +
              (blk[:, None, 1] - ref_xy[None, :, 1]) ** 2)
        out[s:s + chunk] = np.sqrt(d2.min(axis=1))
    return out


# fire 像元：到"本斑块"边界像元的距离
fire["dist_to_edge"] = 0.0
for pid, idx in fire.groupby("patch_id").groups.items():
    sub = fire.loc[idx]
    e = sub.loc[sub.is_edge, ["x_m", "y_m"]].to_numpy()
    q = sub[["x_m", "y_m"]].to_numpy()
    fire.loc[idx, "dist_to_edge"] = min_dist_to(q, e)

fire["is_core150"] = fire.dist_to_edge >= CORE_M
core_share = float(fire.is_core150.mean())
log(f"  fire：dist_to_edge 中位 {fire.dist_to_edge.median():.0f} m，"
    f"p90 {fire.dist_to_edge.quantile(0.9):.0f} m，max {fire.dist_to_edge.max():.0f} m")
log(f"  fire：>= {CORE_M:.0f} m 核心像元 {int(fire.is_core150.sum()):,} "
    f"({core_share*100:.1f}%)  <- 边缘距离分析的可用样本上限")

# 与 GEE 的 in_core150 交叉验证
if "in_core150" in fire.columns:
    agree = float((fire.in_core150.astype(bool) == fire.is_core150).mean())
    log(f"  与 GEE 的 in_core150 一致率：{agree*100:.1f}%（GEE 用 focalMin 形态学，"
        f"本地用精确距离，允许轻微差异）")

# control 像元：到最近斑块边界像元的距离（取负）
if len(ctrl) > 0:
    ctrl = ctrl.reset_index(drop=True)
    ctrl["dist_to_edge"] = -min_dist_to(ctrl[["x_m", "y_m"]].to_numpy(), edge_xy)
    ctrl["is_core150"] = False
    ctrl["patch_id"] = 0
    log(f"  control：|dist_to_edge| 中位 {(-ctrl.dist_to_edge).median():.0f} m，"
        f"范围 {(-ctrl.dist_to_edge).max():.0f} ~ {(-ctrl.dist_to_edge).min():.0f} m")

# ------------------------------------------------------------- MCD 事件时间证据
log("")
log("-" * 78)
log("【事件时间证据（MCD 燃烧日）】")
log("-" * 78)

mcd_km2 = 22.0
if os.path.exists(mcd_path):
    mcd = pd.read_csv(mcd_path)
    mcd_km2 = len(mcd) * 0.25
    log(f"  MCD 过火像元：{len(mcd):,} 个；燃烧日 {mcd.burn_date.min()} ~ {mcd.burn_date.max()}")

    # 统一到同一个"局部米制"平面：以研究块中心为原点，用经纬度换算。
    # 两边（fire 与 MCD）都用这套坐标，绝不能拿 lon/lat 直接当平面坐标，
    # 也不能拿经纬度换算的米制去和 EASE-Grid 的 x_m/y_m 混算（原点不同）。
    lon0, lat0 = float(px.lon.mean()), float(px.lat.mean())
    kx = 111320.0 * np.cos(np.deg2rad(lat0))
    ky = 110574.0
    fx = (fire.lon.to_numpy() - lon0) * kx
    fy = (fire.lat.to_numpy() - lat0) * ky
    mx = (mcd.lon.to_numpy() - lon0) * kx
    my = (mcd.lat.to_numpy() - lat0) * ky
    log(f"  局部米制原点 (lon0, lat0) = ({lon0:.4f}, {lat0:.4f})，kx={kx:.1f} m/deg")

    patch_mcd = {}
    for pid, idx in fire.groupby("patch_id").groups.items():
        idx = np.asarray(idx)
        d2 = np.full(len(mcd), np.inf)
        for i in idx:
            d2 = np.minimum(d2, (mx - fx[i]) ** 2 + (my - fy[i]) ** 2)
        hit = np.where(d2 <= MCD_BUFFER_M ** 2)[0]
        if len(hit):
            doy = mcd.burn_doy.to_numpy()[hit]
            patch_mcd[pid] = (len(hit), float(np.percentile(doy, 10)),
                              float(np.percentile(doy, 50)), float(np.percentile(doy, 90)))
else:
    log(f"  !! 找不到 {mcd_path}，跳过时间证据")
    patch_mcd = {}

# --------------------------------------------------------------- 斑块注册表
log("")
log("-" * 78)
log("【斑块注册表】")
log("-" * 78)

reg = []
for pid, sub in fire.groupby("patch_id"):
    n = len(sub)
    area_ha = n * PIXEL_AREA_HA
    r = {
        "patch_id": pid,
        "n_pixels": n,
        "area_ha": area_ha,
        "area_km2": area_ha / 100.0,
        "lon_centroid": float(sub.lon.mean()),
        "lat_centroid": float(sub.lat.mean()),
        "x_min": float(sub.x_m.min()), "x_max": float(sub.x_m.max()),
        "y_min": float(sub.y_m.min()), "y_max": float(sub.y_m.max()),
        "span_x_m": float(sub.x_m.max() - sub.x_m.min() + CELL_M),
        "span_y_m": float(sub.y_m.max() - sub.y_m.min() + CELL_M),
        "dnbr_mean": float(sub.dnbr.mean()),
        "dnbr_p50": float(sub.dnbr.median()),
        "dnbr_max": float(sub.dnbr.max()),
        "edge_pixels": int(sub.is_edge.sum()),
        "core150_pixels": int(sub.is_core150.sum()),
        "core150_share": float(sub.is_core150.mean()),
        "max_dist_to_edge_m": float(sub.dist_to_edge.max()),
        "baseline_obs_min": int(sub.baseline_obs.min()),
        "post_obs_min": int(sub.post_obs.min()),
        "fire_month": int(sub.fire_month.iloc[0]),
        "passes_mmu_1ha": bool(area_ha >= MMU_HA),
        "passes_edge_analysis": bool(area_ha >= EDGE_ANALYSIS_HA and sub.is_core150.any()),
    }
    if pid in patch_mcd:
        nm, p10, p50, p90 = patch_mcd[pid]
        r.update({"mcd_cells_in_300m": nm, "burn_doy_p10": p10,
                  "burn_doy_p50": p50, "burn_doy_p90": p90,
                  "doy_span": p90 - p10,
                  "doy_span_ok": bool(p90 - p10 <= DOY_SPAN_MAX)})
    else:
        r.update({"mcd_cells_in_300m": 0, "burn_doy_p10": np.nan,
                  "burn_doy_p50": np.nan, "burn_doy_p90": np.nan,
                  "doy_span": np.nan, "doy_span_ok": False})
    reg.append(r)

reg = pd.DataFrame(reg).sort_values("area_ha", ascending=False).reset_index(drop=True)
reg["patch_rank"] = np.arange(1, len(reg) + 1)

n_mmu = int(reg.passes_mmu_1ha.sum())
n_edge = int(reg.passes_edge_analysis.sum())
log(f"  斑块数 {len(reg):,}；过 {MMU_HA:.0f} ha MMU 的 {n_mmu:,} 个；"
    f"可做边缘距离分析（>= {EDGE_ANALYSIS_HA:.0f} ha 且有核心区）的 {n_edge:,} 个")
if n_edge:
    log(f"  可分析斑块的面积（ha）：{sorted(reg.loc[reg.passes_edge_analysis, 'area_ha'].round(1).tolist(), reverse=True)[:15]}")
    log(f"  可分析斑块的核心像元合计：{int(reg.loc[reg.passes_edge_analysis, 'core150_pixels'].sum()):,}")
    log(f"  可分析斑块中 doy_span_ok 的：{int(reg.loc[reg.passes_edge_analysis, 'doy_span_ok'].sum()):,}")

# ------------------------------------------------------------------ 输出
master = pd.concat([fire, ctrl], ignore_index=True) if len(ctrl) else fire.copy()
keep = ["pixel_key", "pixel_class", "patch_id", "lon", "lat", "x_m", "y_m", "block_id",
        "fire_year", "fire_month", "dnbr", "baseline_obs", "post_obs",
        "dist_to_edge", "is_core150"]
master = master[[c for c in keep if c in master.columns]]
master["dist_to_edge"] = master.dist_to_edge.round(2)

reg.to_csv(OUT_REGISTRY, index=False, encoding="utf-8-sig")
master.to_csv(OUT_MASTER, index=False, encoding="utf-8-sig")
log("")
log(f"已写出：{OUT_REGISTRY}  ({len(reg)} 行)")
log(f"已写出：{OUT_MASTER}    ({len(master)} 行)")

# ------------------------------------------------------------------ 结论
log("")
log("-" * 78)
log("【结论】")
log("-" * 78)
log(f"  候选面积 {len(fire)*PIXEL_AREA_HA/100:.2f} km²（MCD 过火 {mcd_km2:.1f} km²，比值 "
    f"{len(fire)*PIXEL_AREA_HA/100/mcd_km2:.2f}）")
log(f"  dnbr 中位 {fire.dnbr.median():.3f}（阈值 0.30）")
log(f"  斑块 {len(reg)} 个，中位面积 {reg.area_ha.median():.2f} ha，最大 {reg.area_ha.max():.2f} ha")
log(f"  核心像元 {int(fire.is_core150.sum())} 个（占 {core_share*100:.1f}%）")
log(f"  可做边缘距离分析的斑块：{n_edge} 个")
if n_edge == 0:
    log("  => 该块该年不足以支撑边缘距离分析：需要放宽 EDGE_ANALYSIS_HA、")
    log("     或换年份（2011 有 154 个森林过火像元）/换块，或把对照设计改为")
    log("     \"按距最近斑块边界距离分层\"而不是要求斑块内部够厚。")

with open(OUT_SUMMARY, "w", encoding="utf-8") as f:
    f.write("\n".join(_report))
print(f"\n（完整报告已写入 {OUT_SUMMARY}）")
