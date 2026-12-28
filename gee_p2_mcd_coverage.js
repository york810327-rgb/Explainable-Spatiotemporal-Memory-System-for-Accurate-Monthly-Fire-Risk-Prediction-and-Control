// =====================================================================================
// P2 / 轨一 —— 18 个正式短名单事件的 MCD 覆盖率（查漏判）
// gee_p2_mcd_coverage.js
// =====================================================================================
// 口径（与 gee_p2_threshold_metrics_v2.js 的 coverage_A 完全一致）：
//   coverage_A = | dNBR>=0.30 候选 ∧ MCD64A1 森林过火 | / | MCD64A1 森林过火 |
//   · 分子 = dNBR>=0.30 ∧ obs>=2 ∧ 同月 MCD 森林过火 500 m 锚定 ∧ 森林(IGBP 1-5)
//            ∧ MCD 森林过火的像元数（30 m 计数）
//   · 分母 = 同月 MCD64A1 有效过火 ∧ 森林 的全部像元数（MCD 先重投影 500 m，再按 30 m 计数）
//   · 研究区 = 该事件主火场（main_complex）的 0.25° 子格并集（同 v10，不是 3° 块/矩形 bbox）
//   · 只对 18 个正式短名单事件（独立火场候选）计算；7 个共场候选与 4 个无有效火候选不参与
//   · 若某事件 months 填了多个月，会输出多行（每火月一行）；最终采用主火月那一行
//
// 为什么要 Landsat：MCD 侧单独算不出覆盖率，必须把 Landsat dNBR 候选与 MCD 火烧区求交。
// MCD 覆盖率在 v10 的 T2 audit 里也已内置（跑导出后自动得到），本脚本是单独的轻量版：
// 不导出像元表，只输出每个事件每个火月的一行覆盖率，用于补 29 候选短名单的四字段之一。
//
// 输出：GEE_exports_P2_mcd / P2_mcd_coverage_formal.csv
// 跑法：粘贴到 GEE 代码编辑器 -> Run -> Tasks 里 RUN 唯一的导出任务（约 1–3 分钟）
// =====================================================================================


// -------------------------------------------------------------------------------------
// 1. 事件清单（18 个正式短名单；与 gee_p2_pixel_export_v10.js 的 EVENTS 同步）
//    cells = 该事件主火场的 0.25° 子格左下角；REGION = 这些子格的并集
//    months = 主火月（慢恢复预筛回填前暂为 [3,4]；回填后只留主火月）
// -------------------------------------------------------------------------------------

