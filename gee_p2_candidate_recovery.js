// =====================================================================================
// P2 / 轨一 —— 29 候选的慢恢复火场预筛（22 个主火场 × 7 个 NBR 时间点）
// gee_p2_candidate_recovery.js  （由 p2_build_candidate_recovery_js.py 生成，勿手改）
// =====================================================================================
// 【用途】论文主线关键项：按门槛判断 29 个候选里有没有「慢恢复火场」
//   跌幅 drop = nbr_m1 - nbr_p0 >= 0.15
//   ∧ 1 年恢复比 recovery_1yr_ratio = (nbr_p1 - nbr_p0) / (nbr_m1 - nbr_p0) <= 0.7
//   ∧ dNBR >= 0.30 候选像元数 > 0
//   ∧ MCD 森林过火格数 >= 50
//
// 【口径】与 gee_p2_recovery_audit.js v2 完全一致：
//   * 掩膜 = 该年全部森林 MCD 过火像元（12 个月并集；不用 dNBR 阈值做掩膜）
//   * 窗口 = 固定日历窗口 6/1 - 9/30，逐年平移（跨事件可比）
//   * 研究区 = 候选主火场的 0.25° 子格并集（不是 3° 格、也不是矩形 bbox）
//       —— 由 p2_complex_subcells.csv 导出；25 个有火候选（18 独立 + 7 共场）
//          → 22 个主火场；另 4 个无有效火候选不参与
//   * recovery_1yr_ratio > 0.8 一年内基本恢复；0.3-0.8 可用；< 0.3 很慢
//   * 注意：固定 6-9 月窗口对秋季火（9 月以后）不敏感，可能低估其火信号，
//     这是预筛的保守口径；正式 4-8 事件导出另用「火月 + 30 天 + 120 天」窗口。
//
// 【输出】两个 Drive 任务（都在 GEE_exports_P2_candidates/）：
//   P2_candidate_recovery_metrics  ~22 行：n_seed_cells / n_cand_030 / nbr_m1..p5 / drop / 两个恢复比
//   P2_candidate_fire_months       ~22 行 × 12 个月：逐月森林 MCD 过火格数（给 v10 配置火月）
//
// 【跑法】Run → 右上 Tasks → 两个任务 RUN。
//   成本异常/超时时：把 COMPLEXES 截成两半分两次跑（改 PREFIX 加 _part1/_part2）。
//   两个任务都只导出表，不在地图上计算；零 getInfo。
// =====================================================================================

