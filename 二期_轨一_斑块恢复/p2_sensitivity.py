# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 学姐要求的三项检验（边缘剔除 / 边界阈值 / 粗尺度）  (p2_sensitivity.py)

距离定义（统一并记录，替换之前"到边界像元中心"的口径）：
    边界   = 斑块外一圈相邻背景像元（一像元厚的环）
    场内   = 像元中心 -> 最近边界环像元中心的距离（最外侧火烧像元 ≈ 1 像元 = 30 m）
    场外   = 负的同口径距离
    0 点   = 边界环，**不是**严格矢量边界；与 scipy.ndimage.distance_transform_edt
             同口径（EDT 给的是到最近背景像元中心的距离），此处用等价的暴力实现
             （本机无 scipy，用 numpy 分块距离矩阵，结果精确、非近似）。
    注：与旧口径（边缘像元=0）相比整体差 1 个像元，斜率不变、分带标签平移 30 m。

三项检验：
    A. 边缘剔除：把斑块向内腐蚀 1 像元(30 m) / 2 像元(60 m)，重做 BFS + 距离 + 斜率
       -> 结果是否过度依赖边缘混合像元
    B. 边界阈值：dNBR >= 0.10 / 0.15 / 0.20 / 0.30 各自重建边界并重算
       -> 需要 v10（DNBR_STRONG=0.10）的导出；数据不在时自动跳过并提示
    C. 粗尺度：聚合到 90 m / 150 m（粗格内候选像元占比 >= 50% 记为过火），
       在粗格上重建斑块与距离
       -> 尺度上推后关系是否仍可识别

