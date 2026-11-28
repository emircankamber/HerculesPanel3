"""
SellerSprite MCP v2 → panelin (v1 biçimli) veri şekli. TEK YER: hangi v2 aracı, hangi parametre, hangi alan.

NEDEN ÇEVİRİ KATMANI: panel, Excel, kontrol listesi, kâr/ön öneri hesapları ve 30 günlük analiz önbelleğindeki
ESKİ kayıtlar v1 alan adlarını (searches, purchases, totalRevenueRatio, unitsRatio, avgRatings …) kullanır.
v2 yanıtı burada v1 adlarına çevrilir → yeni ve eski kayıtlar aynı kodla gösterilir.

GERÇEK v2 ÇAĞRILARIYLA DOĞRULANDI (2026-11-28, US, "samsung water filter" / B071NFVVNG / "magnetic tiles"):
- v1 → v2 eşleşmesi:
    keyword_miner(keywordList)        → keyword_batch_info(keywords)            (tam eşleşme, ≤20 kelime)
    keyword_miner(keyword, minRel.)   → keyword_related_list(seedKeyword, relevancy{min}, page{size})
    competitor_lookup                 → asin_list (keyword+matchType | categoryId | asins)
    product_node (yedek kategori)     → category_search(keyword)  — kategori ADINDA arar, zayıf yedek
    market_research_statistics        → category_report_detail (LAST_30_DAYS)
    market_brand_concentration        → category_top_list(dimension=brand)
    market_price/listing_date_dist.   → category_trend(metrics=[price, shelfTime])
    market_product_demand_trend       → category_report_detail(LAST_24_MONTHS).summary.returnRatio (iade)
    keyword_research_trends           → keyword_trend(metrics=[searchVolume, purchaseVolume])
    traffic_keyword                   → keyword_asin_list
    aba_research_weekly/monthly       → keyword_aba_list(dateType=WEEK|MONTH) — ÇAPA ZORUNLU (aşağıda)
    aba_research_trend                → keyword_aba_trend(metrics=[abaSearchVolume], dateRange)
- Alan adları: searchVolume (v1 searches), purchaseVolume (purchases), ppcBid (related_list'te bid YOK; batch_info'da
  bid var, ikisi de phrase PPC), relevancy 0-100, departments [{code,label}].
- asin_list: varyantlar AYRI satır gelir → `bestSellingVariant=true` (parent başına çok satan temsilci).
  monthlySales parent'ın aylık satışı (v1 units), monthlyRevenue (revenue), reviewCount (v1 ratings),
  availableDate artık "yyyy-MM-dd" METİN (v1 ms) → `available_ms`. matchType EXACT (v1 3) / PHRASE (v1 1).
- asin_detail'in categoryId'si yalnızca kök ("appliances") — kategori yolu için asin_list(asins=[…]).nodeIdPath.
- category_*: categoryId = TAM nodeIdPath (kısa düğüm kimliği sessizce boş döner).
- Oranlar: revenueShare/salesShare/productShare 0-1; avgProfit ve returnRatio YÜZDE sayısı (64.06 = %64.06).
- keyword_aba_list: keyword / includeKeywords / asins olmadan QUERY_ANCHOR_REQUIRED (kota düşmez) → Trendler'de
  "İçermeli" kelimesi ZORUNLU. departments İSTEĞİ hâlâ Amazon takma adı ("toys-and-games"; görünen ad 0 sonuç).
  top3Brands, bid, w4/w12RankGrowthRate v2'de YOK; top3Asins[{clickShare, conversionShare}].
"""
import asyncio
from datetime import date, datetime, timezone

from mcp_client import call_tool, SellerSpriteError

# keyword_related_list — yalnızca kullandığımız alanlar (topAsins/trends yanıtı ~240 KB yapıyordu)
KW_FIELDS = ["keyword", "searchVolume", "purchaseVolume", "purchaseRate", "clicks", "impressions", "ppcBid",
             "bidMin", "bidMax", "relevancy", "avgPrice", "avgRating", "avgReviewCount", "competition",
             "wordCount", "monopolyClickRate", "supplyDemandRatio", "spr", "titleDensity", "cvsShareRate",
             "searchRank", "searchesGrowth", "yearlyGrowthRate", "amazonChoice", "departments", "adProducts"]
