# -*- coding: utf-8 -*-
"""
从 v9 生成 gee_p2_pixel_export_v10.js

v10 相对 v9 的唯一改动（数据侧逻辑不变）：
  1) EVENTS 从旧的 10 个 0.7° 小测块 → 18 个正式短名单（主火场 Cxxxx_xxx）
  2) 研究区从 0.35° 矩形 → 该事件主火场的 0.25° 子格并集
  3) PREFIX 从 year+BLK 编号 → 事件号（P2_30m_EV2007_101_22）
  4) 火月支持由预筛的主火月回填（EVENTS 块带 BEGIN/END 标记，可重复刷新）

运行：python p2_build_export_v10.py
输出：gee_p2_pixel_export_v10.js
"""
import re
import sys
import p2_export_config as cfg

SRC = "gee_p2_pixel_export_v9.js"
OUT = "gee_p2_pixel_export_v10.js"

HEADER = r"""// =====================================================================================
// P2 / 轨一 —— v10：18 个正式短名单事件的像元 × 火后年份恢复轨迹导出
// gee_p2_pixel_export_v10.js
// =====================================================================================
// 【与 v9 的区别（算法/列不变，只换事件与研究区）】
//   * EVENTS = 18 个「独立火场候选」（p2_event_shortlist_formal.csv）
//   * REGION = 该事件主火场（main_complex）的 0.25° 子格并集 ∩ 中国境内（FAO/GAUL）
//       —— 不是 3° 候选格，也不是矩形 bbox；子格来自 p2_complex_subcells.csv
//       —— 不裁中国境内外来火会混进研究区（EV2007_101_22 主火场落在老挝）
//   * PREFIX = P2_30m_<事件号>，如 P2_30m_EV2007_101_22
//   * T2 audit 新增 coverage_A（MCD 覆盖率 / 查漏判，口径同 threshold_metrics_v2）：
//       分子 |dNBR>=0.30 候选 ∧ MCD 森林过火|、分母 |MCD 森林过火|，均在 30 m 计数
//   * 火月 months 由 P2_candidate_fire_months 的主火月回填（未跑预筛时暂为 [3,4]）
//       先跑慢恢复预筛并执行 p2_slow_recovery_rank.py 回填火月，再导出；
//       未回填就直接跑可能跨月重复（本地 p2_local_build.py 会硬断言拦下）
//
// 【跑法】只改 EVENT_INDEX（0..17）-> Run -> Tasks 里 RUN ALL（5 个任务）
//   T1 mcd_counts(12 行)  T2 audit  T3 pixels  T4 mcd_pixels  T5 climate
//   建议先跑 2–3 场确认本地流程，再扩到 4–8 场。
//
// 【两个必须先知道的口径】
//   1) 本地 p2_local_build.py 目前按「单一火月」验证过；若 months 填了多个月，
//      同一空间像元可能以不同 fire_month 导出两次（pixel_key 不同），本地会硬拦。
//      所以 EVENTS 里默认只放主火月；要合并多月，先改本地去重逻辑。
//   2) 候选定义仍是：dNBR>=0.30 ∧ obs>=2 ∧ 同月 MCD 支撑<=500 m ∧ 森林(IGBP 1-5)，
//      窗口 = 火月结束 + 30 天起、120 天；nbr_m1 是同窗口上一年。
//      （dNBR>=0.15 是区域散斑场，已弃用；不要回退）
//
// 【已验证事实（不要回退）】
//   * 零 getInfo：所有结果走 Drive 任务，Console 只输出静态文字
//   * 要素几何置空 => CSV 无 .geo 列；pixel_key 为硬主键
//   * 像元间距 30 m、block_id 为 50 km 米制网格（空间阻断 CV 用）
//   * 2003 黑龙江东部事件已实测：120 原始斑块 -> 44 (>=1 ha) -> 27 有效斑块
// =====================================================================================


"""


def replace_once(text, old, new, label):
    if old not in text:
        raise SystemExit("找不到替换锚点：" + label)
    if text.count(old) != 1:
        raise SystemExit("替换锚点不唯一：" + label)
    return text.replace(old, new)