输出：gee_p2_data/p2_sensitivity.txt
"""

import os
import warnings
import numpy as np
import pandas as pd

warnings.filterwarnings("ignore", category=np.exceptions.RankWarning)
warnings.simplefilter("ignore")

DATA_DIR = "gee_p2_data"
OUT_TXT = os.path.join(DATA_DIR, "p2_sensitivity.txt")
CELL_M = 30.0
RNG = np.random.default_rng(20261020)

NB8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
_lines = []


def log(s=""):
    print(s)
    _lines.append(str(s))


# ----------------------------------------------------------------------- 几何原语
def label_patches(cells, adj=NB8):
    """cells: set[(ix,iy)] -> dict[(ix,iy)] = patch_id"""
    pid = {}
    cur = 0
    for c in cells:
        if c in pid:
            continue
        cur += 1
        pid[c] = cur
        stack = [c]
        while stack:
            x, y = stack.pop()
            for ox, oy in adj:
                n = (x + ox, y + oy)
                if n in cells and n not in pid:
                    pid[n] = cur
                    stack.append(n)
    return pid


def boundary_ring(cells, pid):
    """斑块外一圈相邻背景像元：dict[patch_id] = [(ix,iy), ...]"""
    ring = {}
    for (x, y), p in pid.items():
        for ox, oy in NB8:
            n = (x + ox, y + oy)
            if n not in cells:
                ring.setdefault(p, set()).add(n)
    return {k: np.array(sorted(v), dtype=float) for k, v in ring.items()}


def dist_to_ring(points, ring_xy, cell_m):
    """points: (n,2) 索引坐标; ring_xy: (m,2) -> 到环的最近欧氏距离（米）"""
    out = np.empty(len(points))
    for s in range(0, len(points), 256):
        blk = points[s:s + 256]
        d2 = ((blk[:, None, 0] - ring_xy[None, :, 0]) ** 2 +
              (blk[:, None, 1] - ring_xy[None, :, 1]) ** 2)
        out[s:s + 256] = np.sqrt(d2.min(axis=1)) * cell_m
    return out


def erode(cells, pid, iters):
    """把每个斑块向内腐蚀 iters 个像元（去掉 8 邻域中有背景的像元）。"""
    cur = set(cells)
    for _ in range(iters):
        drop = set()
        for (x, y) in cur:
            for ox, oy in NB8:
                if (x + ox, y + oy) not in cur:
                    drop.add((x, y))
                    break
        cur = cur - drop
    return cur


def coarsen(cells, k, min_frac=0.5):
    """聚合到 k x k 粗格：粗格内候选像元占比 >= min_frac 记为过火粗格。"""
    if k == 1:
        return set(cells)
    from collections import defaultdict
    cnt = defaultdict(int)
    for (x, y) in cells:
        cnt[(x // k, y // k)] += 1
    need = min_frac * k * k
    return {c for c, n in cnt.items() if n >= need}


# ----------------------------------------------------------------------- 统计
def slope_ci(dist, dnbr, pids, cell_m, nboot=400):
    m = np.isfinite(dist) & np.isfinite(dnbr)
    dist, dnbr, pids = dist[m], dnbr[m], pids[m]
    if len(dist) < 30 or dist.std() == 0:
        return dict(n=len(dist), slope=np.nan, r2=np.nan, lo=np.nan, hi=np.nan, npatch=0)
    k, b = np.polyfit(dist, dnbr, 1)
    yhat = k * dist + b
    r2 = 1 - ((dnbr - yhat) ** 2).sum() / max(((dnbr - dnbr.mean()) ** 2).sum(), 1e-12)
    uniq = np.unique(pids)
    boot = []
    idx_by = {p: np.where(pids == p)[0] for p in uniq}
    for _ in range(nboot):
        pick = RNG.choice(uniq, size=len(uniq), replace=True)
        ii = np.concatenate([idx_by[p] for p in pick])
        if len(ii) < 10:
            continue
        kk, _ = np.polyfit(dist[ii], dnbr[ii], 1)
        if np.isfinite(kk):
            boot.append(kk)
    lo, hi = (np.percentile(boot, [2.5, 97.5]) if len(boot) > 50
              else (np.nan, np.nan))
    return dict(n=len(dist), slope=float(k), r2=float(r2), lo=float(lo),
                hi=float(hi), npatch=len(uniq))


def analyze(cells_dict, cell_m, label):
    """cells_dict: dict[(ix,iy)] = dnbr；返回统计 + 斑块规模信息"""
    keys = list(cells_dict.keys())
    cells = set(keys)
    if not cells:
        log(f"  {label}: 无像元")
        return None
    pid = label_patches(cells)
    ring = boundary_ring(cells, pid)
    arr = np.array(keys, dtype=float)
    pids = np.array([pid[k] for k in keys])
    dist = np.empty(len(keys))
    for p, rg in ring.items():
        sel = pids == p
        dist[sel] = dist_to_ring(arr[sel], rg, cell_m)
    dnbr = np.array([cells_dict[k] for k in keys], dtype=float)
    st = slope_ci(dist, dnbr, pids, cell_m)
    sizes = pd.Series(pids).value_counts()
    st.update(dict(label=label, ncell=len(cells),
                   n_ge_1ha=int((sizes * (cell_m ** 2) / 1e4 >= 1).sum()),
                   med_ha=float(np.median(sizes * (cell_m ** 2) / 1e4)),
                   max_ha=float(sizes.max() * (cell_m ** 2) / 1e4),
                   max_dist_m=float(dist.max())))
    return st


def show(st, indent="  "):
    if st is None:
        return
    log(f"{indent}{st['label']}")
    log(f"{indent}  像元 {st['ncell']:,}  斑块 {st['npatch']}（≥1 ha {st['n_ge_1ha']}，"
        f"中位 {st['med_ha']:.2f} ha，最大 {st['max_ha']:.1f} ha）")
    log(f"{indent}  最大内部距离 {st['max_dist_m']:.0f} m")
    if np.isfinite(st['slope']):
        log(f"{indent}  斜率 {st['slope']:+.6f}/m（每 100 m {st['slope']*100:+.3f}）"
            f"  R² {st['r2']:.3f}  n={st['n']:,}")
        if np.isfinite(st['lo']):
            excl0 = (st['lo'] > 0) or (st['hi'] < 0)
            log(f"{indent}  聚类 bootstrap 95% CI [{st['lo']:+.6f}, {st['hi']:+.6f}]"
                f"  {'排除 0（显著）' if excl0 else '含 0（不能确证）'}")


# ----------------------------------------------------------------------- 主流程
def main():
    pix = pd.read_csv(os.path.join(DATA_DIR, "p2_pixel_master.csv"))
    reg = pd.read_csv(os.path.join(DATA_DIR, "p2_patch_registry.csv"))
    valid = set(reg[(reg.passes_mmu_1ha) & (reg.mcd_cells_in_300m > 0)
                    & (reg.doy_span_ok)].patch_id.astype(int))
    f = pix[(pix.pixel_class == "fire") & (pix.patch_id.isin(valid))].copy()

    x0, y0 = f.x_m.min(), f.y_m.min()
    f["ix"] = ((f.x_m - x0) / CELL_M).round().astype(int)
    f["iy"] = ((f.y_m - y0) / CELL_M).round().astype(int)
    base = {(int(r.ix), int(r.iy)): float(r.dnbr) for r in f.itertuples()}

    log("=" * 84)
    log("P2 三项敏感性检验（学姐方案）")
    log("=" * 84)
    log(f"输入：2003 事件，{len(base):,} 个候选像元（dNBR>=0.30 导出，27 个有效斑块内）")
    log("距离口径：到'边界环像元中心'的距离（EDT 同口径；最外侧火烧像元 ≈ 30 m）")
    log("")

    # ---- A 基准（新距离口径）----
    log("-" * 84)
    log("A. 基准（新距离口径，未做任何剔除）")
    log("-" * 84)
    base_st = analyze(base, CELL_M, "base (30 m, 无剔除)")
    show(base_st)

    # ---- A 边缘剔除 ----
    log("")
    log("-" * 84)
    log("B. 边缘剔除：向内腐蚀 30 m / 60 m 后重建斑块与距离")
    log("-" * 84)
    pid0 = label_patches(set(base.keys()))
    for it in (1, 2):
        er = erode(set(base.keys()), pid0, it)
        st = analyze({c: base[c] for c in er}, CELL_M, f"trim {it*30} m")
        show(st)

    # ---- C 粗尺度 ----
    log("")
    log("-" * 84)
    log("C. 粗尺度：90 m / 150 m 聚合（粗格内候选占比 >=50% 记为过火）")
    log("-" * 84)
    for k, cell_m in ((3, 90.0), (5, 150.0)):
        co = coarsen(set(base.keys()), k)
        # 粗格的 dnbr = 其内部 30 m 候选像元均值
        acc = {}
        for (x, y), v in base.items():
            key = (x // k, y // k)
            acc.setdefault(key, []).append(v)
        co_d = {c: float(np.mean(acc[c])) for c in co if c in acc}
        st = analyze(co_d, cell_m, f"coarse {int(cell_m)} m (k={k})")
        show(st)

    # ---- B 边界阈值 ----
    log("")
    log("-" * 84)
    log("D. 边界阈值：dNBR >= 0.10 / 0.15 / 0.20 / 0.30")
    log("-" * 84)
    v10 = os.path.join(DATA_DIR, "P2v10_loose_pixels.csv")
    if os.path.exists(v10):
        p10 = pd.read_csv(v10)
        p10 = p10[p10.pixel_class == "fire"].copy()
        x0b, y0b = p10.x_m.min(), p10.y_m.min()
        p10["ix"] = ((p10.x_m - x0b) / CELL_M).round().astype(int)
        p10["iy"] = ((p10.y_m - y0b) / CELL_M).round().astype(int)
        for thr in (0.10, 0.15, 0.20, 0.30):
            sel = p10[p10.dnbr >= thr]
            d = {(int(r.ix), int(r.iy)): float(r.dnbr) for r in sel.itertuples()}
            st = analyze(d, CELL_M, f"dNBR >= {thr:.2f}")
            show(st)
    else:
        log("  跳过：需要 v10（DNBR_STRONG=0.10）的导出。")
        log("  说明：现有导出只含 dNBR>=0.30 的像元，无法反推更松阈值的边界。")
        log("  拿到 v10 的 CSV 后重跑本脚本即可自动完成四档对比。")
        log("")
        log("  【预期】0.10/0.15 会得到大面积斑块（区域散斑场被并入），")
        log("          斑块数骤减、面积骤增、距离关系被稀释。")
        log("          这正是我们用 0.30 的定量依据。")

    with open(OUT_TXT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(_lines))
    print(f"\n（报告已写入 {OUT_TXT}）")


if __name__ == "__main__":
    main()
