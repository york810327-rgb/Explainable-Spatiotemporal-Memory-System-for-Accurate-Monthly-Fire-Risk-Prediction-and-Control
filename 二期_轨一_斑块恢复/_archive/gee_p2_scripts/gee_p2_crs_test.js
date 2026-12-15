// =====================================================================================
// GEE CRS 解析能力自检   (gee_p2_crs_test.js)
// -------------------------------------------------------------------------------------
// 目的：定位并证实
//     Projection: The CRS of a map projection could not be parsed.
// 根因：GEE 用 Java GeoTools 解析 CRS，只认可"一组基础投影 + WKT 文本"，
//       不是所有 EPSG 权威码都能直接当字符串塞进 crs= 参数。
//
// 用法：整份贴进 Code Editor，Run，然后看 Console：
//       哪几条正常出数、哪几条报 could not be parsed。
//       每个 print 都是独立求值的，一条报错不影响其它条。
//       把结果原样发我（成功/失败各是第几条就够）。
// =====================================================================================

var R = ee.Geometry.Rectangle([101.5, 29.5, 101.8, 29.8]);

// 用一景该区域内真实存在的 Landsat 影像做测试对象（L5/L7，2003 前后）
var scene = ee.Image(
  ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
    .merge(ee.ImageCollection('LANDSAT/LT05/C02/T1_L2'))
    .filterBounds(R)
    .filterDate('2002-01-01', '2003-12-31')
    .first()
);

print('测试景 LANDSAT_PRODUCT_ID =', scene.get('LANDSAT_PRODUCT_ID'));
print('它自身的投影 =', scene.select(0).projection());

var band = scene.select('SR_B4');   // L5/L7 的 NIR

// L5/L7 的 QA_PIXEL 屏蔽，仅为了让测试影像有掩膜（与本次问题无关）
var rad = scene.select('QA_RADSAT');
band = band.updateMask(rad.eq(0));

function testCrs(label, crsValue) {
  print('--- ' + label + ' ---');
  print(band.reduceRegion({
    reducer: ee.Reducer.mean(),
    geometry: R,
    scale: 30,
    crs: crsValue,
    maxPixels: 1e8
  }));
}

// ① 原脚本写法。预期：Projection: The CRS of a map projection could not be parsed.
testCrs('① 字符串 EPSG:6933（你原脚本的写法）', 'EPSG:6933');

// ② UTM 47N（覆盖 99°–105°E）。预期：正常出数。
testCrs('② 字符串 EPSG:32647 = UTM 47N', 'EPSG:32647');

// ③ 数据自身的投影对象。预期：正常出数（完全不经过字符串解析）。
testCrs('③ 影像自身的 UTM 投影对象', scene.select(0).projection());

// ④ WKT 定义的等积投影（与 EPSG:6933 等价的 EASE-Grid 2.0 Global）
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

testCrs('④ WKT 等积投影 ee.Projection(WKT)', ee.Projection(EASE_GRID2_WKT));

// ⑤ reproject() 能不能吃 WKT 投影对象（这是你脚本里另一个报错点）
print('--- ⑤ reproject({crs: WKT等积投影, scale: 30}) 后能否出数 ---');
print(
  band
    .reproject({crs: ee.Projection(EASE_GRID2_WKT), scale: 30})
    .reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: R,
      scale: 30,
      crs: ee.Projection(EASE_GRID2_WKT),
      maxPixels: 1e8
    })
);

print('=== CRS 自检结束：把 ①~⑤ 的结果/报错原样发我 ===');
