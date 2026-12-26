// =====================================================================================
// P2 / 轨一 —— 全国森林区火烧事件扫描 v3（粗排序版）
// gee_p2_event_scan_v3.js
// =====================================================================================
// 【v1/v2 的三次失败与教训】
//   v1: 用 ee.Join 的字典式传参 -> join 为空 -> 导出空表（69 字节），白花约 300 EECU
//   v2: 读错属性名（reduceRegions 输出是 seed_mean，我读了 seed）-> null -> multiply 报错；
//       而且 3° 采样点太多，实际花了 12,415 EECU-秒（约 3.4 EECU-小时），远超预期
//   v3: 三处修正
//     1) 用 ee.Reducer.mean().setOutputs(['burned_frac']) **固定输出属性名**，不再靠猜
//     2) GEE 只导出过火比例，面积在本地算 —— 彻底去掉 GEE 里的 multiply（消灭 null 报错点）
//     3) 网格 3° + 采样 11 km：只做"哪里有大火"的**粗排序**，
//        细节（连片性、恢复轨迹）留给第二阶段只对短名单算
//
// 【成本】预计几十 EECU（v2 是 12,415 EECU-秒）
//
// 【输出】两个任务
//   P2_event_scan_v3         每（3° 格 × 年）一行，只有 cid/经纬度/年份/过火比例
//   P2_event_scan_v3_check   1 行自检：格数、年数、过滤前后行数
// =====================================================================================


var CELL_DEG = 3;                 // 3° 格（粗排序用；第二阶段会在入选格内细化）
var YEAR_START = 2001;
var YEAR_END = 2014;              // 恢复需火后 5 年
var AGG_SCALE_M = 11000;          // 采样 11 km：粗排序足够，成本降约 30 倍
var MCD_GRID_SCALE_M = 500;
var FOREST_LC_MAX_TYPE = 5;

var EXPORT_FOLDER = 'GEE_exports_P2_scan';
var NAME_EVENTS = 'P2_event_scan_v3';
var NAME_CHECK = 'P2_event_scan_v3_check';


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
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M })
    // 关键修正：只统计中国境内的过火像元。
    // 缺这一行时，云南—缅甸、云南—老挝、东北—俄罗斯这类"跨境界"会把境外大面积
    // 刀耕火种算进来（97E/21N 曾出现 9,605 km² 的假事件），排名完全失真。
    .clip(china);
}

// 关键：用 setOutputs 固定输出属性名，避免靠猜属性名读 null
var fracReducer = ee.Reducer.mean().setOutputs(['burned_frac']);


// ------------------------------------------------------------------ 逐年扫描
var yearly = [];

for (var y = YEAR_START; y <= YEAR_END; y++) {
  var fc = seedOf(y).rename('seed').reduceRegions({
    collection: grid,
    reducer: fracReducer,
    scale: AGG_SCALE_M,
    crs: ANALYSIS_CRS,
    tileScale: 4
  });

  yearly.push(ee.FeatureCollection(fc).map(function (f) {
    return ee.Feature(null, {
      cid: f.get('cid'),
      cell_lon: f.get('cell_lon'),
      cell_lat: f.get('cell_lat'),
      fire_year: y,
      burned_frac: f.get('burned_frac')
    });
  }));
}

var allRows = ee.FeatureCollection(yearly).flatten();

// 只保留比例 > 0 的组合。null 用 unnest 风格的守卫：把 null 当 0 处理，
// 但**不做任何算术**（算术一律留到本地），这样就不会再有 null 参与运算。
var withFire = allRows.filter(ee.Filter.notNull(['burned_frac']))
  .filter(ee.Filter.gt('burned_frac', 0));

Export.table.toDrive({
  collection: withFire,
  description: NAME_EVENTS,
  folder: EXPORT_FOLDER,
  fileNamePrefix: NAME_EVENTS,
  fileFormat: 'CSV',
  selectors: ['cid', 'cell_lon', 'cell_lat', 'fire_year', 'burned_frac']
});


// ------------------------------------------------------------------ 自检表（1 行）
var checkRow = ee.Feature(null, {
  grid_cells: grid.size(),
  cell_deg: CELL_DEG,
  agg_scale_m: AGG_SCALE_M,
  year_start: YEAR_START,
  year_end: YEAR_END,
  years: YEAR_END - YEAR_START + 1,
  rows_before_filter: allRows.size(),
  rows_after_filter: withFire.size(),
  note: 'rows_after_filter=0 说明没扫到火；rows_before_filter=0 说明脚本有错'
});

Export.table.toDrive({
  collection: ee.FeatureCollection([checkRow]),
  description: NAME_CHECK,
  folder: EXPORT_FOLDER,
  fileNamePrefix: NAME_CHECK,
  fileFormat: 'CSV',
  selectors: ['grid_cells', 'cell_deg', 'agg_scale_m', 'year_start', 'year_end',
    'years', 'rows_before_filter', 'rows_after_filter', 'note']
});


// ------------------------------------------------------------------ 静态输出
print('============================================================');
print('P2 事件扫描 v3（粗排序版）：两个任务已提交');
print('============================================================');
print('任务 1  ' + NAME_EVENTS + '   每（3° 格 × 年）一行：只有过火比例');
print('任务 2  ' + NAME_CHECK + '    1 行自检');
print('------------------------------------------------------------');
print('与 v2 的差别：');
print('  · 输出属性用 setOutputs 固定为 burned_frac，不再猜属性名');
print('  · GEE 里不做任何乘除（面积在本地算），消灭 null 报错点');
print('  · 网格 3°、采样 11 km —— 只做"哪里有大火"的粗排序');
print('第二阶段（本地筛出短名单后）才算连片性与恢复轨迹，小任务分批跑。');
print('------------------------------------------------------------');
print('先 RUN 自检任务；rows_after_filter > 0 再 RUN 主表。');

Map.centerObject(china, 4);
Map.addLayer(china, { color: 'ffffff' }, '中国', false);