// >>> EVENTS_BEGIN
var EVENTS = [
  { id: 'EV2007_101_22', year: 2007, region: '滇南', complex: 'C2007_008', area_km2: 4037.5, months: [3,4], cells: [[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.5,21],[101.75,21],[102,21],[102.5,21],[102.75,21],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[101.75,21.25],[102,21.25],[102.25,21.25],[102.5,21.25],[102.75,21.25],[100,21.5],[100.25,21.5],[100.5,21.5],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[102.75,21.5],[101.5,21.75],[101.75,21.75],[102,21.75],[102.25,21.75],[102.5,21.75],[102.75,21.75],[101.5,22],[101.75,22],[102,22],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.25,22.5],[102.5,22.5],[102.75,22.5]] },
  { id: 'EV2012_98_22', year: 2012, region: '滇南', complex: 'C2012_009', area_km2: 1146.3, months: [3,4], cells: [[98.25,21],[98.5,21],[98.75,21],[99,21],[99.25,21],[98,21.25],[98.25,21.25],[98.5,21.25],[98.75,21.25],[99,21.25],[99.25,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99,21.5],[99.25,21.5],[99.5,21.5],[98,21.75],[98.25,21.75],[99,21.75],[99.75,21.75],[97.75,22],[98,22],[98.25,22],[99,22],[99.75,22]] },
  { id: 'EV2014_119_52', year: 2014, region: '黑龙江北部', complex: 'C2014_013', area_km2: 1966.1, months: [3,4], cells: [[118,51],[118.25,51],[118.5,51],[118.75,51],[119,51],[120,51],[118,51.25],[118.25,51.25],[118.5,51.25],[118.75,51.25],[119,51.25],[119.25,51.25],[119.5,51.25],[119.75,51.25],[120,51.25],[118,51.5],[118.25,51.5],[118.5,51.5],[118.75,51.5],[119,51.5],[119.25,51.5],[119.5,51.5],[119.75,51.5],[120,51.5],[118,51.75],[118.25,51.75],[118.5,51.75],[118.75,51.75],[120,51.75],[120.25,51.75],[118,52],[118,52.25],[118.25,52.25],[118,52.5],[118.25,52.75],[118.25,53],[118.5,53.25],[118.5,53.5]] },
  { id: 'EV2001_98_22', year: 2001, region: '滇南', complex: 'C2001_030', area_km2: 1008.1, months: [3,4], cells: [[98.5,21],[98.75,21],[98.25,21.25],[98.75,21.25],[99,21.25],[99.75,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99.25,21.5],[99.5,21.5],[99.75,21.5],[98.5,21.75],[99,21.75],[99.75,21.75],[98.5,22],[98.75,22],[99,22]] },
  { id: 'EV2003_101_22', year: 2003, region: '滇南', complex: 'C2003_038', area_km2: 608.6, months: [3,4], cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[102.5,21.75],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.5,22.5],[102.75,22.5]] },
  { id: 'EV2003_128_49', year: 2003, region: '黑龙江东南', complex: 'C2003_035', area_km2: 626.0, months: [3,4], cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.75,49],[129,49],[129.25,49],[129.5,49],[129,49.25],[129.25,49.25],[129.5,49.5]] },
  { id: 'EV2005_131_49', year: 2005, region: '黑龙江/内蒙东部', complex: 'C2005_052', area_km2: 641.2, months: [3,4], cells: [[131,48],[131.25,48],[131.5,48.25],[131.75,48.25],[132,48.25],[131.75,48.5],[132,48.5],[131.75,48.75],[132,48.75],[132.25,48.75],[132.5,48.75],[132.75,48.75],[132,49],[132.25,49]] },
  { id: 'EV2013_134_46', year: 2013, region: '黑龙江东南', complex: 'C2013_062', area_km2: 230.6, months: [3,4], cells: [[135,47.25],[134.75,47.5],[135,47.5],[135.5,47.5],[134.75,47.75],[135,47.75],[135.25,47.75],[135.5,47.75]] },
  { id: 'EV2014_101_22', year: 2014, region: '滇南', complex: 'C2014_016', area_km2: 285.7, months: [3,4], cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[101.5,22],[102.25,22],[102.5,22],[102,22.25],[102.25,22.25],[102.75,22.25],[102.5,22.5]] },
  { id: 'EV2008_113_25', year: 2008, region: '湘赣', complex: 'C2008_055', area_km2: 161.0, months: [3,4], cells: [[113.75,24.5],[114,24.5],[114.25,24.75],[114.5,24.75]] },
  { id: 'EV2009_128_46', year: 2009, region: '黑龙江东南', complex: 'C2009_067', area_km2: 299.4, months: [3,4], cells: [[127.5,47],[127.75,47],[128,47],[127.5,47.25],[127.75,47.25]] },
  { id: 'EV2011_122_49', year: 2011, region: '黑龙江东南', complex: 'C2011_068', area_km2: 219.1, months: [3,4], cells: [[123,49],[123,49.25],[123.25,49.25],[123.5,49.25]] },
  { id: 'EV2003_134_46', year: 2003, region: '黑龙江东南', complex: 'C2003_043', area_km2: 65.0, months: [3,4], cells: [[135.5,47.5],[135.25,47.75],[135.5,47.75]] },
  { id: 'EV2004_128_49', year: 2004, region: '黑龙江东南', complex: 'C2004_003', area_km2: 167.5, months: [3,4], cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.25,49],[128.5,49],[128.75,49],[129,49],[129,49.25]] },
  { id: 'EV2002_128_49', year: 2002, region: '黑龙江东南', complex: 'C2002_074', area_km2: 49.6, months: [3,4], cells: [[129.5,50.75]] },
  { id: 'EV2006_125_49', year: 2006, region: '黑龙江东南', complex: 'C2006_080', area_km2: 74.4, months: [3,4], cells: [[126.5,49.75],[126.75,49.75]] },
  { id: 'EV2011_134_49', year: 2011, region: '黑龙江/内蒙东部', complex: 'C2011_072', area_km2: 55.8, months: [3,4], cells: [[134.25,48.25]] },
  { id: 'EV2010_128_49', year: 2010, region: '黑龙江东南', complex: 'C2010_025', area_km2: 16.3, months: [3,4], cells: [[128.5,49]] }
];
// <<< EVENTS_END

