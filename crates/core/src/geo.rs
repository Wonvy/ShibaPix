//! Lightweight offline reverse geocoder mapping GPS (lat, lon) coordinates to bilingual
//! Chinese + English city/region names with zero network calls.

#[derive(Clone, Copy)]
struct Place {
    zh: &'static str,
    en: &'static str,
    region_zh: &'static str,
    region_en: &'static str,
    country_zh: &'static str,
    country_en: &'static str,
    lat: f64,
    lon: f64,
}

const CITY_RADIUS_KM: f64 = 85.0;
const REGION_RADIUS_KM: f64 = 320.0;

macro_rules! cn {
    ($zh:expr, $en:expr, $rz:expr, $re:expr, $lat:expr, $lon:expr) => {
        Place {
            zh: $zh,
            en: $en,
            region_zh: $rz,
            region_en: $re,
            country_zh: "中国",
            country_en: "China",
            lat: $lat,
            lon: $lon,
        }
    };
}

macro_rules! world {
    ($zh:expr, $en:expr, $cz:expr, $ce:expr, $lat:expr, $lon:expr) => {
        Place {
            zh: $zh,
            en: $en,
            region_zh: "",
            region_en: "",
            country_zh: $cz,
            country_en: $ce,
            lat: $lat,
            lon: $lon,
        }
    };
}

