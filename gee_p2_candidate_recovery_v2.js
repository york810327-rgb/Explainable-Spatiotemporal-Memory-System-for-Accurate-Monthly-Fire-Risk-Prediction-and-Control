// =====================================================================================
// P2 / 轨一 —— 慢恢复预筛「复核版」（火月窗口 + seed/cand 两套均值 + 中国境内裁切）
// gee_p2_candidate_recovery_v2.js  （由 p2_build_recovery_recheck_js.py 生成，勿手改）
// =====================================================================================
// 复核目的：
//   旧版（gee_p2_candidate_recovery.js）用固定 6/1–9/30 窗口、全部森林 MCD 过火格平均，
//   得到 0/18 达标、最大跌幅 0.1308。本版同时做三件事，判断 0/18 是否由口径造成：
//     ① 窗口改为主火月结束 + 30 天起、120 天（与 v9/v10 候选定义一致）；
//     ② 同时输出 seed 均值（全部 MCD 森林过火格）与 cand 均值（dNBR>=0.30 的导出候选）；
//     ③ 中国境内用栅格掩膜（FAO/GAUL）落到 MCD 掩膜和候选像元上，不裁几何，
//        避免"主火场完全在境外 -> 交集为空 -> Image.clip 报几何为空"；
//        全境外的主火场自然得到 n_seed=0 / n_cand=0，由本地脚本标记。
//
// 输出：GEE_exports_P2_candidates / P2_candidate_recovery_recheck
//   ~22 行：seed 与 cand 两套 nbr_m1..p5 / drop / rec1 / rec5，加 n_seed_cells、n_cand_030
// 跑法：Run -> Tasks 里 RUN；若超时，把 COMPLEXES 截半分成两次。
// =====================================================================================