var DNBR_STRONG = 0.30;
var ANCHOR_RADIUS_M = 500;
var MIN_OBS = 2;
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;
var FOREST_LC_MAX_TYPE = 5;

var LANDSAT_SCALE_M = 30;
var MCD_GRID_SCALE_M = 500;
var EXPORT_FOLDER = 'GEE_exports_P2_mcd';
var PREFIX = 'P2_mcd_coverage_formal';

var EASE_GRID2_WKT =
  'PROJCS["WGS_1984_NSIDC_EASE_Grid_2.0_Global",' +
  'GEOGCS["GCS_WGS_1984",' +
  'DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
  'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
  'PROJECTION["Cylindrical_Equal_Area"],' +
  'PARAMETER["False_Easting",0.0],' +
  'PARAMETER["False_Northing",0.0],' +
  'PARAMETER["Central_Meridian",0.0],' +
  'PARAMETER["Standard_Parallel_1",30.0],' +
  'UNIT["Meter",1.0],' +
  'AUTHORITY["EPSG","6933"]]';
var ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);

// 只统计中国境内（FAO/GAUL，与 gee_p2_event_scan_v3.js 同口径）
var CHINA = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China')).geometry();


// -------------------------------------------------------------------------------------
// 2. 工具（与 v10 / threshold_metrics_v2 同口径）
// -------------------------------------------------------------------------------------

var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

function makeDate(year, month, day) {
  var mm = month < 10 ? '0' + month : '' + month;
  var dd = day < 10 ? '0' + day : '' + day;
  return ee.Date(year + '-' + mm + '-' + dd);
}

function getWindows(year, month, gapDays, windowDays) {
  var fireMonthStart = makeDate(year, month, 1);
  var fireMonthEnd = fireMonthStart.advance(1, 'month');
  var postStart = fireMonthEnd.advance(gapDays, 'day');
  var postEnd = postStart.advance(windowDays, 'day');
  return {
    postStart: postStart,
    postEnd: postEnd,
    baselineStart: postStart.advance(-1, 'year'),
    baselineEnd: postEnd.advance(-1, 'year')
  };
}

function maskL57(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}

function maskL8(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(4).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}

