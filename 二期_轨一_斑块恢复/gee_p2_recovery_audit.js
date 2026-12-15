// =====================================================================================
// P2 / 轨一 —— 恢复可行性审计 v2（10 个事件，只要 10 行）
// gee_p2_recovery_audit.js
// =====================================================================================
// 【v1 为什么失败】9/10 个事件候选像元为 0 —— 不是这些事件没火，是审计设计错了两处：
//   (1) 用 dNBR >= 0.30 当掩膜：0.30 只保留重度燃烧核心（2003 年只占 MCD 过火面积的 25%），
//       小火/低强度火直接归零。而"疤痕能撑几年"是起火面积本身的属性，不该被阈值二次筛选。
//   (2) 火月是猜的：猜错 -> 没有 MCD 种子 -> 锚定域为空 -> 候选必然为 0。
//
// 【v2 的修法】
//   * 掩膜 = 该年全部森林 MCD 过火像元（12 个月并集），不再用 dNBR 阈值
//   * 窗口 = 固定日历窗口 6 月 1 日 - 9 月 30 日，逐年平移（避开"猜火月"，且跨事件可比）
//   * 同时输出 n_seed_cells（MCD 足迹格数）与 n_cand_030（dNBR>=0.30 的格数）作为诊断：
//       n_seed_cells = 0            -> 该块该年确实没有森林火（剔除）
//       n_seed_cells > 0, cand = 0  -> 有火但没有强燃烧核心（阈值对该事件偏严，仅影响边界，不影响恢复审计）
//
// 【判据】recovery_1yr_ratio = (p1 - p0) / (m1 - p0)
//   > 0.8    一年内基本恢复 -> 不能用于恢复研究
//   0.3-0.8  有多年恢复过程 -> 可用
//   < 0.3    恢复很慢（针叶林/高寒林）-> 最优
//   另看 drop_m1_p0：< 0.2 说明火烧信号本身弱，也要剔除。
// =====================================================================================


var EVENTS = [
  { year: 2003, lon: 130.5, lat: 47.5 },
  { year: 2008, lon: 130.5, lat: 47.5 },
  { year: 2011, lon: 130.5, lat: 47.5 },
  { year: 2003, lon: 102.0, lat: 24.5 },
  { year: 2005, lon: 102.0, lat: 24.5 },
  { year: 2012, lon: 101.0, lat: 22.5 },
  { year: 2009, lon: 115.0, lat: 27.5 },
  { year: 2005, lon: 101.0, lat: 22.5 },
  { year: 2010, lon: 106.0, lat: 26.5 },
  { year: 2010, lon: 101.0, lat: 22.5 }
];

var BLOCK_HALF_DEG = 0.35;
var FOREST_LC_MAX_TYPE = 5;
var POST_YEARS = 5;
var AGG_SCALE_M = 500;        // 审计聚合尺度
var DNBR_DIAG = 0.30;         // 仅用于诊断列 n_cand_030，不参与掩膜
var WIN_START_MONTH = 6;      // 固定窗口 6/1 - 9/30
var WIN_START_DAY = 1;
var WIN_END_MONTH = 9;
var WIN_END_DAY = 30;

var EXPORT_FOLDER = 'GEE_exports_P2_audit';
var EXPORT_NAME = 'P2_recovery_audit';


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


// ---------------------------------------------------------------- 逐事件审计
var rows = [];

for (var ei = 0; ei < EVENTS.length; ei++) {
  var EV = EVENTS[ei];
  var YEAR = EV.year;
  var REGION = ee.Geometry.Rectangle([
    EV.lon - BLOCK_HALF_DEG, EV.lat - BLOCK_HALF_DEG,
    EV.lon + BLOCK_HALF_DEG, EV.lat + BLOCK_HALF_DEG
  ]);

  var forestMask = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);

  // 该年全部森林过火像元（12 个月并集）—— 这是"起火面积"本身，不用任何 dNBR 阈值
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

  // 固定窗口的逐年 NBR：m1 = 火年-1，p0 = 火年，p1..p5 = 火年+1..+5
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

  // 空掩膜守卫：reduceRegion 空掩膜返回 null，Dictionary.get(key, 0) 的默认值不生效
  var hasFire = nSeed.gt(0);

  function numOr0(key) {
    return ee.Number(ee.Algorithms.If(hasFire, ee.Number(d.get(key)), 0));
  }

  var vM1 = numOr0('m1');
  var vP0 = numOr0('p0');
  var vP1 = numOr0('p1');
  var sdrop = vM1.subtract(vP0);

  rows.push(ee.Feature(null, {
    event_id: 'EV' + YEAR + '_BLK' + Math.round(EV.lon * 10) + '_' + Math.round(EV.lat * 10),
    fire_year: YEAR,
    block_lon: EV.lon,
    block_lat: EV.lat,
    has_fire: hasFire,
    n_seed_cells: nSeed,
    n_cand_030: nCand030,
    nbr_m1: vM1,
    nbr_p0: vP0,
    nbr_p1: vP1,
    nbr_p2: numOr0('p2'),
    nbr_p3: numOr0('p3'),
    nbr_p4: numOr0('p4'),
    nbr_p5: numOr0('p5'),
    drop_m1_p0: sdrop,
    recovery_1yr_ratio: vP1.subtract(vP0).divide(sdrop.max(0.0001)),
    recovery_5yr_ratio: numOr0('p5').subtract(vP0).divide(sdrop.max(0.0001))
  }));
}

Export.table.toDrive({
  collection: ee.FeatureCollection(rows),
  description: EXPORT_NAME,
  folder: EXPORT_FOLDER,
  fileNamePrefix: EXPORT_NAME,
  fileFormat: 'CSV',
  selectors: ['event_id', 'fire_year', 'block_lon', 'block_lat',
    'has_fire', 'n_seed_cells', 'n_cand_030',
    'nbr_m1', 'nbr_p0', 'nbr_p1', 'nbr_p2', 'nbr_p3', 'nbr_p4', 'nbr_p5',
    'drop_m1_p0', 'recovery_1yr_ratio', 'recovery_5yr_ratio']
});


// ---------------------------------------------------------------- 静态输出
print('============================================================');
print('P2 恢复可行性审计 v2：10 个事件 × 固定窗口(6/1-9/30) 的逐年 NBR');
print('============================================================');
print('已提交任务：' + EXPORT_NAME + '（去 Tasks 点 RUN，只产出 10 行）');
print('------------------------------------------------------------');
print('v2 与 v1 的区别：掩膜改用"该年全部森林 MCD 过火像元"（不用 dNBR 阈值），');
print('窗口改为固定 6/1-9/30，不再猜火月。');
print('------------------------------------------------------------');
print('诊断列：');
print('  n_seed_cells = 0  -> 该块该年确实没有森林过火像元（剔除）');
print('  n_cand_030 = 0 而 n_seed_cells > 0 -> 有火但无强燃烧核心（边界分析不可用，恢复审计仍有效）');
print('判据 recovery_1yr_ratio = (p1 - p0) / (m1 - p0)：');
print('  > 0.8 一年内基本恢复（不可用）；0.3-0.8 可用；< 0.3 最优');
print('另看 drop_m1_p0 < 0.2 -> 火烧信号弱，剔除。');

Map.centerObject(ee.Geometry.Rectangle([101, 22, 131, 53]), 4);