var COMPLEXES = [
  { id: 'C2004_001', year: 2004, month: 3, area_km2: 10471.6, cells: [[97,21],[97.25,21],[97.5,21],[97.75,21],[98,21],[98.25,21],[98.5,21],[98.75,21],[99,21],[99.25,21],[99.75,21],[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.75,21],[102,21],[102.25,21],[102.75,21],[97,21.25],[97.25,21.25],[98,21.25],[98.25,21.25],[98.5,21.25],[98.75,21.25],[99,21.25],[99.25,21.25],[99.5,21.25],[99.75,21.25],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[102,21.25],[102.25,21.25],[102.5,21.25],[102.75,21.25],[97,21.5],[97.25,21.5],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99,21.5],[99.25,21.5],[99.5,21.5],[99.75,21.5],[100,21.5],[100.25,21.5],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[97,21.75],[97.25,21.75],[98,21.75],[98.25,21.75],[98.5,21.75],[98.75,21.75],[99,21.75],[99.75,21.75],[101.25,21.75],[101.5,21.75],[101.75,21.75],[102,21.75],[102.25,21.75],[102.5,21.75],[102.75,21.75],[97,22],[97.5,22],[97.75,22],[98,22],[98.25,22],[98.5,22],[98.75,22],[99,22],[100,22],[102.25,22],[97,22.25],[97.25,22.25],[98.75,22.25],[102,22.25],[102.25,22.25],[97,22.5],[97.25,22.5],[97.5,22.5],[97.75,22.5],[98.75,22.5],[99,22.5],[97,22.75],[97.25,22.75],[97.5,22.75],[97.75,22.75],[98,22.75],[98.25,22.75],[97,23],[97.25,23],[97.5,23],[97.75,23],[98,23],[98.25,23],[97,23.25],[97.25,23.25],[97.5,23.25],[98,23.25],[98.25,23.25],[97,23.5],[97.25,23.5],[97.75,23.5]] },
  { id: 'C2007_008', year: 2007, month: 4, area_km2: 4037.5, cells: [[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.5,21],[101.75,21],[102,21],[102.5,21],[102.75,21],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[101.75,21.25],[102,21.25],[102.25,21.25],[102.5,21.25],[102.75,21.25],[100,21.5],[100.25,21.5],[100.5,21.5],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[102.75,21.5],[101.5,21.75],[101.75,21.75],[102,21.75],[102.25,21.75],[102.5,21.75],[102.75,21.75],[101.5,22],[101.75,22],[102,22],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.25,22.5],[102.5,22.5],[102.75,22.5]] },
  { id: 'C2014_013', year: 2014, month: 3, area_km2: 1966.1, cells: [[118,51],[118.25,51],[118.5,51],[118.75,51],[119,51],[120,51],[118,51.25],[118.25,51.25],[118.5,51.25],[118.75,51.25],[119,51.25],[119.25,51.25],[119.5,51.25],[119.75,51.25],[120,51.25],[118,51.5],[118.25,51.5],[118.5,51.5],[118.75,51.5],[119,51.5],[119.25,51.5],[119.5,51.5],[119.75,51.5],[120,51.5],[118,51.75],[118.25,51.75],[118.5,51.75],[118.75,51.75],[120,51.75],[120.25,51.75],[118,52],[118,52.25],[118.25,52.25],[118,52.5],[118.25,52.75],[118.25,53],[118.5,53.25],[118.5,53.5]] },
  { id: 'C2010_018', year: 2010, month: 4, area_km2: 1933.4, cells: [[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.5,21],[101.75,21],[102,21],[102.25,21],[102.5,21],[102.75,21],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[102.5,21.25],[102.75,21.25],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[103,21.5],[103.25,21.5],[101.5,21.75],[101.75,21.75],[102,21.75],[102.5,21.75],[103,21.75],[101.5,22],[101.75,22],[102,22],[102.25,22],[102.5,22],[102.75,22],[103,22],[101.75,22.25],[102,22.25],[102.25,22.25],[102.75,22.25],[103,22.25],[102.25,22.5],[102.5,22.5]] },
  { id: 'C2012_009', year: 2012, month: 3, area_km2: 1146.3, cells: [[98.25,21],[98.5,21],[98.75,21],[99,21],[99.25,21],[98,21.25],[98.25,21.25],[98.5,21.25],[98.75,21.25],[99,21.25],[99.25,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99,21.5],[99.25,21.5],[99.5,21.5],[98,21.75],[98.25,21.75],[99,21.75],[99.75,21.75],[97.75,22],[98,22],[98.25,22],[99,22],[99.75,22]] },
  { id: 'C2001_030', year: 2001, month: 4, area_km2: 1008.1, cells: [[98.5,21],[98.75,21],[98.25,21.25],[98.75,21.25],[99,21.25],[99.75,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99.25,21.5],[99.5,21.5],[99.75,21.5],[98.5,21.75],[99,21.75],[99.75,21.75],[98.5,22],[98.75,22],[99,22]] },
  { id: 'C2008_054', year: 2008, month: 3, area_km2: 833.8, cells: [[121.5,47.5],[121.5,47.75],[121.75,47.75],[122,47.75],[122.25,47.75],[121.5,48],[121.75,48],[122,48],[122.25,48],[122.5,48],[121.25,48.25],[121.75,48.25],[122,48.25],[122.25,48.25],[122.5,48.25],[122.75,48.25],[121.5,48.5],[121.75,48.5],[122,48.5],[122.25,48.5],[122.5,48.5],[122.75,48.5],[122.25,48.75],[123,48.75],[123.25,48.75],[123.5,48.75],[123,49],[123.25,49]] },
  { id: 'C2005_052', year: 2005, month: 3, area_km2: 641.2, cells: [[131,48],[131.25,48],[131.5,48.25],[131.75,48.25],[132,48.25],[131.75,48.5],[132,48.5],[131.75,48.75],[132,48.75],[132.25,48.75],[132.5,48.75],[132.75,48.75],[132,49],[132.25,49]] },
  { id: 'C2003_035', year: 2003, month: 4, area_km2: 626.0, cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.75,49],[129,49],[129.25,49],[129.5,49],[129,49.25],[129.25,49.25],[129.5,49.5]] },
  { id: 'C2003_038', year: 2003, month: 3, area_km2: 608.6, cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[102.5,21.75],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.5,22.5],[102.75,22.5]] },
  { id: 'C2009_067', year: 2009, month: 4, area_km2: 299.4, cells: [[127.5,47],[127.75,47],[128,47],[127.5,47.25],[127.75,47.25]] },
  { id: 'C2014_016', year: 2014, month: 3, area_km2: 285.7, cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[101.5,22],[102.25,22],[102.5,22],[102,22.25],[102.25,22.25],[102.75,22.25],[102.5,22.5]] },
  { id: 'C2013_062', year: 2013, month: 4, area_km2: 230.6, cells: [[135,47.25],[134.75,47.5],[135,47.5],[135.5,47.5],[134.75,47.75],[135,47.75],[135.25,47.75],[135.5,47.75]] },
  { id: 'C2011_068', year: 2011, month: 3, area_km2: 219.1, cells: [[123,49],[123,49.25],[123.25,49.25],[123.5,49.25]] },
  { id: 'C2010_021', year: 2010, month: 2, area_km2: 172.8, cells: [[105,23.75],[104.5,24],[104.75,24],[105,24],[104.25,24.25]] },
  { id: 'C2004_003', year: 2004, month: 10, area_km2: 167.5, cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.25,49],[128.5,49],[128.75,49],[129,49],[129,49.25]] },
  { id: 'C2008_055', year: 2008, month: 1, area_km2: 161.0, cells: [[113.75,24.5],[114,24.5],[114.25,24.75],[114.5,24.75]] },
  { id: 'C2006_080', year: 2006, month: 5, area_km2: 74.4, cells: [[126.5,49.75],[126.75,49.75]] },
  { id: 'C2003_043', year: 2003, month: 3, area_km2: 65.0, cells: [[135.5,47.5],[135.25,47.75],[135.5,47.75]] },
  { id: 'C2011_072', year: 2011, month: 10, area_km2: 55.8, cells: [[134.25,48.25]] },
  { id: 'C2002_074', year: 2002, month: 10, area_km2: 49.6, cells: [[129.5,50.75]] },
  { id: 'C2010_025', year: 2010, month: 10, area_km2: 16.3, cells: [[128.5,49]] }
];