/// Curated offline coordinate gazetteer (~230 Chinese & major international cities/travel hubs).
const PLACES: &[Place] = &[
    // --- China: Municipalities, SARs & Taiwan ---
    cn!("北京", "Beijing", "", "", 39.9042, 116.4074),
    cn!("上海", "Shanghai", "", "", 31.2304, 121.4737),
    cn!("天津", "Tianjin", "", "", 39.0842, 117.2010),
    cn!("重庆", "Chongqing", "", "", 29.5630, 106.5516),
    cn!("香港", "Hong Kong", "", "", 22.3193, 114.1694),
    cn!("澳门", "Macau", "", "", 22.1987, 113.5439),
    cn!("台北", "Taipei", "台湾", "Taiwan", 25.0330, 121.5654),
    cn!("高雄", "Kaohsiung", "台湾", "Taiwan", 22.6273, 120.3014),
    cn!("台中", "Taichung", "台湾", "Taiwan", 24.1477, 120.6736),
    cn!("台南", "Tainan", "台湾", "Taiwan", 22.9999, 120.2269),
    cn!("花莲", "Hualien", "台湾", "Taiwan", 23.9872, 121.6015),
    cn!("垦丁", "Kenting", "台湾", "Taiwan", 21.9455, 120.7977),
    // --- China: Guangdong ---
    cn!("广州", "Guangzhou", "广东", "Guangdong", 23.1291, 113.2644),
    cn!("深圳", "Shenzhen", "广东", "Guangdong", 22.5431, 114.0579),
    cn!("珠海", "Zhuhai", "广东", "Guangdong", 22.2710, 113.5767),
    cn!("佛山", "Foshan", "广东", "Guangdong", 23.0215, 113.1214),
    cn!("东莞", "Dongguan", "广东", "Guangdong", 23.0207, 113.7518),
    cn!("中山", "Zhongshan", "广东", "Guangdong", 22.5176, 113.3928),
    cn!("惠州", "Huizhou", "广东", "Guangdong", 23.1118, 114.4162),
    cn!("汕头", "Shantou", "广东", "Guangdong", 23.3541, 116.6819),
    cn!("潮州", "Chaozhou", "广东", "Guangdong", 23.6570, 116.6226),
    cn!("揭阳", "Jieyang", "广东", "Guangdong", 23.5499, 116.3728),
    cn!("汕尾", "Shanwei", "广东", "Guangdong", 22.7862, 115.3753),
    cn!("梅州", "Meizhou", "广东", "Guangdong", 24.2886, 116.1225),
    cn!("河源", "Heyuan", "广东", "Guangdong", 23.7435, 114.7004),
    cn!("清远", "Qingyuan", "广东", "Guangdong", 23.6818, 113.0560),
    cn!("肇庆", "Zhaoqing", "广东", "Guangdong", 23.0472, 112.4651),
    cn!("湛江", "Zhanjiang", "广东", "Guangdong", 21.2707, 110.3594),
    cn!("茂名", "Maoming", "广东", "Guangdong", 21.6630, 110.9254),
    cn!("阳江", "Yangjiang", "广东", "Guangdong", 21.8580, 111.9822),
    cn!("江门", "Jiangmen", "广东", "Guangdong", 22.5787, 113.0819),
    cn!("韶关", "Shaoguan", "广东", "Guangdong", 24.8104, 113.5975),
    // --- China: Zhejiang ---
    cn!("杭州", "Hangzhou", "浙江", "Zhejiang", 30.2741, 120.1551),
    cn!("宁波", "Ningbo", "浙江", "Zhejiang", 29.8683, 121.5440),
    cn!("温州", "Wenzhou", "浙江", "Zhejiang", 27.9938, 120.6994),
    cn!("嘉兴", "Jiaxing", "浙江", "Zhejiang", 30.7461, 120.7555),
    cn!("湖州", "Huzhou", "浙江", "Zhejiang", 30.8943, 120.0868),
    cn!("绍兴", "Shaoxing", "浙江", "Zhejiang", 30.0298, 120.5803),
    cn!("金华", "Jinhua", "浙江", "Zhejiang", 29.0791, 119.6474),
    cn!("舟山", "Zhoushan", "浙江", "Zhejiang", 29.9855, 122.2072),
    cn!("台州", "Taizhou", "浙江", "Zhejiang", 28.6564, 121.4208),
    cn!("丽水", "Lishui", "浙江", "Zhejiang", 28.4676, 119.9229),
    cn!("衢州", "Quzhou", "浙江", "Zhejiang", 28.9358, 118.8742),
    // --- China: Jiangsu ---
    cn!("南京", "Nanjing", "江苏", "Jiangsu", 32.0603, 118.7969),
    cn!("苏州", "Suzhou", "江苏", "Jiangsu", 31.2989, 120.5853),
    cn!("无锡", "Wuxi", "江苏", "Jiangsu", 31.4912, 120.3119),
    cn!("常州", "Changzhou", "江苏", "Jiangsu", 31.8112, 119.9741),
    cn!("南通", "Nantong", "江苏", "Jiangsu", 31.9802, 120.8943),
    cn!("扬州", "Yangzhou", "江苏", "Jiangsu", 32.3942, 119.4129),
    cn!("镇江", "Zhenjiang", "江苏", "Jiangsu", 32.1878, 119.4258),
    cn!("泰州", "Taizhou", "江苏", "Jiangsu", 32.4558, 119.9231),
    cn!("淮安", "Huai'an", "江苏", "Jiangsu", 33.6104, 119.0153),
    cn!("宿迁", "Suqian", "江苏", "Jiangsu", 33.9630, 118.2755),
    cn!("徐州", "Xuzhou", "江苏", "Jiangsu", 34.2058, 117.2841),
    cn!("连云港", "Lianyungang", "江苏", "Jiangsu", 34.5967, 119.2216),
    cn!("盐城", "Yancheng", "江苏", "Jiangsu", 33.3474, 120.1636),
    // --- China: Sichuan ---
    cn!("成都", "Chengdu", "四川", "Sichuan", 30.5728, 104.0668),
    cn!("绵阳", "Mianyang", "四川", "Sichuan", 31.4675, 104.6791),
    cn!("乐山", "Leshan", "四川", "Sichuan", 29.5521, 103.7656),
    cn!("九寨沟", "Jiuzhaigou", "四川", "Sichuan", 33.2600, 103.9186),
    cn!("康定", "Kangding", "四川", "Sichuan", 30.0507, 101.9623),
    cn!("稻城", "Daocheng", "四川", "Sichuan", 29.0377, 100.2981),
    cn!("西昌", "Xichang", "四川", "Sichuan", 27.8945, 102.2641),
    cn!("宜宾", "Yibin", "四川", "Sichuan", 28.7518, 104.6434),
    cn!("攀枝花", "Panzhihua", "四川", "Sichuan", 26.5823, 101.7186),
    // --- China: Yunnan ---
    cn!("昆明", "Kunming", "云南", "Yunnan", 24.8801, 102.8329),
    cn!("大理", "Dali", "云南", "Yunnan", 25.6065, 100.2676),
    cn!("丽江", "Lijiang", "云南", "Yunnan", 26.8550, 100.2278),
    cn!("香格里拉", "Shangri-La", "云南", "Yunnan", 27.8269, 99.7064),
    cn!("西双版纳", "Xishuangbanna", "云南", "Yunnan", 22.0082, 100.7972),
    cn!("腾冲", "Tengchong", "云南", "Yunnan", 25.0206, 98.4909),
    cn!("红河", "Honghe", "云南", "Yunnan", 23.3631, 103.3748),
    // --- China: Fujian, Anhui, Jiangxi ---
    cn!("福州", "Fuzhou", "福建", "Fujian", 26.0745, 119.2965),
    cn!("厦门", "Xiamen", "福建", "Fujian", 24.4798, 118.0894),
    cn!("泉州", "Quanzhou", "福建", "Fujian", 24.8741, 118.6757),
    cn!("莆田", "Putian", "福建", "Fujian", 25.4541, 119.0078),
    cn!("宁德", "Ningde", "福建", "Fujian", 26.6657, 119.5479),
    cn!("福鼎", "Fuding", "福建", "Fujian", 27.3245, 120.2169),
    cn!("三明", "Sanming", "福建", "Fujian", 26.2634, 117.6387),
    cn!("南平", "Nanping", "福建", "Fujian", 26.6418, 118.1785),
    cn!("武夷山", "Wuyishan", "福建", "Fujian", 27.7565, 118.0352),
    cn!("龙岩", "Longyan", "福建", "Fujian", 25.0751, 117.0177),
    cn!("长汀", "Changting", "福建", "Fujian", 25.8336, 116.3578),
    cn!("漳州", "Zhangzhou", "福建", "Fujian", 24.5130, 117.6471),
    cn!("合肥", "Hefei", "安徽", "Anhui", 31.8206, 117.2272),
    cn!("黄山", "Huangshan", "安徽", "Anhui", 29.7147, 118.3375),
    cn!("芜湖", "Wuhu", "安徽", "Anhui", 31.3529, 118.4329),
    cn!("马鞍山", "Ma'anshan", "安徽", "Anhui", 31.6705, 118.5061),
    cn!("宣城", "Xuancheng", "安徽", "Anhui", 30.9407, 118.7588),
    cn!("池州", "Chizhou", "安徽", "Anhui", 30.6648, 117.4916),
    cn!("安庆", "Anqing", "安徽", "Anhui", 30.5429, 117.0635),
    cn!("滁州", "Chuzhou", "安徽", "Anhui", 32.3016, 118.3171),
    cn!("蚌埠", "Bengbu", "安徽", "Anhui", 32.9163, 117.3897),
    cn!("淮南", "Huainan", "安徽", "Anhui", 32.6255, 116.9999),
    cn!("宿州", "Suzhou (Anhui)", "安徽", "Anhui", 33.6461, 116.9641),
    cn!("淮北", "Huaibei", "安徽", "Anhui", 33.9558, 116.7983),
    cn!("阜阳", "Fuyang", "安徽", "Anhui", 32.8896, 115.8142),
    cn!("六安", "Lu'an", "安徽", "Anhui", 31.7337, 116.5197),
    cn!("南昌", "Nanchang", "江西", "Jiangxi", 28.6820, 115.8579),
    cn!("景德镇", "Jingdezhen", "江西", "Jiangxi", 29.2688, 117.1784),
    cn!("九江", "Jiujiang", "江西", "Jiangxi", 29.7051, 116.0019),
    cn!("上饶", "Shangrao", "江西", "Jiangxi", 28.4549, 117.9434),
    cn!("鄱阳", "Poyang", "江西", "Jiangxi", 29.0002, 116.6736),
    cn!("鹰潭", "Yingtan", "江西", "Jiangxi", 28.2602, 117.0692),
    cn!("抚州", "Fuzhou (Jiangxi)", "江西", "Jiangxi", 27.9492, 116.3583),
    cn!("宜春", "Yichun", "江西", "Jiangxi", 27.8156, 114.4168),
    cn!("吉安", "Ji'an", "江西", "Jiangxi", 27.1130, 114.9929),
    cn!("赣州", "Ganzhou", "江西", "Jiangxi", 25.8318, 114.9350),
    cn!("萍乡", "Pingxiang", "江西", "Jiangxi", 27.6229, 113.8543),
    // --- China: Hubei, Hunan, Henan ---
    cn!("武汉", "Wuhan", "湖北", "Hubei", 30.5928, 114.3055),
    cn!("宜昌", "Yichang", "湖北", "Hubei", 30.6920, 111.2865),
    cn!("襄阳", "Xiangyang", "湖北", "Hubei", 32.0090, 112.1224),
    cn!("恩施", "Enshi", "湖北", "Hubei", 30.2722, 109.4882),
    cn!("长沙", "Changsha", "湖南", "Hunan", 28.2282, 112.9388),
    cn!("张家界", "Zhangjiajie", "湖南", "Hunan", 29.1171, 110.4792),
    cn!("湘西凤凰", "Fenghuang", "湖南", "Hunan", 27.9483, 109.5989),
    cn!("岳阳", "Yueyang", "湖南", "Hunan", 29.3571, 113.1289),
    cn!("衡阳", "Hengyang", "湖南", "Hunan", 26.8938, 112.5719),
    cn!("郑州", "Zhengzhou", "河南", "Henan", 34.7466, 113.6253),
    cn!("洛阳", "Luoyang", "河南", "Henan", 34.6197, 112.4540),
    cn!("开封", "Kaifeng", "河南", "Henan", 34.7972, 114.3076),
    // --- China: Shandong, Hebei, Shanxi ---
    cn!("济南", "Jinan", "山东", "Shandong", 36.6512, 117.1201),
    cn!("青岛", "Qingdao", "山东", "Shandong", 36.0671, 120.3826),
    cn!("烟台", "Yantai", "山东", "Shandong", 37.4638, 121.4479),
    cn!("威海", "Weihai", "山东", "Shandong", 37.5131, 122.1204),
    cn!("泰安", "Taian", "山东", "Shandong", 36.2003, 117.0876),
    cn!("济宁", "Jining", "山东", "Shandong", 35.4149, 116.5871),
    cn!("淄博", "Zibo", "山东", "Shandong", 36.8135, 118.0550),
    cn!("石家庄", "Shijiazhuang", "河北", "Hebei", 38.0428, 114.5149),
    cn!("秦皇岛", "Qinhuangdao", "河北", "Hebei", 39.9354, 119.6005),
    cn!("承德", "Chengde", "河北", "Hebei", 40.9540, 117.9624),
    cn!("保定", "Baoding", "河北", "Hebei", 38.8740, 115.4646),
    cn!("唐山", "Tangshan", "河北", "Hebei", 39.6309, 118.1802),
    cn!("太原", "Taiyuan", "山西", "Shanxi", 37.8706, 112.5489),
    cn!("大同", "Datong", "山西", "Shanxi", 40.0768, 113.3001),
    cn!("平遥", "Pingyao", "山西", "Shanxi", 37.2020, 112.1760),
    // --- China: Northeast & Inner Mongolia ---
    cn!("沈阳", "Shenyang", "辽宁", "Liaoning", 41.8057, 123.4315),
    cn!("大连", "Dalian", "辽宁", "Liaoning", 38.9140, 121.6147),
    cn!("丹东", "Dandong", "辽宁", "Liaoning", 40.0005, 124.3544),
    cn!("长春", "Changchun", "吉林", "Jilin", 43.8171, 125.3235),
    cn!("延吉", "Yanji", "吉林", "Jilin", 42.8913, 129.5089),
    cn!("长白山", "Changbaishan", "吉林", "Jilin", 42.0063, 128.0554),
    cn!("哈尔滨", "Harbin", "黑龙江", "Heilongjiang", 45.8038, 126.5349),
    cn!("漠河", "Mohe", "黑龙江", "Heilongjiang", 52.9718, 122.5364),
    cn!("牡丹江", "Mudanjiang", "黑龙江", "Heilongjiang", 44.5517, 129.6332),
    cn!("呼和浩特", "Hohhot", "内蒙古", "Inner Mongolia", 40.8426, 111.7492),
    cn!("呼伦贝尔", "Hulunbuir", "内蒙古", "Inner Mongolia", 49.2116, 119.7657),
    cn!("包头", "Baotou", "内蒙古", "Inner Mongolia", 40.6574, 109.8404),
    cn!("鄂尔多斯", "Ordos", "内蒙古", "Inner Mongolia", 39.6083, 109.7813),
    // --- China: Guangxi, Hainan, Guizhou ---
    cn!("南宁", "Nanning", "广西", "Guangxi", 22.8170, 108.3665),
    cn!("桂林", "Guilin", "广西", "Guangxi", 25.2736, 110.2902),
    cn!("北海", "Beihai", "广西", "Guangxi", 21.4813, 109.1201),
    cn!("柳州", "Liuzhou", "广西", "Guangxi", 24.3255, 109.4281),
    cn!("海口", "Haikou", "海南", "Hainan", 20.0440, 110.1999),
    cn!("三亚", "Sanya", "海南", "Hainan", 18.2528, 109.5119),
    cn!("万宁", "Wanning", "海南", "Hainan", 18.7952, 110.3897),
    cn!("贵阳", "Guiyang", "贵州", "Guizhou", 26.6470, 106.6302),
    cn!("安顺", "Anshun", "贵州", "Guizhou", 26.2531, 105.9476),
    cn!("遵义", "Zunyi", "贵州", "Guizhou", 27.7256, 106.9274),
    cn!("荔波", "Libo", "贵州", "Guizhou", 25.4121, 107.8837),
    // --- China: Northwest & Tibet ---
    cn!("西安", "Xi'an", "陕西", "Shaanxi", 34.3416, 108.9398),
    cn!("延安", "Yan'an", "陕西", "Shaanxi", 36.5854, 109.4898),
    cn!("汉中", "Hanzhong", "陕西", "Shaanxi", 33.0675, 107.0233),
    cn!("兰州", "Lanzhou", "甘肃", "Gansu", 36.0611, 103.8343),
    cn!("敦煌", "Dunhuang", "甘肃", "Gansu", 40.1421, 94.6619),
    cn!("张掖", "Zhangye", "甘肃", "Gansu", 38.9259, 100.4498),
    cn!("嘉峪关", "Jiayuguan", "甘肃", "Gansu", 39.7731, 98.2892),
    cn!("西宁", "Xining", "青海", "Qinghai", 36.6171, 101.7782),
    cn!("青海湖", "Qinghai Lake", "青海", "Qinghai", 36.8900, 100.1900),
    cn!("格尔木", "Golmud", "青海", "Qinghai", 36.4024, 94.9033),
    cn!("银川", "Yinchuan", "宁夏", "Ningxia", 38.4872, 106.2309),
    cn!("中卫", "Zhongwei", "宁夏", "Ningxia", 37.5002, 105.1968),
    cn!("乌鲁木齐", "Urumqi", "新疆", "Xinjiang", 43.8256, 87.6168),
    cn!("喀什", "Kashgar", "新疆", "Xinjiang", 39.4677, 75.9897),
    cn!("伊犁", "Yili", "新疆", "Xinjiang", 43.9169, 81.3241),
    cn!("阿勒泰", "Altay", "新疆", "Xinjiang", 47.8449, 88.1412),
    cn!("吐鲁番", "Turpan", "新疆", "Xinjiang", 42.9513, 89.1895),
    cn!("拉萨", "Lhasa", "西藏", "Tibet", 29.6500, 91.1000),
    cn!("林芝", "Nyingchi", "西藏", "Tibet", 29.6491, 94.3615),
    cn!("日喀则", "Shigatse", "西藏", "Tibet", 29.2669, 88.8806),
    cn!("阿里", "Ngari", "西藏", "Tibet", 32.5011, 80.1058),
    // --- East & Southeast Asia ---
    world!("东京", "Tokyo", "日本", "Japan", 35.6762, 139.6503),
    world!("横滨", "Yokohama", "日本", "Japan", 35.4437, 139.6380),
    world!("镰仓", "Kamakura", "日本", "Japan", 35.3192, 139.5467),
    world!("箱根", "Hakone", "日本", "Japan", 35.2324, 139.1069),
    world!("富士山", "Mt. Fuji", "日本", "Japan", 35.3606, 138.7274),
    world!("名古屋", "Nagoya", "日本", "Japan", 35.1815, 136.9066),
    world!("京都", "Kyoto", "日本", "Japan", 35.0116, 135.7681),
    world!("大阪", "Osaka", "日本", "Japan", 34.6937, 135.5023),
    world!("奈良", "Nara", "日本", "Japan", 34.6851, 135.8048),
    world!("神户", "Kobe", "日本", "Japan", 34.6901, 135.1955),
    world!("广岛", "Hiroshima", "日本", "Japan", 34.3853, 132.4553),
    world!("福冈", "Fukuoka", "日本", "Japan", 33.5902, 130.4017),
    world!("札幌", "Sapporo", "日本", "Japan", 43.0618, 141.3545),
    world!("函馆", "Hakodate", "日本", "Japan", 41.7687, 140.7288),
    world!("冲绳那霸", "Okinawa", "日本", "Japan", 26.2124, 127.6809),
    world!("首尔", "Seoul", "韩国", "South Korea", 37.5665, 126.9780),
    world!("釜山", "Busan", "韩国", "South Korea", 35.1796, 129.0756),
    world!("济州岛", "Jeju", "韩国", "South Korea", 33.4996, 126.5312),
    world!("新加坡", "Singapore", "新加坡", "Singapore", 1.3521, 103.8198),
    world!("曼谷", "Bangkok", "泰国", "Thailand", 13.7563, 100.5018),
    world!("清迈", "Chiang Mai", "泰国", "Thailand", 18.7883, 98.9853),
    world!("普吉岛", "Phuket", "泰国", "Thailand", 7.8804, 98.3923),
    world!("吉隆坡", "Kuala Lumpur", "马来西亚", "Malaysia", 3.1390, 101.6869),
    world!("槟城", "Penang", "马来西亚", "Malaysia", 5.4164, 100.3327),
    world!("亚庇", "Kota Kinabalu", "马来西亚", "Malaysia", 5.9804, 116.0735),
    world!("河内", "Hanoi", "越南", "Vietnam", 21.0285, 105.8542),
    world!("胡志明市", "Ho Chi Minh City", "越南", "Vietnam", 10.8231, 106.6297),
    world!("岘港", "Da Nang", "越南", "Vietnam", 16.0544, 108.2022),
    world!("巴厘岛", "Bali", "印度尼西亚", "Indonesia", -8.4095, 115.1889),
    world!("雅加达", "Jakarta", "印度尼西亚", "Indonesia", -6.2088, 106.8456),
    world!("马尼拉", "Manila", "菲律宾", "Philippines", 14.5995, 120.9842),
    world!("宿务", "Cebu", "菲律宾", "Philippines", 10.3157, 123.8854),
    world!("加德满都", "Kathmandu", "尼泊尔", "Nepal", 27.7172, 85.3240),
    world!("马尔代夫", "Maldives", "马尔代夫", "Maldives", 4.1755, 73.5093),
    world!("新德里", "New Delhi", "印度", "India", 28.6139, 77.2090),
    world!("孟买", "Mumbai", "印度", "India", 19.0760, 72.8777),
    // --- Middle East & Africa ---
    world!("迪拜", "Dubai", "阿联酋", "UAE", 25.2048, 55.2708),
    world!("阿布扎比", "Abu Dhabi", "阿联酋", "UAE", 24.4539, 54.3773),
    world!("多哈", "Doha", "卡塔尔", "Qatar", 25.2854, 51.5310),
    world!("伊斯坦布尔", "Istanbul", "土耳其", "Turkey", 41.0082, 28.9784),
    world!("卡帕多奇亚", "Cappadocia", "土耳其", "Turkey", 38.6431, 34.8289),
    world!("开罗", "Cairo", "埃及", "Egypt", 30.0444, 31.2357),
    world!("开普敦", "Cape Town", "南非", "South Africa", -33.9249, 18.4241),
    world!("内罗毕", "Nairobi", "肯尼亚", "Kenya", -1.2921, 36.8219),
    // --- Oceania ---
    world!("悉尼", "Sydney", "澳大利亚", "Australia", -33.8688, 151.2093),
    world!("墨尔本", "Melbourne", "澳大利亚", "Australia", -37.8136, 144.9631),
    world!("布里斯班", "Brisbane", "澳大利亚", "Australia", -27.4698, 153.0251),
    world!("珀斯", "Perth", "澳大利亚", "Australia", -31.9505, 115.8605),
    world!("凯恩斯", "Cairns", "澳大利亚", "Australia", -16.9186, 145.7781),
    world!("奥克兰", "Auckland", "新西兰", "New Zealand", -36.8485, 174.7633),
    world!("皇后镇", "Queenstown", "新西兰", "New Zealand", -45.0312, 168.6626),
    world!("基督城", "Christchurch", "新西兰", "New Zealand", -43.5321, 172.6362),
    // --- Europe ---
    world!("伦敦", "London", "英国", "UK", 51.5074, -0.1278),
    world!("爱丁堡", "Edinburgh", "英国", "UK", 55.9533, -3.1883),
    world!("曼彻斯特", "Manchester", "英国", "UK", 53.4808, -2.2426),
    world!("巴黎", "Paris", "法国", "France", 48.8566, 2.3522),
    world!("尼斯", "Nice", "法国", "France", 43.7102, 7.2620),
    world!("里昂", "Lyon", "法国", "France", 45.7640, 4.8357),
    world!("罗马", "Rome", "意大利", "Italy", 41.9028, 12.4964),
    world!("米兰", "Milan", "意大利", "Italy", 45.4642, 9.1900),
    world!("威尼斯", "Venice", "意大利", "Italy", 45.4408, 12.3155),
    world!("佛罗伦萨", "Florence", "意大利", "Italy", 43.7696, 11.2558),
    world!("苏黎世", "Zurich", "瑞士", "Switzerland", 47.3769, 8.5417),
    world!("日内瓦", "Geneva", "瑞士", "Switzerland", 46.2044, 6.1432),
    world!("因特拉肯", "Interlaken", "瑞士", "Switzerland", 46.6863, 7.8632),
    world!("柏林", "Berlin", "德国", "Germany", 52.5200, 13.4050),
    world!("慕尼黑", "Munich", "德国", "Germany", 48.1351, 11.5820),
    world!("法兰克福", "Frankfurt", "德国", "Germany", 50.1109, 8.6821),
    world!("阿姆斯特丹", "Amsterdam", "荷兰", "Netherlands", 52.3676, 4.9041),
    world!("布鲁塞尔", "Brussels", "比利时", "Belgium", 50.8503, 4.3517),
    world!("维也纳", "Vienna", "奥地利", "Austria", 48.2082, 16.3738),
    world!("布拉格", "Prague", "捷克", "Czechia", 50.0755, 14.4378),
    world!("布达佩斯", "Budapest", "匈牙利", "Hungary", 47.4979, 19.0402),
    world!("马德里", "Madrid", "西班牙", "Spain", 40.4168, -3.7038),
    world!("巴塞罗那", "Barcelona", "西班牙", "Spain", 41.3874, 2.1686),
    world!("里斯本", "Lisbon", "葡萄牙", "Portugal", 38.7223, -9.1393),
    world!("雅典", "Athens", "希腊", "Greece", 37.9838, 23.7275),
    world!("圣托里尼", "Santorini", "希腊", "Greece", 36.3932, 25.4615),
    world!("斯德哥尔摩", "Stockholm", "瑞典", "Sweden", 59.3293, 18.0686),
    world!("奥斯陆", "Oslo", "挪威", "Norway", 59.9139, 10.7522),
    world!("哥本哈根", "Copenhagen", "丹麦", "Denmark", 55.6761, 12.5683),
    world!("赫尔辛基", "Helsinki", "芬兰", "Finland", 60.1699, 24.9384),
    world!("雷克雅未克", "Reykjavik", "冰岛", "Iceland", 64.1466, -21.9426),
    world!("莫斯科", "Moscow", "俄罗斯", "Russia", 55.7558, 37.6173),
    world!("圣彼得堡", "St. Petersburg", "俄罗斯", "Russia", 59.9311, 30.3609),
    // --- Americas ---
    world!("纽约", "New York", "美国", "USA", 40.7128, -74.0060),
    world!("洛杉矶", "Los Angeles", "美国", "USA", 34.0522, -118.2437),
    world!("旧金山", "San Francisco", "美国", "USA", 37.7749, -122.4194),
    world!("西雅图", "Seattle", "美国", "USA", 47.6062, -122.3321),
    world!("芝加哥", "Chicago", "美国", "USA", 41.8781, -87.6298),
    world!("波士顿", "Boston", "美国", "USA", 42.3601, -71.0589),
    world!("华盛顿", "Washington, D.C.", "美国", "USA", 38.9072, -77.0369),
    world!("迈阿密", "Miami", "美国", "USA", 25.7617, -80.1918),
    world!("拉斯维加斯", "Las Vegas", "美国", "USA", 36.1699, -115.1398),
    world!("檀香山", "Honolulu", "美国", "USA", 21.3069, -157.8583),
    world!("安克雷奇", "Anchorage", "美国", "USA", 61.2181, -149.9003),
    world!("温哥华", "Vancouver", "加拿大", "Canada", 49.2827, -123.1207),
    world!("多伦多", "Toronto", "加拿大", "Canada", 43.6532, -79.3832),
    world!("蒙特利尔", "Montreal", "加拿大", "Canada", 45.5017, -73.5673),
    world!("班夫", "Banff", "加拿大", "Canada", 51.1784, -115.5708),
    world!("墨西哥城", "Mexico City", "墨西哥", "Mexico", 19.4326, -99.1332),
    world!("坎昆", "Cancun", "墨西哥", "Mexico", 21.1619, -86.8515),
    world!("里约热内卢", "Rio de Janeiro", "巴西", "Brazil", -22.9068, -43.1729),
    world!("圣保罗", "Sao Paulo", "巴西", "Brazil", -23.5505, -46.6333),
    world!("布宜诺斯艾利斯", "Buenos Aires", "阿根廷", "Argentina", -34.6037, -58.3816),
];

fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const R: f64 = 6371.0;
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let a = (d_lat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (d_lon / 2.0).sin().powi(2);
    2.0 * R * a.sqrt().min(1.0).asin()
}

/// Resolve GPS coordinates offline to a bilingual searchable label `"<zh> | <en>"`.
pub fn reverse_geocode(lat: f64, lon: f64) -> Option<String> {
    if !lat.is_finite()
        || !lon.is_finite()
        || !(-90.0..=90.0).contains(&lat)
        || !(-180.0..=180.0).contains(&lon)
        || (lat.abs() < 1e-4 && lon.abs() < 1e-4)
    {
        return None;
    }
    let mut best: Option<(&Place, f64)> = None;
    for p in PLACES {
        // Quick lat prefilter (~3.5 degrees ≈ 390 km)
        if (p.lat - lat).abs() > 3.6 {
            continue;
        }
        let d = haversine_km(lat, lon, p.lat, p.lon);
        if best.is_none_or(|(_, bd)| d < bd) {
            best = Some((p, d));
        }
    }
    let (p, dist) = best?;
    if dist <= CITY_RADIUS_KM {
        let zh = if !p.region_zh.is_empty() {
            format!("{} · {} · {}", p.country_zh, p.region_zh, p.zh)
        } else if p.country_zh == p.zh {
            p.zh.to_string()
        } else {
            format!("{} · {}", p.country_zh, p.zh)
        };
        let en = if !p.region_en.is_empty() {
            format!("{}, {}, {}", p.en, p.region_en, p.country_en)
        } else if p.country_en == p.en {
            p.en.to_string()
        } else {
            format!("{}, {}", p.en, p.country_en)
        };
        return Some(format!("{zh} | {en}"));
    }
    if dist <= REGION_RADIUS_KM {
        let zh = if !p.region_zh.is_empty() {
            format!("{} · {}", p.country_zh, p.region_zh)
        } else {
            p.country_zh.to_string()
        };
        let en = if !p.region_en.is_empty() {
            format!("{}, {}", p.region_en, p.country_en)
        } else {
            p.country_en.to_string()
        };
        return Some(format!("{zh} | {en}"));
    }
    None
}