var COMPLEXES = [
  { id: 'C2004_001', year: 2004, area_km2: 10471.6, cells: [[97,21],[97.25,21],[97.5,21],[97.75,21],[98,21],[98.25,21],[98.5,21],[98.75,21],[99,21],[99.25,21],[99.75,21],[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.75,21],[102,21],[102.25,21],[102.75,21],[97,21.25],[97.25,21.25],[98,21.25],[98.25,21.25],[98.5,21.25],[98.75,21.25],[99,21.25],[99.25,21.25],[99.5,21.25],[99.75,21.25],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[102,21.25],[102.25,21.25],[102.5,21.25],[102.75,21.25],[97,21.5],[97.25,21.5],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99,21.5],[99.25,21.5],[99.5,21.5],[99.75,21.5],[100,21.5],[100.25,21.5],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[97,21.75],[97.25,21.75],[98,21.75],[98.25,21.75],[98.5,21.75],[98.75,21.75],[99,21.75],[99.75,21.75],[101.25,21.75],[101.5,21.75],[101.75,21.75],[102,21.75],[102.25,21.75],[102.5,21.75],[102.75,21.75],[97,22],[97.5,22],[97.75,22],[98,22],[98.25,22],[98.5,22],[98.75,22],[99,22],[100,22],[102.25,22],[97,22.25],[97.25,22.25],[98.75,22.25],[102,22.25],[102.25,22.25],[97,22.5],[97.25,22.5],[97.5,22.5],[97.75,22.5],[98.75,22.5],[99,22.5],[97,22.75],[97.25,22.75],[97.5,22.75],[97.75,22.75],[98,22.75],[98.25,22.75],[97,23],[97.25,23],[97.5,23],[97.75,23],[98,23],[98.25,23],[97,23.25],[97.25,23.25],[97.5,23.25],[98,23.25],[98.25,23.25],[97,23.5],[97.25,23.5],[97.75,23.5]] },
  { id: 'C2007_008', year: 2007, area_km2: 4037.5, cells: [[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.5,21],[101.75,21],[102,21],[102.5,21],[102.75,21],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[101.75,21.25],[102,21.25],[102.25,21.25],[102.5,21.25],[102.75,21.25],[100,21.5],[100.25,21.5],[100.5,21.5],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[102.75,21.5],[101.5,21.75],[101.75,21.75],[102,21.75],[102.25,21.75],[102.5,21.75],[102.75,21.75],[101.5,22],[101.75,22],[102,22],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.25,22.5],[102.5,22.5],[102.75,22.5]] },
  { id: 'C2014_013', year: 2014, area_km2: 1966.1, cells: [[118,51],[118.25,51],[118.5,51],[118.75,51],[119,51],[120,51],[118,51.25],[118.25,51.25],[118.5,51.25],[118.75,51.25],[119,51.25],[119.25,51.25],[119.5,51.25],[119.75,51.25],[120,51.25],[118,51.5],[118.25,51.5],[118.5,51.5],[118.75,51.5],[119,51.5],[119.25,51.5],[119.5,51.5],[119.75,51.5],[120,51.5],[118,51.75],[118.25,51.75],[118.5,51.75],[118.75,51.75],[120,51.75],[120.25,51.75],[118,52],[118,52.25],[118.25,52.25],[118,52.5],[118.25,52.75],[118.25,53],[118.5,53.25],[118.5,53.5]] },
  { id: 'C2010_018', year: 2010, area_km2: 1933.4, cells: [[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.5,21],[101.75,21],[102,21],[102.25,21],[102.5,21],[102.75,21],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[102.5,21.25],[102.75,21.25],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[103,21.5],[103.25,21.5],[101.5,21.75],[101.75,21.75],[102,21.75],[102.5,21.75],[103,21.75],[101.5,22],[101.75,22],[102,22],[102.25,22],[102.5,22],[102.75,22],[103,22],[101.75,22.25],[102,22.25],[102.25,22.25],[102.75,22.25],[103,22.25],[102.25,22.5],[102.5,22.5]] },
  { id: 'C2012_009', year: 2012, area_km2: 1146.3, cells: [[98.25,21],[98.5,21],[98.75,21],[99,21],[99.25,21],[98,21.25],[98.25,21.25],[98.5,21.25],[98.75,21.25],[99,21.25],[99.25,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99,21.5],[99.25,21.5],[99.5,21.5],[98,21.75],[98.25,21.75],[99,21.75],[99.75,21.75],[97.75,22],[98,22],[98.25,22],[99,22],[99.75,22]] },
  { id: 'C2001_030', year: 2001, area_km2: 1008.1, cells: [[98.5,21],[98.75,21],[98.25,21.25],[98.75,21.25],[99,21.25],[99.75,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99.25,21.5],[99.5,21.5],[99.75,21.5],[98.5,21.75],[99,21.75],[99.75,21.75],[98.5,22],[98.75,22],[99,22]] },
  { id: 'C2008_054', year: 2008, area_km2: 833.8, cells: [[121.5,47.5],[121.5,47.75],[121.75,47.75],[122,47.75],[122.25,47.75],[121.5,48],[121.75,48],[122,48],[122.25,48],[122.5,48],[121.25,48.25],[121.75,48.25],[122,48.25],[122.25,48.25],[122.5,48.25],[122.75,48.25],[121.5,48.5],[121.75,48.5],[122,48.5],[122.25,48.5],[122.5,48.5],[122.75,48.5],[122.25,48.75],[123,48.75],[123.25,48.75],[123.5,48.75],[123,49],[123.25,49]] },
  { id: 'C2005_052', year: 2005, area_km2: 641.2, cells: [[131,48],[131.25,48],[131.5,48.25],[131.75,48.25],[132,48.25],[131.75,48.5],[132,48.5],[131.75,48.75],[132,48.75],[132.25,48.75],[132.5,48.75],[132.75,48.75],[132,49],[132.25,49]] },
  { id: 'C2003_035', year: 2003, area_km2: 626.0, cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.75,49],[129,49],[129.25,49],[129.5,49],[129,49.25],[129.25,49.25],[129.5,49.5]] },
  { id: 'C2003_038', year: 2003, area_km2: 608.6, cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[102.5,21.75],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.5,22.5],[102.75,22.5]] },
  { id: 'C2009_067', year: 2009, area_km2: 299.4, cells: [[127.5,47],[127.75,47],[128,47],[127.5,47.25],[127.75,47.25]] },
  { id: 'C2014_016', year: 2014, area_km2: 285.7, cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[101.5,22],[102.25,22],[102.5,22],[102,22.25],[102.25,22.25],[102.75,22.25],[102.5,22.5]] },
  { id: 'C2013_062', year: 2013, area_km2: 230.6, cells: [[135,47.25],[134.75,47.5],[135,47.5],[135.5,47.5],[134.75,47.75],[135,47.75],[135.25,47.75],[135.5,47.75]] },
  { id: 'C2011_068', year: 2011, area_km2: 219.1, cells: [[123,49],[123,49.25],[123.25,49.25],[123.5,49.25]] },
  { id: 'C2010_021', year: 2010, area_km2: 172.8, cells: [[105,23.75],[104.5,24],[104.75,24],[105,24],[104.25,24.25]] },
  { id: 'C2004_003', year: 2004, area_km2: 167.5, cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.25,49],[128.5,49],[128.75,49],[129,49],[129,49.25]] },
  { id: 'C2008_055', year: 2008, area_km2: 161.0, cells: [[113.75,24.5],[114,24.5],[114.25,24.75],[114.5,24.75]] },
  { id: 'C2006_080', year: 2006, area_km2: 74.4, cells: [[126.5,49.75],[126.75,49.75]] },
  { id: 'C2003_043', year: 2003, area_km2: 65.0, cells: [[135.5,47.5],[135.25,47.75],[135.5,47.75]] },
  { id: 'C2011_072', year: 2011, area_km2: 55.8, cells: [[134.25,48.25]] },
  { id: 'C2002_074', year: 2002, area_km2: 49.6, cells: [[129.5,50.75]] },
  { id: 'C2010_025', year: 2010, area_km2: 16.3, cells: [[128.5,49]] }
];