var EXPORT_FOLDER = 'GEE_exports_P2_candidates';
var PREFIX = 'P2_candidate_recovery_recheck';

var FOREST_LC_MAX_TYPE = 5;
var POST_YEARS = 5;
var AGG_SCALE_M = 500;
var DNBR_STRONG = 0.30;
var MIN_OBS = 2;
var ANCHOR_RADIUS_M = 500;
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;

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

var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

var CHINA = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China')).geometry();
// 中国境内栅格掩膜：1=境内、境外被 mask；不要对 Geometry 做 intersection，
// 否则主火场完全在境外时交集为空，Image.clip 会报 "geometry ... must not be empty"。
var CHINA_MASK = ee.Image.constant(1).clip(CHINA).rename('china');

function regionOf(cells) {
  var polys = [];
  for (var i = 0; i < cells.length; i++) {
    var x = cells[i][0];
    var y = cells[i][1];
    polys.push([[
      [x, y], [x + 0.25, y], [x + 0.25, y + 0.25],
      [x, y + 0.25], [x, y]
    ]]);
  }
  return ee.Geometry.MultiPolygon(polys);
}

function maskL57(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0)).and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0)).and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0)).and(rad.eq(0));
  return image.updateMask(good);
}

function maskL8(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0)).and(qa.bitwiseAnd(4).eq(0))
    .and(qa.bitwiseAnd(8).eq(0)).and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0)).and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}