// ---------------------------------------------------------------------------
// Filename Capture-Time Parser & GPX Track Geotagging
// ---------------------------------------------------------------------------

/// Parse a capture timestamp (Unix seconds) from common camera, phone screenshot, and chat export
/// filenames (e.g. `IMG_20251003_143210.jpg`, `Screenshot_2026-05-12-09-15-03.png`,
/// `mmexport1704067200123.jpg`, `wx_camera_1704067200123.mp4`).
pub fn parse_timestamp_from_filename(file_name: &str) -> Option<i64> {
    use chrono::{Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};

    let stem = std::path::Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name);

    // 1. Check 13-digit (ms) or 10-digit (s) Unix epoch runs in chat exports (`mmexport...`, `wx_camera_...`)
    const MIN_EPOCH: i64 = 946_684_800; // 2000-01-01T00:00:00Z
    const MAX_EPOCH: i64 = 4_102_444_800; // 2100-01-01T00:00:00Z
    let bytes = stem.as_bytes();
    let mut idx = 0;
    while idx < bytes.len() {
        if !bytes[idx].is_ascii_digit() {
            idx += 1;
            continue;
        }
        let start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        let digits = &stem[start..idx];
        if digits.len() == 13 && (digits.starts_with('1') || digits.starts_with('2')) {
            if let Ok(ms) = digits.parse::<i64>() {
                let sec = ms / 1000;
                // Avoid colliding with YYYYMMDDHHMMSS (14 digits, already excluded by len==13)
                if (MIN_EPOCH..=MAX_EPOCH).contains(&sec) {
                    return Some(sec);
                }
            }
        } else if digits.len() == 10 && (digits.starts_with('1') || digits.starts_with('2')) {
            // Exclude YYYYMMDDHH like `2025100314` by checking if first 4 digits look like 2000..2099 with valid MM/DD
            let looks_calendar = digits[..4]
                .parse::<u32>()
                .ok()
                .zip(digits[4..6].parse::<u32>().ok())
                .zip(digits[6..8].parse::<u32>().ok())
                .is_some_and(|((y, m), d)| (2000..=2099).contains(&y) && (1..=12).contains(&m) && (1..=31).contains(&d));
            if !looks_calendar {
                if let Ok(sec) = digits.parse::<i64>() {
                    if (MIN_EPOCH..=MAX_EPOCH).contains(&sec) {
                        return Some(sec);
                    }
                }
            }
        }
    }

    // 2. Scan for calendar pattern: YYYY [sep?] MM [sep?] DD ( [sep] HH [sep?] MM [sep?] SS )?
    let chars: Vec<char> = stem.chars().collect();
    let parse_num = |slice: &[char]| -> Option<u32> {
        if !slice.iter().all(|c| c.is_ascii_digit()) {
            return None;
        }
        slice.iter().collect::<String>().parse::<u32>().ok()
    };
    let is_sep = |c: char| matches!(c, '-' | '_' | '.' | ' ' | 'T' | 't' | ':');

    for i in 0..chars.len() {
        if i > 0 && chars[i - 1].is_ascii_digit() {
            continue;
        }
        if i + 8 > chars.len() {
            break;
        }
        let Some(year) = parse_num(&chars[i..i + 4]) else { continue };
        if !(1970..=2099).contains(&year) {
            continue;
        }
        let mut p = i + 4;
        let has_date_sep = p < chars.len() && matches!(chars[p], '-' | '_' | '.');
        if has_date_sep {
            p += 1;
        }
        if p + 2 > chars.len() {
            continue;
        }
        let Some(month) = parse_num(&chars[p..p + 2]) else { continue };
        p += 2;
        if has_date_sep {
            if p >= chars.len() || !matches!(chars[p], '-' | '_' | '.') {
                continue;
            }
            p += 1;
        }
        if p + 2 > chars.len() {
            continue;
        }
        let Some(day) = parse_num(&chars[p..p + 2]) else { continue };
        p += 2;
        // Must not immediately continue with extra digits unless it's compact HHMMSS (6 digits)
        let Some(date) = NaiveDate::from_ymd_opt(year as i32, month, day) else {
            continue;
        };

        // Optional time component: [sep]? HH [sep]? MM ([sep]? SS)?
        let mut time = NaiveTime::from_hms_opt(12, 0, 0).unwrap();
        let mut q = p;
        if q < chars.len() && is_sep(chars[q]) {
            q += 1;
        }
        if q + 4 <= chars.len() {
            if let Some(hh) = parse_num(&chars[q..q + 2]) {
                let mut r = q + 2;
                let has_time_sep = r < chars.len() && matches!(chars[r], '-' | '_' | '.' | ':');
                if has_time_sep {
                    r += 1;
                }
                if r + 2 <= chars.len() {
                    if let Some(mm) = parse_num(&chars[r..r + 2]) {
                        r += 2;
                        let mut ss = 0u32;
                        let mut s_pos = r;
                        if has_time_sep && s_pos < chars.len() && matches!(chars[s_pos], '-' | '_' | '.' | ':') {
                            s_pos += 1;
                        }
                        if s_pos + 2 <= chars.len() {
                            if let Some(parsed_s) = parse_num(&chars[s_pos..s_pos + 2]) {
                                if parsed_s < 60 && (s_pos + 2 == chars.len() || !chars[s_pos + 2].is_ascii_digit()) {
                                    ss = parsed_s;
                                }
                            }
                        }
                        if let Some(t) = NaiveTime::from_hms_opt(hh, mm, ss) {
                            time = t;
                        }
                    }
                }
            }
        } else if p < chars.len() && chars[p].is_ascii_digit() {
            continue;
        }

        let ndt = NaiveDateTime::new(date, time);
        if let Some(dt) = Local.from_local_datetime(&ndt).earliest().or_else(|| Local.from_local_datetime(&ndt).latest()) {
            return Some(dt.timestamp());
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GpxTrackPoint {
    pub ts: i64,
    pub lat: f64,
    pub lon: f64,
}

fn extract_xml_attr(tag_head: &str, attr: &str) -> Option<f64> {
    for quote in ['"', '\''] {
        let needle = format!("{attr}={quote}");
        if let Some(pos) = tag_head.find(&needle) {
            let after = &tag_head[pos + needle.len()..];
            if let Some(end) = after.find(quote) {
                if let Ok(val) = after[..end].trim().parse::<f64>() {
                    return Some(val);
                }
            }
        }
    }
    None
}

/// Parse timestamped GPS points (`<trkpt>`, `<rtept>`, `<wpt>`) from a GPX 1.0/1.1 XML document,
/// sorted chronologically and filtered for valid WGS-84 bounds.
pub fn parse_gpx_points(xml: &str) -> Vec<GpxTrackPoint> {
    let mut points = Vec::new();
    for tag in ["trkpt", "rtept", "wpt"] {
        let open_pat = format!("<{tag}");
        let close_pat = format!("</{tag}>");
        let mut rest = xml;
        while let Some(start) = rest.find(&open_pat) {
            let after_open = &rest[start + open_pat.len()..];
            let Some(head_end) = after_open.find('>') else { break };
            let head = &after_open[..head_end];
            let is_self_closing = head.trim_end().ends_with('/');
            let body_and_rest = &after_open[head_end + 1..];
            let (body, next_rest) = if is_self_closing {
                ("", body_and_rest)
            } else if let Some(close_idx) = body_and_rest.find(&close_pat) {
                (&body_and_rest[..close_idx], &body_and_rest[close_idx + close_pat.len()..])
            } else {
                break;
            };
            rest = next_rest;

            let (Some(lat), Some(lon)) = (extract_xml_attr(head, "lat"), extract_xml_attr(head, "lon")) else {
                continue;
            };
            if !lat.is_finite()
                || !lon.is_finite()
                || !(-90.0..=90.0).contains(&lat)
                || !(-180.0..=180.0).contains(&lon)
                || (lat.abs() < 0.0001 && lon.abs() < 0.0001)
            {
                continue;
            }
            if let Some(t_open) = body.find("<time>") {
                let after_t = &body[t_open + 6..];
                if let Some(t_close) = after_t.find("</time>") {
                    let iso = after_t[..t_close].trim();
                    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(iso) {
                        points.push(GpxTrackPoint {
                            ts: dt.timestamp(),
                            lat,
                            lon,
                        });
                    }
                }
            }
        }
    }
    points.sort_by_key(|p| p.ts);
    points.dedup_by(|a, b| a.ts == b.ts);
    points
}

/// Interpolate or snap a photo capture timestamp `ts` onto a sorted GPX track within `max_gap_secs`.
pub fn match_timestamp_to_gpx(ts: i64, track: &[GpxTrackPoint], max_gap_secs: i64) -> Option<(f64, f64)> {
    if track.is_empty() || max_gap_secs <= 0 {
        return None;
    }
    let edge_tol = (max_gap_secs / 2).max(60);
    match track.binary_search_by_key(&ts, |p| p.ts) {
        Ok(idx) => Some((track[idx].lat, track[idx].lon)),
        Err(0) => (track[0].ts - ts <= edge_tol).then_some((track[0].lat, track[0].lon)),
        Err(n) if n >= track.len() => {
            let last = &track[track.len() - 1];
            (ts - last.ts <= edge_tol).then_some((last.lat, last.lon))
        }
        Err(idx) => {
            let p0 = &track[idx - 1];
            let p1 = &track[idx];
            let span = p1.ts - p0.ts;
            if span > 0 && span <= max_gap_secs {
                let t = (ts - p0.ts) as f64 / span as f64;
                let lat = p0.lat + (p1.lat - p0.lat) * t;
                // Shortest longitudinal arc across the antimeridian
                let mut dlon = p1.lon - p0.lon;
                if dlon > 180.0 {
                    dlon -= 360.0;
                } else if dlon < -180.0 {
                    dlon += 360.0;
                }
                let mut lon = p0.lon + dlon * t;
                if lon > 180.0 {
                    lon -= 360.0;
                } else if lon < -180.0 {
                    lon += 360.0;
                }
                Some((lat, lon))
            } else if ts - p0.ts <= edge_tol / 2 {
                Some((p0.lat, p0.lon))
            } else if p1.ts - ts <= edge_tol / 2 {
                Some((p1.lat, p1.lon))
            } else {
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_chinese_and_global_cities() {
        let hz = reverse_geocode(30.259, 120.130).unwrap();
        assert!(hz.contains("杭州") && hz.contains("Hangzhou"));

        let kyoto = reverse_geocode(35.011, 135.768).unwrap();
        assert!(kyoto.contains("京都") && kyoto.contains("Kyoto"));

        let bj = reverse_geocode(39.91, 116.40).unwrap();
        assert!(bj.contains("北京") && bj.contains("Beijing"));

        // Middle of the Pacific Ocean & Null Island (0, 0) should return None
        assert_eq!(reverse_geocode(0.0, -150.0), None);
        assert_eq!(reverse_geocode(0.0, 0.0), None);

        // Expanded prefecture-level cities (e.g. Ningde & Fuding)
        let nd = reverse_geocode(26.663, 119.521).unwrap();
        assert!(nd.contains("宁德") && nd.contains("Ningde"), "got {nd}");
        let fd = reverse_geocode(27.292, 119.955).unwrap();
        assert!(fd.contains("福鼎") && fd.contains("Fuding"), "got {fd}");
    }

    #[test]
    fn parses_timestamps_from_common_filenames() {
        assert!(parse_timestamp_from_filename("IMG_20251003_143210.jpg").is_some());
        assert!(parse_timestamp_from_filename("Screenshot_2026-05-12-09-15-03.png").is_some());
        assert_eq!(parse_timestamp_from_filename("mmexport1704067200123.jpg"), Some(1_704_067_200));
        assert_eq!(parse_timestamp_from_filename("DSC00123.ARW"), None);
    }

    #[test]
    fn parses_and_interpolates_gpx_tracks() {
        let gpx = r#"<?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1">
          <trk><trkseg>
            <trkpt lat="30.0000" lon="120.0000"><time>2026-10-03T10:00:00Z</time></trkpt>
            <trkpt lat="30.1000" lon="120.2000"><time>2026-10-03T10:10:00Z</time></trkpt>
          </trkseg></trk>
        </gpx>"#;
        let pts = parse_gpx_points(gpx);
        assert_eq!(pts.len(), 2);
        let mid_ts = pts[0].ts + 300; // halfway (5 min)
        let (lat, lon) = match_timestamp_to_gpx(mid_ts, &pts, 3600).unwrap();
        assert!((lat - 30.05).abs() < 1e-5 && (lon - 120.10).abs() < 1e-5);
        // Far outside tolerance returns None
        assert_eq!(match_timestamp_to_gpx(pts[1].ts + 7200, &pts, 3600), None);
    }
}