var EXPORT_FOLDER = 'GEE_exports_P2_candidates';
var PREFIX = 'P2_candidate_recovery_metrics';
var MONTHS_PREFIX = 'P2_candidate_fire_months';

var FOREST_LC_MAX_TYPE = 5;
var POST_YEARS = 5;
var AGG_SCALE_M = 500;
var DNBR_DIAG = 0.30;
var WIN_START_MONTH = 6;
var WIN_START_DAY = 1;
var WIN_END_MONTH = 9;
var WIN_END_DAY = 30;

// ---------------------------------------------------------------- 投影与工具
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

// 主火场 = 多个 0.25° 子格的并集（子格左下角坐标在 cells 里）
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

function winDates(year) {
  return {
    start: ee.Date.fromYMD(year, WIN_START_MONTH, WIN_START_DAY),
    end: ee.Date.fromYMD(year, WIN_END_MONTH, WIN_END_DAY)
  };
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

// 固定日历窗口（6/1-9/30）的 NBR 中位数 + 有效观测数
function getNBRSummer(year, region) {
  var w = winDates(year);
  var l5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
    .filterDate(w.start, w.end).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
    .filterDate(w.start, w.end).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .filterDate(w.start, w.end).filterBounds(region)
    .map(maskL8).map(computeNBR_L8);
  var merged = l5.merge(l7).merge(l8);
  return {
    nbr: merged.median().rename('NBR').clip(region),
    obs: merged.count().rename('obs').clip(region)
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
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

function getMonthSeed(year, month, region) {
  var start = ee.Date.fromYMD(year, month, 1);
  var img = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var qa = img.select('QA');
  var valid = img.select('BurnDate').gt(0)
    .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1));
  var forest = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);
  return valid.rename('mcd_seed').and(forest).rename('mcd_seed')
    .unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: AGG_SCALE_M });
}

// ---------------------------------------------------------------- 逐主火场计算
var rows = [];
var monthRows = [];