function nbrL57(image) {
  var nir = image.select('SR_B4').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function nbrL8(image) {
  var nir = image.select('SR_B5').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function nbrWindow(start, end, region) {
  var l5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
    .filterDate(start, end).filterBounds(region).map(maskL57).map(nbrL57);
  var l7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
    .filterDate(start, end).filterBounds(region).map(maskL57).map(nbrL57);
  var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .filterDate(start, end).filterBounds(region).map(maskL8).map(nbrL8);
  var m = l5.merge(l7).merge(l8);
  return {
    nbr: m.median().rename('NBR').clip(region),
    obs: m.count().rename('obs').clip(region)
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

function countAt(img, bandName, region) {
  return ee.Number(img.selfMask().reduceRegion({
    reducer: ee.Reducer.count(),
    geometry: region,
    scale: AGG_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }).get(bandName, 0));
}

function meanAt(img, region) {
  return ee.Dictionary(img.reduceRegion({
    reducer: ee.Reducer.mean(),
    geometry: region,
    scale: AGG_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }));
}

function forestOf(year) {
  return ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);
}

function monthlySeed(year, month, region, forest) {
  var start = ee.Date.fromYMD(year, month, 1);
  var img = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var qa = img.select('QA');
  var valid = img.select('BurnDate').gt(0)
    .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1));
  return valid.rename('mcd_seed').and(forest).and(CHINA_MASK).rename('mcd_seed')
    .unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: AGG_SCALE_M });
}

function annualSeed(year, region, forest) {
  return ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
        .rename('mcd_seed').toByte();
    })
    .max()
    .and(forest).and(CHINA_MASK).rename('mcd_seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: AGG_SCALE_M });
}

var rows = [];

for (var ci = 0; ci < COMPLEXES.length; ci++) {
  var C = COMPLEXES[ci];
  var YEAR = C.year;
  var MONTH = C.month;
  var REGION = regionOf(C.cells);

  var forest = forestOf(YEAR);
  var fireStart = ee.Date.fromYMD(YEAR, MONTH, 1);
  var fireEnd = fireStart.advance(1, 'month');
  var postStart, postEnd, baseStart, baseEnd;
  // 7–12 月火的「火月+30+120 天」窗口落在秋冬/次年早春，东北高纬常无可用
  // Landsat 观测（p0 均值会变成 null，导致 Number.subtract 报 left 为空）。
  // 这类火改用「火年后第一个生长季 6/1–9/30」为 p0，火年生长季为 m1。
  var SHIFT = MONTH > 6 ? 1 : 0;
  if (SHIFT) {
    postStart = ee.Date.fromYMD(YEAR + 1, 6, 1);
    postEnd = postStart.advance(WINDOW_DAYS, 'day');
    baseStart = ee.Date.fromYMD(YEAR, 6, 1);
    baseEnd = baseStart.advance(WINDOW_DAYS, 'day');
  } else {
    postStart = fireEnd.advance(GAP_DAYS, 'day');
    postEnd = postStart.advance(WINDOW_DAYS, 'day');
    baseStart = postStart.advance(-1, 'year');
    baseEnd = postEnd.advance(-1, 'year');
  }

  var base = nbrWindow(baseStart, baseEnd, REGION);
  var post0 = nbrWindow(postStart, postEnd, REGION);
  var comps = [];
  for (var k = 1; k <= POST_YEARS; k++) {
    comps.push(nbrWindow(postStart.advance(k, 'year'),
      postEnd.advance(k, 'year'), REGION));
  }

  var dnbr = base.nbr.subtract(post0.nbr);
  var enough = base.obs.gte(MIN_OBS).and(post0.obs.gte(MIN_OBS));

  // 同月 MCD 锚定 + 森林 + dNBR>=0.30：v9/v10 的候选像元定义
  var seedMonth = monthlySeed(YEAR, MONTH, REGION, forest);
  var anchor = seedMonth.unmask(0)
    .focalMax(ANCHOR_RADIUS_M, 'circle', 'meters', 1).gt(0);
  var candMask = dnbr.gte(DNBR_STRONG).and(enough).and(anchor).and(forest)
    .and(CHINA_MASK).rename('cand').unmask(0).toByte();

  var annual = annualSeed(YEAR, REGION, forest);
  var nSeed = countAt(annual.rename('seed'), 'seed', REGION);
  var nCand = countAt(candMask, 'cand', REGION);

  var bands = [base.nbr.rename('m1'), post0.nbr.rename('p0')];
  for (var kk = 0; kk < POST_YEARS; kk++) {
    bands.push(comps[kk].nbr.rename('p' + (kk + 1)));
  }
  var stack = ee.Image.cat(bands);

  var dSeed = meanAt(stack.updateMask(annual), REGION);
  var dCand = meanAt(stack.updateMask(candMask), REGION);
  var hasSeed = nSeed.gt(0);
  var hasCand = nCand.gt(0);

  // 空掩膜 / 境外主火场 -> has=false，用全 0 字典兜底，避免 ee.Number(null) 进入 subtract
  var ZERO = ee.Dictionary({ m1: 0, p0: 0, p1: 0, p2: 0, p3: 0, p4: 0, p5: 0 });
  var dSeedSafe = ee.Dictionary(ee.Algorithms.If(hasSeed, dSeed, ZERO));
  var dCandSafe = ee.Dictionary(ee.Algorithms.If(hasCand, dCand, ZERO));
  var seedVal = function (key) {
    return ee.Number(dSeedSafe.get(key, 0));
  };
  var candVal = function (key) {
    return ee.Number(dCandSafe.get(key, 0));
  };

  var sM1 = seedVal('m1'), sP0 = seedVal('p0'), sP1 = seedVal('p1');
  var sP2 = seedVal('p2'), sP3 = seedVal('p3'), sP4 = seedVal('p4');
  var sP5 = seedVal('p5');
  var sDrop = sM1.subtract(sP0);

  var cM1 = candVal('m1'), cP0 = candVal('p0'), cP1 = candVal('p1');
  var cP2 = candVal('p2'), cP3 = candVal('p3'), cP4 = candVal('p4');
  var cP5 = candVal('p5');
  var cDrop = cM1.subtract(cP0);

  rows.push(ee.Feature(null, {
    complex_id: C.id,
    fire_year: YEAR,
    fire_month: MONTH,
    window_shift: SHIFT,
    n_subcells: C.cells.length,
    main_complex_area_km2: C.area_km2,
    n_seed_cells: nSeed,
    n_cand_030: nCand,
    nbr_seed_m1: sM1, nbr_seed_p0: sP0, nbr_seed_p1: sP1,
    nbr_seed_p2: sP2, nbr_seed_p3: sP3, nbr_seed_p4: sP4, nbr_seed_p5: sP5,
    drop_seed_m1_p0: sDrop,
    rec1_seed: sP1.subtract(sP0).divide(sDrop.max(0.0001)),
    rec5_seed: sP5.subtract(sP0).divide(sDrop.max(0.0001)),
    nbr_cand_m1: cM1, nbr_cand_p0: cP0, nbr_cand_p1: cP1,
    nbr_cand_p2: cP2, nbr_cand_p3: cP3, nbr_cand_p4: cP4, nbr_cand_p5: cP5,
    drop_cand_m1_p0: cDrop,
    rec1_cand: cP1.subtract(cP0).divide(cDrop.max(0.0001)),
    rec5_cand: cP5.subtract(cP0).divide(cDrop.max(0.0001))
  }));
}