PRODUCT_FIELDS = ["asin", "title", "brand", "price", "averagePrice", "bsr", "rating", "reviewCount", "monthlySales",
                  "monthlyRevenue", "amzUnit", "amzSales", "fulfillment", "availableDate", "nodeIdPath",
                  "nodeLabelPath", "parent", "variations", "imageUrl"]


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


# ---------------------------------------------------------------------------
# Keyword
# ---------------------------------------------------------------------------
def kw_row(it: dict) -> dict:
    """keyword_batch_info / keyword_related_list satırı → v1 keyword_miner adlarıyla (orijinal alanlar da kalır)."""
    row = {k: v for k, v in it.items() if k not in ("topAsins", "trends", "keywordCn", "keywordJp")}
    row["searches"] = it.get("searchVolume")
    row["purchases"] = it.get("purchaseVolume")
    row["bid"] = it.get("bid") if _num(it.get("bid")) is not None else it.get("ppcBid")
    return row


async def keyword_exact(keyword: str, marketplace: str) -> list[dict]:
    """Ana keyword'ün KENDİ verisi (tam eşleşme). Kayıtsız keyword → boş liste."""
    raw = await call_tool("keyword_batch_info", {"marketplace": marketplace, "keywords": [keyword]})
    return [kw_row(it) for it in raw.get("items") or []
            if isinstance(it, dict) and it.get("resultStatus", "success") == "success"]


async def keyword_related(seed: str, marketplace: str, min_relevancy: int | None, size: int) -> list[dict]:
    """İlgili keyword'ler, arama hacmine göre azalan (v1 keyword_miner(keyword, minRelevancy, order=searches))."""
    raw = await call_tool("keyword_related_list", {
        "marketplace": marketplace, "seedKeyword": seed,
        "relevancy": {"min": min_relevancy} if min_relevancy else None,
        "page": {"size": max(1, min(int(size), 100))}, "orderField": "searches", "desc": True,
        "includeFields": KW_FIELDS,
    })
    return [kw_row(it) for it in raw.get("items") or [] if isinstance(it, dict)]


def _month_label(s) -> str | None:
    s = str(s or "")
    return f"{s[:4]}-{s[5:7]}" if len(s) >= 7 and s[4] in "-." else (f"{s[:4]}-{s[4:6]}" if len(s) == 6 and s.isdigit() else None)


async def keyword_volume_trend(keyword: str, marketplace: str, last_n: int = 12) -> list[dict]:
    """Keyword'ün KENDİ aylık arama hacmi (v1 keyword_research_trends) → [{month: "yyyy-MM", search_volume,
    purchases}] eskiden yeniye, son last_n ay. Kayıtsız keyword'de v2 hata verir → boş liste (analiz düşmez)."""
    try:
        raw = await call_tool("keyword_trend", {"marketplace": marketplace, "keyword": keyword,
                                                "metrics": ["searchVolume", "purchaseVolume"]})
    except SellerSpriteError as e:
        print(f"[ss_v2] keyword_trend boş: {e}", flush=True)
        return []
    series = raw.get("series") or {}
    by_month: dict[str, dict] = {}
    for key, out in (("searchVolume", "search_volume"), ("purchaseVolume", "purchases")):
        for p in series.get(key) or []:
            m = _month_label(p.get("date")) if isinstance(p, dict) else None
            if m:
                by_month.setdefault(m, {"month": m, "search_volume": None, "purchases": None})[out] = p.get("value")
    rows = [by_month[m] for m in sorted(by_month)]
    while rows and rows[0]["search_volume"] is None:   # kayıt öncesi aylar null gelir
        rows.pop(0)
    return rows[-last_n:]