for (var ci = 0; ci < COMPLEXES.length; ci++) {
  var C = COMPLEXES[ci];
  var YEAR = C.year;
  var REGION = regionOf(C.cells);

  var forestMask = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);

  // 该年全部森林过火像元（12 个月并集）：这是"起火面积"本身，不用 dNBR 阈值
  var seedYear = ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
        .rename('seed').toByte();
    })
    .max()
    .and(forestMask).rename('seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: AGG_SCALE_M });

  var nSeed = countAt(seedYear, 'seed', AGG_SCALE_M, REGION);

  // m1 = 火年-1，p0 = 火年，p1..p5 = 火年+1..+5（同为 6/1-9/30 窗口）
  var m1 = getNBRSummer(YEAR - 1, REGION);
  var p0 = getNBRSummer(YEAR, REGION);

  var dnbr = m1.nbr.subtract(p0.nbr).rename('dnbr');
  var cand030 = dnbr.gte(DNBR_DIAG).and(seedYear.eq(1));
  var nCand030 = countAt(cand030, 'dnbr', AGG_SCALE_M, REGION);

  var bands = [m1.nbr.rename('m1'), p0.nbr.rename('p0')];
  for (var k = 1; k <= POST_YEARS; k++) {
    bands.push(getNBRSummer(YEAR + k, REGION).nbr.rename('p' + k));
  }

  var d = ee.Dictionary(ee.Image.cat(bands)
    .updateMask(seedYear)
    .reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: REGION,
      scale: AGG_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }));

  var hasFire = nSeed.gt(0);

  // 空掩膜守卫：reduceRegion 空掩膜返回 null，Dictionary.get 默认值不生效
  var numOr0 = function (key) {
    return ee.Number(ee.Algorithms.If(hasFire, ee.Number(d.get(key)), 0));
  };

  var vM1 = numOr0('m1');
  var vP0 = numOr0('p0');
  var vP1 = numOr0('p1');
  var vP2 = numOr0('p2');
  var vP3 = numOr0('p3');
  var vP4 = numOr0('p4');
  var vP5 = numOr0('p5');
  var sdrop = vM1.subtract(vP0);

  rows.push(ee.Feature(null, {
    complex_id: C.id,
    fire_year: YEAR,
    n_subcells: C.cells.length,
    main_complex_area_km2: C.area_km2,
    n_seed_cells: nSeed,
    n_cand_030: nCand030,
    nbr_m1: vM1,
    nbr_p0: vP0,
    nbr_p1: vP1,
    nbr_p2: vP2,
    nbr_p3: vP3,
    nbr_p4: vP4,
    nbr_p5: vP5,
    drop_m1_p0: sdrop,
    // 跌幅<=0 时比值无意义；本地排序脚本会把 drop<0.15 直接判为未过门槛
    recovery_1yr_ratio: vP1.subtract(vP0).divide(sdrop.max(0.0001)),
    recovery_5yr_ratio: vP5.subtract(vP0).divide(sdrop.max(0.0001))
  }));

  // 逐月森林 MCD 过火格数（选主火月/配置 v10 用）
  var mProps = { complex_id: C.id, fire_year: YEAR };
  for (var mm = 1; mm <= 12; mm++) {
    mProps['m' + (mm < 10 ? '0' : '') + mm] =
      countAt(getMonthSeed(YEAR, mm, REGION), 'mcd_seed', AGG_SCALE_M, REGION);
  }
  monthRows.push(ee.Feature(null, mProps));
}

// ---------------------------------------------------------------- 导出
Export.table.toDrive({
  collection: ee.FeatureCollection(rows),
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['complex_id', 'fire_year', 'n_subcells', 'main_complex_area_km2',
    'n_seed_cells', 'n_cand_030',
    'nbr_m1', 'nbr_p0', 'nbr_p1', 'nbr_p2', 'nbr_p3', 'nbr_p4', 'nbr_p5',
    'drop_m1_p0', 'recovery_1yr_ratio', 'recovery_5yr_ratio']
});

Export.table.toDrive({
  collection: ee.FeatureCollection(monthRows),
  description: MONTHS_PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: MONTHS_PREFIX,
  fileFormat: 'CSV',
  selectors: ['complex_id', 'fire_year',
    'm01', 'm02', 'm03', 'm04', 'm05', 'm06',
    'm07', 'm08', 'm09', 'm10', 'm11', 'm12']
});

print('============================================================');
print('慢恢复火场预筛：' + COMPLEXES.length + ' 个主火场（覆盖 25 个有火候选；另 4 个无有效火）');
print('阈值：跌幅 >= 0.15 ∧ 1年恢复比 <= 0.7 ∧ dNBR>=0.30 候选 > 0 ∧ MCD 格 >= 50');
print('任务：' + PREFIX + ' / ' + MONTHS_PREFIX);
print('两个 CSV 下载后放进 gee_p2_data/，再运行 p2_slow_recovery_rank.py');
print('============================================================');

Map.centerObject(ee.Geometry.Rectangle([95, 20, 137, 55]), 4);