Export.table.toDrive({
  collection: ee.FeatureCollection(rows),
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['complex_id', 'fire_year', 'fire_month', 'window_shift', 'n_subcells',
    'main_complex_area_km2', 'n_seed_cells', 'n_cand_030',
    'nbr_seed_m1', 'nbr_seed_p0', 'nbr_seed_p1', 'nbr_seed_p2',
    'nbr_seed_p3', 'nbr_seed_p4', 'nbr_seed_p5',
    'drop_seed_m1_p0', 'rec1_seed', 'rec5_seed',
    'nbr_cand_m1', 'nbr_cand_p0', 'nbr_cand_p1', 'nbr_cand_p2',
    'nbr_cand_p3', 'nbr_cand_p4', 'nbr_cand_p5',
    'drop_cand_m1_p0', 'rec1_cand', 'rec5_cand']
});

print('============================================================');
print('慢恢复预筛复核版：' + COMPLEXES.length + ' 个主火场');
print('窗口=主火月结束+30天起、120天；7-12月火改用火年后首个生长季；中国境内栅格掩膜');
print('同时输出 seed（全部 MCD 过火格）与 cand（dNBR>=0.30 候选）两套均值');
print('任务：' + PREFIX);
print('============================================================');

Map.centerObject(ee.Geometry.Rectangle([95, 20, 137, 55]), 4);