function computeNBR_L57(image) {
  var nir = image.select('SR_B4').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function computeNBR_L8(image) {
  var nir = image.select('SR_B5').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function getNBRComposite(startDate, endDate, region) {
  var l5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL8).map(computeNBR_L8);
  var merged = l5.merge(l7).merge(l8);
  return {
    nbr: merged.median().rename('NBR').clip(region),
    obs: merged.count().rename('obs_count').clip(region)
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

function regionOfCells(cells) {
  var polys = [];
  for (var i = 0; i < cells.length; i++) {
    var x = cells[i][0];
    var y = cells[i][1];
    polys.push([[[x, y], [x + 0.25, y], [x + 0.25, y + 0.25],
      [x, y + 0.25], [x, y]]]);
  }
  return ee.Geometry.MultiPolygon(polys);
}

function countAt(img, bandName, scaleM, region) {
  return ee.Number(
    img.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: region,
      scale: scaleM,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get(bandName, 0)
  );
}


// -------------------------------------------------------------------------------------
// 3. 逐事件 × 火月计算 coverage_A
// -------------------------------------------------------------------------------------

var rows = [];

EVENTS.forEach(function (EV) {
  // 研究区 = 主火场 0.25° 子格并集 ∩ 中国境内
  var REGION = regionOfCells(EV.cells).intersection(CHINA);

  var forestMask = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(EV.year, 1, 1), ee.Date.fromYMD(EV.year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);

  EV.months.forEach(function (month) {
    var start = makeDate(EV.year, month, 1);
    var mcdImage = ee.Image(
      ee.ImageCollection('MODIS/061/MCD64A1')
        .filterDate(start, start.advance(1, 'month'))
        .first()
    );
    var qa = mcdImage.select('QA');
    var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
      .and(mcdImage.select('BurnDate').gt(0));

    // 同月 MCD 森林过火种子（500 m；与 threshold_metrics_v2 的 mcdSeed 完全一致）
    var mcdSeed = valid.rename('mcd_seed').toByte()
      .and(forestMask).rename('mcd_seed').unmask(0).toByte()
      .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M })
      .clip(CHINA);

    // 候选锚定：距同月 MCD 森林过火像元 <= 500 m（境外按 0 处理）
    var anchorZone = mcdSeed.unmask(0)
      .focalMax(ANCHOR_RADIUS_M, 'circle', 'meters', 1).gt(0);

    var w = getWindows(EV.year, month, GAP_DAYS, WINDOW_DAYS);
    var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
    var post0 = getNBRComposite(w.postStart, w.postEnd, REGION);

    var dnbr = baseline.nbr.subtract(post0.nbr).rename('dnbr');
    var enoughObs = baseline.obs.gte(MIN_OBS).and(post0.obs.gte(MIN_OBS));

    // 候选 = dNBR>=0.30 ∧ obs>=2 ∧ 同月 MCD 锚定 ∧ 森林（与 v10 candidateMask 一致）
    var candidateMask = dnbr.gte(DNBR_STRONG)
      .and(enoughObs).and(anchorZone).and(forestMask).unmask(0);

    // ---- MCD 覆盖率 A（查漏判）：分子 / 分母都在 30 m 上计数 ----
    var mcdPix30 = countAt(mcdSeed, 'mcd_seed', LANDSAT_SCALE_M, REGION);
    var candInMcd = countAt(
      candidateMask.and(mcdSeed.eq(1)).rename('cand'),
      'cand', LANDSAT_SCALE_M, REGION);
    var candPixels = countAt(candidateMask.rename('cand'), 'cand', LANDSAT_SCALE_M, REGION);

    var coverageA = ee.Number(ee.Algorithms.If(mcdPix30.gt(0), candInMcd.divide(mcdPix30), 0));

    rows.push(ee.Feature(null, {
      event_id: EV.id,
      complex: EV.complex,
      fire_year: EV.year,
      fire_month: month,
      region: EV.region,
      n_mcd_forest_pixels_30m: mcdPix30,
      n_cand_inside_mcd_30m: candInMcd,
      coverage_A: coverageA,
      n_candidate_pixels_30m: candPixels,
      mcd_forest_km2_30m: mcdPix30.multiply(0.0009),
      candidate_km2: candPixels.multiply(0.0009)
    }));
  });
});

Export.table.toDrive({
  collection: ee.FeatureCollection(rows),
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['event_id', 'complex', 'fire_year', 'fire_month', 'region',
    'n_mcd_forest_pixels_30m', 'n_cand_inside_mcd_30m', 'coverage_A',
    'n_candidate_pixels_30m', 'mcd_forest_km2_30m', 'candidate_km2']
});

// ---- 地图显示：中国边界（红）+ 示例研究区（白），方便截图核查 ----
var MAP_REGION = regionOfCells(EVENTS[0].cells).intersection(CHINA);
Map.centerObject(MAP_REGION, 9);
Map.addLayer(ee.Image().byte().paint(ee.FeatureCollection([ee.Feature(CHINA)]), 1, 2),
  { palette: ['ff0000'] }, '中国边界', true);
Map.addLayer(MAP_REGION, { color: 'ffffff' }, '示例研究区（第 1 个事件）', false);

print('============================================================');
print('MCD 覆盖率（查漏判）—— 18 个正式短名单事件（研究区 ∩ 中国境内）');
print('coverage_A = |dNBR>=0.30 候选 ∧ MCD 森林过火| / |MCD 森林过火|（30 m 计数）');
print('任务：' + PREFIX + ' -> ' + EXPORT_FOLDER);
print('============================================================');
