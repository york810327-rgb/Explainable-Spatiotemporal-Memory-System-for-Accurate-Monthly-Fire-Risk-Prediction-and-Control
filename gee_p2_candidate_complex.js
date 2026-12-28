// =====================================================================================
// P2 / 轨一 —— 单场火界定（第一步：导出 0.25° 子格的森林过火比例）
// gee_p2_candidate_complex.js
// =====================================================================================
// 背景：3° 格是一整片火区，不是单场火（2003 事件 MCD 仅 22 km² 就含 120 个斑块）。
// 做法：把每个候选的 3° 格再切成 0.25° 子格（约 25 km，共 12×12 = 144 个），
//       每个子格算「森林过火像元占比」；本地对这些子格做八邻域 BFS，
//       连成一片的就是一场火（complex），再核对相邻候选是不是同一场。
// 口径：只统计中国境内（FAO/GAUL ADM0_NAME='China'）；境外像元一律按 0 计，
//       否则滇南跨境格的境外火会主导火场质心与面积（EV2007_101_22 主火场落在老挝）。
//
// 输出：P2_candidate_subcells.csv
//   每个 (候选 × 子格) 一行：子格中心经纬度 + 过火比例
// =====================================================================================

var CANDS = [
  { name: 'EV2004_98_22', year: 2004, lon: 98.5, lat: 22.5 },
  { name: 'EV2007_101_22', year: 2007, lon: 101.5, lat: 22.5 },
  { name: 'EV2012_98_22', year: 2012, lon: 98.5, lat: 22.5 },
  { name: 'EV2014_119_52', year: 2014, lon: 119.5, lat: 52.5 },
  { name: 'EV2004_101_22', year: 2004, lon: 101.5, lat: 22.5 },
  { name: 'EV2010_101_22', year: 2010, lon: 101.5, lat: 22.5 },
  { name: 'EV2001_98_22', year: 2001, lon: 98.5, lat: 22.5 },
  { name: 'EV2003_101_22', year: 2003, lon: 101.5, lat: 22.5 },
  { name: 'EV2003_128_49', year: 2003, lon: 128.5, lat: 49.5 },
  { name: 'EV2005_131_49', year: 2005, lon: 131.5, lat: 49.5 },
  { name: 'EV2008_122_49', year: 2008, lon: 122.5, lat: 49.5 },
  { name: 'EV2013_134_46', year: 2013, lon: 134.5, lat: 46.5 },
  { name: 'EV2014_101_22', year: 2014, lon: 101.5, lat: 22.5 },
  { name: 'EV2010_104_22', year: 2010, lon: 104.5, lat: 22.5 },
  { name: 'EV2008_113_25', year: 2008, lon: 113.5, lat: 25.5 },
  { name: 'EV2009_128_46', year: 2009, lon: 128.5, lat: 46.5 },
  { name: 'EV2010_104_25', year: 2010, lon: 104.5, lat: 25.5 },
  { name: 'EV2011_122_49', year: 2011, lon: 122.5, lat: 49.5 },
  { name: 'EV2003_134_46', year: 2003, lon: 134.5, lat: 46.5 },
  { name: 'EV2008_122_46', year: 2008, lon: 122.5, lat: 46.5 },
  { name: 'EV2004_128_49', year: 2004, lon: 128.5, lat: 49.5 },
  { name: 'EV2002_128_49', year: 2002, lon: 128.5, lat: 49.5 },
  { name: 'EV2006_125_49', year: 2006, lon: 125.5, lat: 49.5 },
  { name: 'EV2011_134_49', year: 2011, lon: 134.5, lat: 49.5 },
  { name: 'EV2010_128_49', year: 2010, lon: 128.5, lat: 49.5 },
  { name: 'EV2007_116_22', year: 2007, lon: 116.5, lat: 22.5 },
  { name: 'EV2004_113_28', year: 2004, lon: 113.5, lat: 28.5 },
  { name: 'EV2009_119_28', year: 2009, lon: 119.5, lat: 28.5 },
  { name: 'EV2008_119_25', year: 2008, lon: 119.5, lat: 25.5 }
];

var CELL_HALF_DEG = 1.5;     // 3° 格半宽
var SUB_DEG = 0.25;          // 子格边长
var AGG_SCALE_M = 2500;      // 采样尺度（2.5 km；子格约 25 km，10x10 采样点）
var MCD_SCALE_M = 500;
var FOREST_LC_MAX_TYPE = 5;

var EXPORT_FOLDER = 'GEE_exports_P2_candidates';
var PREFIX = 'P2_candidate_subcells';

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

var CHINA = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China')).geometry();

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

var parts = [];

CANDS.forEach(function (C) {
  // 该候选的子格清单（0.25° 步长，取子格中心）
  var lonList = ee.List.sequence(
    C.lon - CELL_HALF_DEG + SUB_DEG / 2,
    C.lon + CELL_HALF_DEG - SUB_DEG / 2, SUB_DEG);
  var latList = ee.List.sequence(
    C.lat - CELL_HALF_DEG + SUB_DEG / 2,
    C.lat + CELL_HALF_DEG - SUB_DEG / 2, SUB_DEG);

  var subs = ee.FeatureCollection(lonList.map(function (lo) {
    return ee.FeatureCollection(latList.map(function (la) {
      var L = ee.Number(lo);
      var B = ee.Number(la);
      return ee.Feature(
        ee.Geometry.Rectangle([
          L.subtract(SUB_DEG / 2), B.subtract(SUB_DEG / 2),
          L.add(SUB_DEG / 2), B.add(SUB_DEG / 2)
        ]),
        { cand: C.name,
          sub_lon: L.subtract(SUB_DEG / 2),
          sub_lat: B.subtract(SUB_DEG / 2) }
      );
    }));
  })).flatten();

  var lc = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(C.year, 1, 1), ee.Date.fromYMD(C.year + 1, 1, 1))
      .first()
  ).select('LC_Type1');
  var forest = lc.gte(1).and(lc.lte(FOREST_LC_MAX_TYPE));

  var burn = ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(C.year, 1, 1), ee.Date.fromYMD(C.year + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
        .rename('burn').toByte();
    })
    .max()
    .and(forest).rename('burn').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_SCALE_M })
    .clip(CHINA).unmask(0);

  var fc = burn.reduceRegions({
    collection: subs,
    reducer: ee.Reducer.mean(),
    scale: AGG_SCALE_M,
    crs: ANALYSIS_CRS,
    tileScale: 4
  });

  parts.push(ee.FeatureCollection(fc).map(function (f) {
    return ee.Feature(null, {
      cand: f.get('cand'),
      sub_lon: f.get('sub_lon'),
      sub_lat: f.get('sub_lat'),
      burn_frac: f.get('mean')
    });
  }));
});

var outCol = ee.FeatureCollection(parts).flatten();
Export.table.toDrive({
  collection: outCol,
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['cand', 'sub_lon', 'sub_lat', 'burn_frac']
});

print('单场火界定第一步：' + PREFIX + '（候选 ' + CANDS.length + ' × 子格 144）');
print('若报 Too many concurrent aggregations，把 CANDS 截成两半分两次跑。');