async def traffic_keywords(asin: str, marketplace: str, size: int) -> tuple[list[dict], int | None]:
    """Reverse ASIN (v1 traffic_keyword) → v1 adlı satırlar + toplam trafik keyword sayısı."""
    raw = await call_tool("keyword_asin_list", {
        "marketplace": marketplace, "asins": [asin], "orderField": "searches", "orderDesc": True,
        "page": {"size": max(1, min(int(size), 100))},
    })
    rows = []
    for it in raw.get("items") or []:
        if not isinstance(it, dict):
            continue
        bid = it.get("bid")
        types = it.get("trafficWordTypes") or []
        rows.append({
            "keyword": it.get("keyword"), "searches": it.get("searchVolume"), "purchases": it.get("purchases"),
            "purchaseRate": it.get("purchaseRate"), "clicks": it.get("clicks"), "impressions": it.get("impressions"),
            "bid": bid.get("value") if isinstance(bid, dict) else _num(bid),
            "bidMin": bid.get("min") if isinstance(bid, dict) else None,
            "bidMax": bid.get("max") if isinstance(bid, dict) else None,
            "products": it.get("products"), "supplyDemandRatio": it.get("supplyDemandRatio"),
            "monopolyClickRate": it.get("monopolyClickRate"), "spr": it.get("spr"),
            "trafficPercentage": it.get("trafficShare"),      # 0-1 (v1 ile aynı birim)
            "trafficWordTypes": types,
            "organic_rank": it.get("bestRank"), "ad_rank": it.get("bestAdRank"),
            "is_organic": "ORGANIC" in types, "is_ad": "ADS" in types, "is_amazon_choice": "AMAZON_CHOICE" in types,
        })
    total = ((raw.get("summary") or {}).get("keywordCount"))
    return rows, total


# ---------------------------------------------------------------------------
# Ürün (asin_list)
# ---------------------------------------------------------------------------
def product_row(it: dict) -> dict:
    return {
        "asin": it.get("asin"), "brand": it.get("brand"), "title": it.get("title"),
        "price": it.get("price") if _num(it.get("price")) is not None else it.get("averagePrice"),
        "units": it.get("monthlySales"), "revenue": it.get("monthlyRevenue"),
        "bsr": it.get("bsr"), "rating": it.get("rating"), "ratings": it.get("reviewCount"),
        "fulfillment": it.get("fulfillment"), "availableDate": it.get("availableDate"),
        "nodeIdPath": it.get("nodeIdPath"), "nodeLabelPath": it.get("nodeLabelPath"),
        "parent": it.get("parent"), "imageUrl": it.get("imageUrl"),
    }


async def products(marketplace: str, *, keyword: str | None = None, match_type: str | None = None,
                   category: str | None = None, asins: list[str] | None = None, size: int = 20) -> list[dict]:
    """asin_list → v1 competitor_lookup biçimli ürünler (satış adedine göre azalan)."""
    raw = await call_tool("asin_list", {
        "marketplace": marketplace, "keyword": keyword, "matchType": match_type if keyword else None,
        "categoryId": category, "asins": asins,
        "bestSellingVariant": None if asins else True,   # asins verilince sunucu yok sayar
        "page": {"size": max(1, min(int(size), 100))}, "orderField": "total_units", "desc": True,
        "includeFields": PRODUCT_FIELDS,
    })
    return [product_row(it) for it in raw.get("items") or [] if isinstance(it, dict)]


