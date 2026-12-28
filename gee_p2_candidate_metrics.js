// =====================================================================================
// P2 / 轨一 —— 29 个候选事件的 MCD 侧指标
// gee_p2_candidate_metrics.js
// =====================================================================================
// 每个候选（3° 格 × 年，**研究区 = 3° 格 ∩ 中国境内**，与 gee_p2_event_scan_v3.js 的
// .clip(china) 同一口径；不裁会让老挝/缅甸/俄罗斯的境外火把面积抬高）计算：
//   n_forest_cells   格内森林像元数（500 m，MCD12Q1）
//   n_burn_cells     森林过火像元数（MCD64A1 ∩ 森林）
//   area_km2         过火面积（n_burn_cells × 0.25）
//   forest_burn_rate 森林过火率 = n_burn_cells / n_forest_cells
//                    （森林被烧掉的比例，不是过火区里森林占比）
//   cropland_nbhd    过火像元 500 m 邻域农田比例的均值（查误判）
//
// 说明：短名单四字段中的「MCD 覆盖率（查漏判）」需要 Landsat dNBR ∩ MCD 火烧区，
//       不能在 MCD 侧单独算出，本脚本不计算该列。口径与 gee_p2_threshold_metrics_v2.js
//       的 coverage_A 一致；建议只对最终进入分析的 2–3 场火补算。
// 输出：P2_candidate_metrics.csv（29 行）
// =====================================================================================

var CANDS = [
  { name: 'EV2011_134_49', year: 2011, lon: 134.5, lat: 49.5 },
  { name: 'EV2005_131_49', year: 2005, lon: 131.5, lat: 49.5 },
  { name: 'EV2014_119_52', year: 2014, lon: 119.5, lat: 52.5 },
  { name: 'EV2003_128_49', year: 2003, lon: 128.5, lat: 49.5 },
  { name: 'EV2010_104_25', year: 2010, lon: 104.5, lat: 25.5 },
  { name: 'EV2008_122_49', year: 2008, lon: 122.5, lat: 49.5 },
  { name: 'EV2010_101_22', year: 2010, lon: 101.5, lat: 22.5 },
  { name: 'EV2004_98_22', year: 2004, lon: 98.5, lat: 22.5 },
  { name: 'EV2008_113_25', year: 2008, lon: 113.5, lat: 25.5 },
  { name: 'EV2001_98_22', year: 2001, lon: 98.5, lat: 22.5 },
  { name: 'EV2006_125_49', year: 2006, lon: 125.5, lat: 49.5 },
  { name: 'EV2007_116_22', year: 2007, lon: 116.5, lat: 22.5 },
  { name: 'EV2007_101_22', year: 2007, lon: 101.5, lat: 22.5 },
  { name: 'EV2004_128_49', year: 2004, lon: 128.5, lat: 49.5 },
  { name: 'EV2013_134_46', year: 2013, lon: 134.5, lat: 46.5 },
  { name: 'EV2002_128_49', year: 2002, lon: 128.5, lat: 49.5 },
  { name: 'EV2010_128_49', year: 2010, lon: 128.5, lat: 49.5 },
  { name: 'EV2003_134_46', year: 2003, lon: 134.5, lat: 46.5 },
  { name: 'EV2014_101_22', year: 2014, lon: 101.5, lat: 22.5 },
  { name: 'EV2004_101_22', year: 2004, lon: 101.5, lat: 22.5 },
  { name: 'EV2012_98_22', year: 2012, lon: 98.5, lat: 22.5 },
  { name: 'EV2009_119_28', year: 2009, lon: 119.5, lat: 28.5 },
  { name: 'EV2008_122_46', year: 2008, lon: 122.5, lat: 46.5 },
  { name: 'EV2004_113_28', year: 2004, lon: 113.5, lat: 28.5 },
  { name: 'EV2009_128_46', year: 2009, lon: 128.5, lat: 46.5 },
  { name: 'EV2011_122_49', year: 2011, lon: 122.5, lat: 49.5 },
  { name: 'EV2010_104_22', year: 2010, lon: 104.5, lat: 22.5 },
  { name: 'EV2008_119_25', year: 2008, lon: 119.5, lat: 25.5 },
  { name: 'EV2003_101_22', year: 2003, lon: 101.5, lat: 22.5 }
];

var BLOCK_HALF_DEG = 1.5;          // 3° 格：以格中心 ±1.5°
var MCD_SCALE_M = 500;
var CROP_NBHD_M = 500;

var EXPORT_FOLDER = 'GEE_exports_P2_candidates';
var PREFIX = 'P2_candidate_metrics';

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

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

var CHINA = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China')).geometry();

var rows = [];

CANDS.forEach(function (C) {
  // 研究区 = 3° 格 ∩ 中国境内（境外火一律不算）
  var region = ee.Geometry.Rectangle([
    C.lon - BLOCK_HALF_DEG, C.lat - BLOCK_HALF_DEG,
    C.lon + BLOCK_HALF_DEG, C.lat + BLOCK_HALF_DEG
  ]).intersection(CHINA);

  var lc = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(C.year, 1, 1), ee.Date.fromYMD(C.year + 1, 1, 1))
      .first()
  ).select('LC_Type1');
  var forest = lc.gte(1).and(lc.lte(5));
  var cropland = lc.eq(12).or(lc.eq(14));

  var mcdImg = ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(C.year, 1, 1), ee.Date.fromYMD(C.year + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
        .rename('burn').toByte();
    })
    .max();

  var burn = mcdImg.and(forest).rename('burn').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_SCALE_M });

  var cropFrac = cropland.toFloat()
    .focalMean(CROP_NBHD_M, 'circle', 'meters', 1)
    .rename('crop_frac');

  function cnt(img) {
    return ee.Number(img.unmask(0).selfMask().rename('c').reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: region,
      scale: MCD_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('c', 0));
  }

  var nBurn = cnt(burn);
  var nForest = cnt(forest);

  var nbhdVals = cropFrac.updateMask(burn.eq(1));
  var nbhdSum = ee.Number(nbhdVals.reduceRegion({
    reducer: ee.Reducer.sum(),
    geometry: region,
    scale: MCD_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }).get('crop_frac', 0));
  var nbhdMean = ee.Number(ee.Algorithms.If(nBurn.gt(0), nbhdSum.divide(nBurn), 0));

  rows.push(ee.Feature(null, {
    event_id: C.name,
    fire_year: C.year,
    lon: C.lon,
    lat: C.lat,
    n_burn_cells: nBurn,
    area_km2: nBurn.multiply(0.25),
    n_forest_cells: nForest,
    forest_burn_rate: ee.Number(ee.Algorithms.If(nBurn.gt(0), nBurn.divide(nForest.max(1)), 0)),
    cropland_nbhd: nbhdMean
  }));
});

Export.table.toDrive({
  collection: ee.FeatureCollection(rows),
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['event_id', 'fire_year', 'lon', 'lat',
    'n_burn_cells', 'area_km2', 'n_forest_cells', 'forest_burn_rate', 'cropland_nbhd']
});

print('============================================================');
print('29 个候选的 MCD 侧指标（约 1-2 分钟）');
print('============================================================');
print('任务：' + PREFIX + ' -> ' + EXPORT_FOLDER);
print('每行：过火像元数 / 面积 / 森林像元数 / 森林过火率 / 邻域农田占比');
print('MCD 覆盖率（查漏判）本脚本不算：需 Landsat dNBR ∩ MCD（口径同 gee_p2_threshold_metrics_v2.js），仅对最终 2–3 场补算。');
