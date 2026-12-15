// =====================================================================================
// P2 / 轨一 —— 全国森林区火烧事件扫描 v2（无 Join 版）
// gee_p2_event_scan_v2.js
// =====================================================================================
// 【v1 为什么导出空表】
//   v1 用 ee.Join.saveFirst('pk').apply({primary:..., secondary:..., condition:...})
//   这种**字典式传参**，GEE 的 Join.apply 只接受位置参数 -> join 结果为空
//   -> 后面的 filter(n_cells > 0) 把全部行滤掉 -> 任务「Completed」但只有表头（69 字节）。
//   而且两次重跑都是空表，白花了约 300 EECU。
//
// 【v2 的三条修正】
//   1) 不用 Join：过火比例与连片性分成**两张独立表**，本地按 cid 合并（pandas，零风险）
//      本脚本负责表 A（过火面积）；连片性表 B 只对短名单里的块算（第二阶段，更便宜）
//   2) 用 mean 而不是 sum：mean 是 0/1 场的比例，对采样尺度**无偏**；
//      再乘该格自身面积得到过火面积（km²），因此与聚合尺度无关
//   3) 聚合尺度放宽到 2 km（原来是 500 m）：2° 格内 320x440 -> 80x110 采样点，
//      计算量约降 16 倍；同时附带一张 1 行的**自检表**，空表时一眼可见
//
// 【成本】预计 2–3 分钟、几十 EECU（v1 是 19–22 分钟、130–164 EECU）
//
// 【输出两个任务】
//   P2_event_scan_v2         每个（2° 格 × 年）一行：过火比例与过火面积
//   P2_event_scan_v2_check   1 行自检：处理了多少格、多少年、合计过火面积
// =====================================================================================


var CELL_DEG = 2;
var YEAR_START = 2001;
var YEAR_END = 2014;              // 恢复需火后 5 年 -> 火年 <= 2014
var AGG_SCALE_M = 2000;           // 聚合采样尺度（2 km，比 v1 的 500 m 便宜 16 倍）
var MCD_GRID_SCALE_M = 500;
var FOREST_LC_MAX_TYPE = 5;

var EXPORT_FOLDER = 'GEE_exports_P2_scan';
var NAME_EVENTS = 'P2_event_scan_v2';
var NAME_CHECK = 'P2_event_scan_v2_check';


// ------------------------------------------------------------------ 投影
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


// ------------------------------------------------------------------ 网格
var china = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China'))
  .geometry();

var lonSeq = ee.List.sequence(73, 134, CELL_DEG);
var latSeq = ee.List.sequence(18, 53, CELL_DEG);

var gridAll = ee.FeatureCollection(lonSeq.map(function (lon) {
  return ee.FeatureCollection(latSeq.map(function (lat) {
    var L = ee.Number(lon);
    var B = ee.Number(lat);
    return ee.Feature(
      ee.Geometry.Rectangle([L, B, L.add(CELL_DEG), B.add(CELL_DEG)]),
      { cid: L.format('%.0f').cat('_').cat(B.format('%.0f')),
        cell_lon: L, cell_lat: B }
    );
  }));
})).flatten();

var grid = gridAll.filterBounds(china);


// ------------------------------------------------------------------ 工具
function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

function forestOf(year) {
  return ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);
}

function seedOf(year) {
  return ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
        .rename('seed').toByte();
    })
    .max()
    .and(forestOf(year)).rename('seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });
}


// ------------------------------------------------------------------ 逐年扫描
var yearly = [];

for (var y = YEAR_START; y <= YEAR_END; y++) {
  var seed = seedOf(y).rename('seed');

  // mean = 该格内森林过火像元的比例（对采样尺度无偏）
  var fc = seed.reduceRegions({
    collection: grid,
    reducer: ee.Reducer.mean(),
    scale: AGG_SCALE_M,
    crs: ANALYSIS_CRS,
    tileScale: 4
  });

  yearly.push(ee.FeatureCollection(fc).map(function (f) {
    var frac = ee.Number(f.get('seed'));
    var areaKm2 = ee.Number(f.geometry().area(1000)).divide(1e6);
    return ee.Feature(null, {
      cid: f.get('cid'),
      cell_lon: f.get('cell_lon'),
      cell_lat: f.get('cell_lat'),
      fire_year: y,
      burned_frac: frac,
      burned_km2: frac.multiply(areaKm2),
      cell_area_km2: areaKm2
    });
  }));
}

var allRows = ee.FeatureCollection(yearly).flatten();

// 只保留有火的组合（同时把 null 的比例当 0 处理，避免过滤失效）
var withFire = allRows.map(function (f) {
  var frac = ee.Number(ee.Algorithms.If(
    ee.Number(f.get('burned_frac')).gt(0), ee.Number(f.get('burned_frac')), 0));
  return f.set('burned_frac', frac)
          .set('burned_km2', ee.Number(f.get('burned_km2')));
}).filter(ee.Filter.gt('burned_km2', 0));

Export.table.toDrive({
  collection: withFire,
  description: NAME_EVENTS,
  folder: EXPORT_FOLDER,
  fileNamePrefix: NAME_EVENTS,
  fileFormat: 'CSV',
  selectors: ['cid', 'cell_lon', 'cell_lat', 'fire_year',
    'burned_frac', 'burned_km2', 'cell_area_km2']
});


// ------------------------------------------------------------------ 自检表（1 行）
// 任何导出都可能因为上游为空而变成空表；这是一张 1 行的对照表，
// 空表时它在、结果表为空，一眼就能判断是「本来没火」还是「脚本写错了」。
var checkRow = ee.Feature(null, {
  grid_cells: grid.size(),
  year_start: YEAR_START,
  year_end: YEAR_END,
  years: YEAR_END - YEAR_START + 1,
  rows_before_filter: allRows.size(),
  rows_after_filter: withFire.size(),
  total_burned_km2: withFire.aggregate_sum('burned_km2'),
  note: 'rows_after_filter=0 说明确实没扫到火；rows_before_filter=0 说明脚本有错'
});

Export.table.toDrive({
  collection: ee.FeatureCollection([checkRow]),
  description: NAME_CHECK,
  folder: EXPORT_FOLDER,
  fileNamePrefix: NAME_CHECK,
  fileFormat: 'CSV',
  selectors: ['grid_cells', 'year_start', 'year_end', 'years',
    'rows_before_filter', 'rows_after_filter', 'total_burned_km2', 'note']
});


// ------------------------------------------------------------------ 静态输出
print('============================================================');
print('P2 事件扫描 v2（无 Join）：两个任务已提交');
print('============================================================');
print('任务 1  ' + NAME_EVENTS + '   每（2° 格 × 年）一行：过火比例与过火面积');
print('任务 2  ' + NAME_CHECK + '    1 行自检：格数、年数、过滤前后行数、合计过火面积');
print('------------------------------------------------------------');
print('先跑任务 2 的自检，再跑任务 1 —— 若自检里 rows_after_filter 为 0，说明没有火，');
print('而不是脚本错了（这正是 v1 空表没能及时暴露的问题）。');
print('------------------------------------------------------------');
print('连片性峰值放到第二阶段：只对本地筛出的短名单（约 40 个格）单独算，');
print('避免在 14 年 × 500 格上做 focalMean（那正是 v1 贵的原因）。');

Map.centerObject(china, 4);
Map.addLayer(china, { color: 'ffffff' }, '中国', false);