def available_ms(v) -> float | None:
    """availableDate: v2 "yyyy-MM-dd" metni, eski kayıtlarda (v1) epoch ms → ms."""
    if _num(v) is not None:
        return float(v)
    try:
        d = datetime.strptime(str(v)[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        return d.timestamp() * 1000
    except (TypeError, ValueError):
        return None


async def category_candidates(keyword: str, marketplace: str) -> list[dict]:
    """YEDEK kategori adayları (v1 product_node): category_search kategori ADINDA arar → [{nodeIdPath,
    nodeLabelPath, products}]."""
    raw = await call_tool("category_search", {"marketplace": marketplace, "keyword": keyword, "page": {"size": 50}})
    out = []
    for it in raw.get("items") or []:
        if isinstance(it, dict) and it.get("categoryId"):
            out.append({"nodeIdPath": it.get("categoryId"), "nodeLabelPath": it.get("name"),
                        "products": it.get("productCount") or 0})
    return out


# ---------------------------------------------------------------------------
# Pazar (kategori) — v1 market_* yerine
# ---------------------------------------------------------------------------
def _shelf_date(v):
    s = str(v or "").split(",")[0].strip()
    return s if s and s != "--" else None


def market_stats(rep: dict) -> dict:
    """category_report_detail (LAST_30_DAYS) → v1 market_research_statistics adları (+ orijinal alanlar)."""
    rep = {k: v for k, v in (rep or {}).items() if k != "billing"}
    sample = _num(rep.get("sampleProducts")) or _num(rep.get("shelfDateProducts"))
    new_count = _num(rep.get("newCount"))
    return {**rep,
            "avgRatings": rep.get("avgReviews"),          # ürün başına ort. değerlendirme sayısı
            "newProducts": new_count,
            "newProductProportion": (new_count / sample) if new_count is not None and sample else None,
            "firstShelfDate": _shelf_date(rep.get("firstShelfDate")),
            "lastShelfDate": _shelf_date(rep.get("lastShelfDate")),
            "avgUnits": rep.get("avgSales"), "totalUnits": rep.get("totalSales"),
            "products": rep.get("productCount")}


def brand_items(top: dict) -> list[dict]:
    """category_top_list(brand) → v1 market_brand_concentration: brand + totalRevenueRatio (0-1)."""
    return [{**it, "totalRevenueRatio": it.get("revenueShare"), "totalUnitsRatio": it.get("salesShare")}
            for it in (top or {}).get("items") or [] if isinstance(it, dict)]


def _bucket_label(label) -> str:
    s = str(label or "")
    return s[:-2] + "+" if s.endswith("以上") and s[:-2].replace(".", "").isdigit() else s   # "100以上" → "100+"


def dist_items(trend: dict, metric: str) -> list[dict]:
    """category_trend kovası → v1 dağılım: label + unitsRatio (satış payı, 0-1). shelfTime etiketleri Çince kalır
    (panel LAUNCH_LABEL_TR ile çevirir)."""
    for m in (trend or {}).get("metrics") or []:
        if isinstance(m, dict) and m.get("metric") == metric:
            return [{**b, "label": _bucket_label(b.get("label")) if metric == "price" else b.get("label"),
                     "unitsRatio": b.get("salesShare"), "productsRatio": b.get("productShare")}
                    for b in m.get("buckets") or [] if isinstance(b, dict)]
    return []


async def _optional(coro, what: str):
    try:
        return await coro
    except SellerSpriteError as e:   # tek bir pazar bölümü boş kalır, analiz düşmez
        print(f"[ss_v2] {what} boş: {e}", flush=True)
        return {}


async def market(node_id_path: str, marketplace: str) -> dict:
    """Kategori pazar verisi — 4 çağrı (v1: 5). Dönüş: market_stats, brand_items, price_items, launch_items,
    return_rate (0-1 ya da None)."""
    rep, top, trend, rep24 = await asyncio.gather(
        _optional(call_tool("category_report_detail", {"marketplace": marketplace, "categoryId": node_id_path,
                                                       "topN": 10, "newReleaseNum": 12, "language": "EN"}), "rapor"),
        _optional(call_tool("category_top_list", {"marketplace": marketplace, "categoryId": node_id_path,
                                                  "dimension": "brand", "topN": 10}), "marka"),
        _optional(call_tool("category_trend", {"marketplace": marketplace, "categoryId": node_id_path,
                                               "metrics": ["price", "shelfTime"]}), "dağılım"),
        _optional(call_tool("category_report_detail", {"marketplace": marketplace, "categoryId": node_id_path,
                                                       "dataRange": "LAST_24_MONTHS", "language": "EN"}), "24 ay"),
    )
    summary = (rep24 or {}).get("summary") or {}
    rr = _num(summary.get("returnRatio"))
    if rr is None:
        rr = _num(summary.get("avgReturnRatio"))
    return {"market_stats": market_stats(rep) if rep else {}, "brand_items": brand_items(top),
            "price_items": dist_items(trend, "price"), "launch_items": dist_items(trend, "shelfTime"),
            "return_rate": rr / 100 if rr is not None else None}


# ---------------------------------------------------------------------------
# Trendler (ABA)
# ---------------------------------------------------------------------------
def aba_history_range(months_back: int = 40, today: date | None = None) -> dict:
    """Ay başına sabitlenmiş tarih aralığı (önbellek anahtarı gün içinde değişmesin)."""
    t = today or datetime.now(timezone.utc).date()
    idx = t.year * 12 + (t.month - 1) - months_back
    return {"startDate": f"{idx // 12:04d}-{idx % 12 + 1:02d}-01", "endDate": f"{t.year:04d}-{t.month:02d}-01"}