def main():
    with open(SRC, "r", encoding="utf-8") as fh:
        text = fh.read()

    # 1) 头部
    anchor = "// -------------------------------------------------------------------------------------\n// 1. 参数"
    i = text.find(anchor)
    if i < 0:
        raise SystemExit("找不到参数段")
    text = HEADER + text[i:]

    # 2) EVENTS 块
    start_marker = "// -------------------------------------------------------------------------------------\n// 事件清单（来自 p2_sample_feasibility_audit.csv"
    i = text.find(start_marker)
    if i < 0:
        raise SystemExit("找不到 EVENTS 段")
    end_marker = "var FIRE_MONTHS = EV.months;"
    j = text.find(end_marker, i)
    if j < 0:
        raise SystemExit("找不到 FIRE_MONTHS 行")
    j += len(end_marker)
    events = cfg.load_formal_events()
    months = cfg.months_from_exports(events)
    block = """// -------------------------------------------------------------------------------------
// 事件清单：18 个正式短名单（独立火场候选）
//   cells = 该事件主火场的 0.25° 子格左下角；REGION = 这些子格的并集
//   months = 主火月（P2_candidate_fire_months 的最大月；未跑预筛时默认 [3,4]）
// 跑法：只改 EVENT_INDEX -> Run -> Tasks 里 RUN ALL（5 个任务）
// -------------------------------------------------------------------------------------

%s

var EVENT_INDEX = 0;          // ← 只改这个数字（0..%d）

var EV = EVENTS[EVENT_INDEX];
var EVENT_NAME = EV.id;
var COMPLEX_ID = EV.complex;
var YEAR = EV.year;
var CELLS = EV.cells;
var FIRE_MONTHS = EV.months;""" % (cfg.events_block(events, months), len(events) - 1)
    text = text[:i] + block + text[j:]

    # 3) PREFIX
    old_prefix = ("var PREFIX = 'P2_30m_' + YEAR + '_BLK' +\n"
                  "  String(Math.round(BLOCK_LON * 10)) + '_' + String(Math.round(BLOCK_LAT * 10));")
    text = replace_once(text, old_prefix,
                        "var PREFIX = 'P2_30m_' + EVENT_NAME;", "PREFIX")

    # 4) REGION
    old_region = ("var REGION = ee.Geometry.Rectangle([\n"
                  "  BLOCK_LON - BLOCK_HALF_DEG, BLOCK_LAT - BLOCK_HALF_DEG,\n"
                  "  BLOCK_LON + BLOCK_HALF_DEG, BLOCK_LAT + BLOCK_HALF_DEG\n"
                  "]);")
    new_region = ("// 中国境内裁切（FAO/GAUL，与 gee_p2_event_scan_v3.js 同口径）\n"
                  "var CHINA = ee.FeatureCollection('FAO/GAUL/2015/level0')\n"
                  "  .filter(ee.Filter.eq('ADM0_NAME', 'China')).geometry();\n\n"
                  "// 主火场 = 多个 0.25° 子格的并集（不是矩形），并裁到中国境内\n"
                  "function regionOfCells(cells) {\n"
                  "  var polys = [];\n"
                  "  for (var i = 0; i < cells.length; i++) {\n"
                  "    var x = cells[i][0];\n"
                  "    var y = cells[i][1];\n"
                  "    polys.push([[[x, y], [x + 0.25, y], [x + 0.25, y + 0.25],\n"
                  "      [x, y + 0.25], [x, y]]]);\n"
                  "  }\n"
                  "  return ee.Geometry.MultiPolygon(polys);\n"
                  "}\n"
                  "var REGION = regionOfCells(CELLS).intersection(CHINA);")
    text = replace_once(text, old_region, new_region, "REGION")

    # 5) 审核表增加 MCD 覆盖率（查漏判）—— 口径同 gee_p2_threshold_metrics_v2.js
    #    指标 A = |dNBR>=0.30 候选 ∧ MCD 森林过火| / |MCD 森林过火|，均在 30 m 上计数
    old_audit = """  // 审计
  var candPixels = countAt(candidateMask, 'dnbr', LANDSAT_SCALE_M, REGION);
  var cleanPixels = countAt(candidateClean, 'candidate_clean', LANDSAT_SCALE_M, REGION);
  var mcdCells = countCells(mcdSeed, 'mcd_seed', REGION);
  var mcdKm2 = mcdCells.multiply(0.25);
  var candKm2 = candPixels.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(1e6);

  auditRows.push(ee.Feature(null, {
    year: YEAR, fire_month: month,
    mcd_forest_cells: mcdCells, mcd_km2: mcdKm2,
    candidate_pixels: candPixels, candidate_km2: candKm2,
    area_ratio: candKm2.divide(mcdKm2.max(0.0001)),
    despeckled_pixels: cleanPixels,"""
    new_audit = """  // 审计
  var candPixels = countAt(candidateMask, 'dnbr', LANDSAT_SCALE_M, REGION);
  var cleanPixels = countAt(candidateClean, 'candidate_clean', LANDSAT_SCALE_M, REGION);
  var mcdCells = countCells(mcdSeed, 'mcd_seed', REGION);
  var mcdKm2 = mcdCells.multiply(0.25);
  var candKm2 = candPixels.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(1e6);

  // MCD 覆盖率（查漏判，指标 A）：与 gee_p2_threshold_metrics_v2.js 同口径，
  //   分子/分母都在 30 m 上计数（mcdSeed 已重投影到 500 m，这里再按 30 m 统计）
  var mcdPix30 = countAt(mcdSeed, 'mcd_seed', LANDSAT_SCALE_M, REGION);
  var candInMcd = countAt(candidateMask.and(mcdSeed.eq(1)).rename('dnbr'), 'dnbr', LANDSAT_SCALE_M, REGION);
  var coverageA = ee.Number(ee.Algorithms.If(mcdPix30.gt(0), candInMcd.divide(mcdPix30), 0));

  auditRows.push(ee.Feature(null, {
    year: YEAR, fire_month: month,
    mcd_forest_cells: mcdCells, mcd_km2: mcdKm2,
    candidate_pixels: candPixels, candidate_km2: candKm2,
    area_ratio: candKm2.divide(mcdKm2.max(0.0001)),
    n_mcd_forest_pixels_30m: mcdPix30,
    n_cand_inside_mcd_30m: candInMcd,
    coverage_A: coverageA,
    despeckled_pixels: cleanPixels,"""
    text = replace_once(text, old_audit, new_audit, "audit coverage A")

    old_sel = """  selectors: ['year', 'fire_month', 'mcd_forest_cells', 'mcd_km2',
    'candidate_pixels', 'candidate_km2', 'area_ratio',
    'despeckled_pixels', 'baseline_scenes', 'post_scenes',
    'post_year_scenes_p1', 'post_year_scenes_p5',
    'baseline_start', 'post_start']"""
    new_sel = """  selectors: ['year', 'fire_month', 'mcd_forest_cells', 'mcd_km2',
    'candidate_pixels', 'candidate_km2', 'area_ratio',
    'n_mcd_forest_pixels_30m', 'n_cand_inside_mcd_30m', 'coverage_A',
    'despeckled_pixels', 'baseline_scenes', 'post_scenes',
    'post_year_scenes_p1', 'post_year_scenes_p5',
    'baseline_start', 'post_start']"""
    text = replace_once(text, old_sel, new_sel, "audit selectors")

    # 6) 控制台输出
    old_print = ("print('年份 ' + YEAR + '，块 (' + BLOCK_LON + ', ' + BLOCK_LAT + ')，半径 ' + BLOCK_HALF_DEG);")
    new_print = ("print('事件 ' + EVENT_NAME + '（主火场 ' + COMPLEX_ID + '），年份 ' + YEAR +\n"
                 "  '，主火场 ' + CELLS.length + ' 个子格，火月 ' + FIRE_MONTHS.join(','));")
    text = replace_once(text, old_print, new_print, "console print")

    # 6) 地图中心 + 中国边界图层（截图核查跨境用）
    text = replace_once(text, "Map.centerObject(REGION, 9);", "Map.centerObject(REGION, 10);", "Map.centerObject")
    text = replace_once(
        text,
        "Map.addLayer(REGION, { color: 'ffffff' }, '研究块', false);",
        "Map.addLayer(REGION, { color: 'ffffff' }, '研究块', false);\n"
        "Map.addLayer(ee.Image().byte().paint(ee.FeatureCollection([ee.Feature(CHINA)]), 1, 2),\n"
        "  { palette: ['ff0000'] }, '中国边界', true);",
        "map china border")

    # 保险：不应再有旧变量引用
    for bad in ["BLOCK_LON", "BLOCK_LAT", "BLOCK_HALF_DEG"]:
        if bad in text:
            raise SystemExit("v10 仍残留旧变量：" + bad)

    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    print("写出 %s：%d 个事件（主火场去重 %d）" % (
        OUT, len(events), len({e["complex"] for e in events})))


if __name__ == "__main__":
    main()
