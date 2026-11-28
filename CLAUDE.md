# CLAUDE.md — PL Pazar Paneli (SellerSprite MCP Panel)

Bu dosyayı Claude Code her oturumda otomatik okur. Buradaki bilgiler **gerçek
MCP çağrılarıyla test edilerek** bulundu — çoğu tahminle yazılsaydı yanlış
çıkardı (bkz. "Test metodolojisi" — aynı hatayı tekrarlama).

## Mimari (tek cümle)

Vanilla HTML/JS/CSS frontend + tek dosyalık FastAPI backend (`api/index.py`),
Vercel serverless'te çalışıyor, Neon Postgres (paylaşımlı/kalıcı veri),
SellerSprite MCP'ye backend'in kendi `mcp_client.py`'si üzerinden (Claude
aracı olmadan, doğrudan `mcp` Python SDK ile) bağlanıyor.

```
index.html/app.js  →  api/index.py (FastAPI)  →  mcp_client.py  →  SellerSprite MCP
                              ↓
                       database.py → Postgres (Neon) / SQLite (yerel)
```

## KRİTİK: SellerSprite MCP v2'nin gerçek davranışı (tahmin ETME, burada yazılı)

**2026-11-28'de v1'den v2'ye geçildi** (v1 2026-12-08'de kapandı). Tüm v2 bilgisi gerçek `tools/list` + gerçek
çağrılarla doğrulandı; ayrıntılı eşleşme ve alan çevirisi TEK YERDE: `api/ss_v2.py` docstring'i.

### 1. Bağlantı
- Adres `SELLERSPRITE_MCP_URL` (yoksa `https://mcp.sellersprite.com/v2/mcp`), anahtar `SELLERSPRITE_SECRET_KEY` —
  URL'de DEĞİL, `secret-key` HTTP başlığında (`mcp_client.mcp_session`). Değişkene eski tam v1 URL'si
  (`…?secret-key=XXX`) yapıştırılmışsa anahtar URL'den ayıklanır.
- **Araç adları ALT ÇİZGİLİ** (`asin_list`, `keyword_related_list` …; 31 araç). Göç rehberindeki noktalı yazım
  ("keyword.related_list") sunucudaki ad DEĞİL — yalnızca `external.call` noktalı. Yeni araç eklerken `tools/list`'e bak.
- TÜM v2 araçları DÜZ parametre alır (v1'deki `{"request": …}` sarmalı YOK). Yanıt `structuredContent` (dict) +
  `billing {chargedUnits, remainingUnits}`; hata `isError` + `error {code, message}` → `SellerSpriteError` (kota düşmez).
- `returnFields` yok; kırpma `includeFields` ile (keyword_related_list'te `topAsins/trends` yanıtı ~240 KB yapıyordu).
- Trademark araçları v2'de YOK; panelde marka (trademark) sorgusu kullanan özellik yok (`ip_trademark_risk` elle girilen sayı).

### 2. v1 → v2 (panelin kullandıkları)
keyword_miner(keywordList) → `keyword_batch_info` · keyword_miner(keyword) → `keyword_related_list` ·
competitor_lookup → `asin_list` · product_node → `category_search` (zayıf yedek, kategori ADINDA arar) ·
market_research_statistics → `category_report_detail` · market_brand_concentration → `category_top_list(brand)` ·
market_price/listing_date → `category_trend([price, shelfTime])` · market_product_demand_trend (iade) →
`category_report_detail(LAST_24_MONTHS).summary.returnRatio` · keyword_research_trends → `keyword_trend` ·
traffic_keyword → `keyword_asin_list` · aba_research_weekly/monthly → `keyword_aba_list` · aba_research_trend →
`keyword_aba_trend`.

### 3. Panel v1 ALAN ADLARIYLA çalışır — çeviri `ss_v2.py`'de
Panel, Excel, kontrol listesi, skorlama ve 30 günlük önbellekteki eski kayıtlar v1 adlarını kullanır (searches,
purchases, bid, totalRevenueRatio, label+unitsRatio, avgRatings, newProductProportion, units/revenue/ratings …).
v2 yanıtı `ss_v2` içinde bu adlara çevrilir → yeni alan kullanacaksan önce orada eşle. Önemli farklar:
- searchVolume→searches, purchaseVolume→purchases; related_list'te `bid` yok → `ppcBid`.
- `keyword` geniş (related_list) vs tam (batch_info) ayrımı v1'deki `keyword`/`keywordList` ile aynı mantık.
- asin_list varyantları AYRI satır döndürür → `bestSellingVariant=true`. availableDate artık "yyyy-MM-dd" METİN
  (v1 ms) → `ss_v2.available_ms`. monthlySales/monthlyRevenue/reviewCount → units/revenue/ratings.
- asin_detail'in categoryId'si yalnızca kök ("appliances") → ASIN'in kategori yolu `asin_list(asins=[…]).nodeIdPath`.
- category_* araçlarına TAM nodeIdPath ver (kısa düğüm kimliği sessizce boş döner).
- revenueShare/salesShare 0-1; avgProfit ve returnRatio YÜZDE sayısı (64.06 = %64.06, /100 ile orana).
- shelfTime etiketleri Çince ("3年以上") — `app.js::LAUNCH_LABEL_TR`; fiyat kovası "100以上" → "100+".

### 4. Kategori bulma: TAHMİN ETME, gerçek rakip verisini kullan
**Birincil:** `asin_list(keyword, matchType=EXACT, size=10, total_units desc)` → satan ürünlerin en sık nodeIdPath'i
(`resolve_category_from_competitors`); boşsa `matchType=PHRASE`; ikisi de boşsa `category_search` yedeği.
(Hata geçmişi: metin eşleştirme "mini magnetic tiles"ı Tools&Home'a, "samsung water filter"ı yanlış altkategoriye koyuyordu.)

### 5. Top Rakipler tablosu — başlık eşleşmesiyle ÇEKME
Başlık eşleşmesi orijinal üreticiyi dışlar ("SAMSUNG Genuine Filter for Refrigerator HAF-QIN/EXP" başlığında "water"
yok). Ayrı çağrı: `asin_list(categoryId=nodeIdPath, size=20, total_units desc, bestSellingVariant)`.

### 6. Trendler (keyword_aba_list) — v2'de KELİME ZORUNLU
keyword / includeKeywords / asins olmadan `QUERY_ANCHOR_REQUIRED` (kategori ya da sayısal filtre çapa sayılmaz) →
"İçermeli" alanı zorunlu (sunucu 422, panel uyarır; virgülle birden fazla = OR). v2 listesinde top3Brands, bid,
w4/w12RankGrowthRate YOK (kartta "—"/"n/a"); teklif sonuçlara `keyword_batch_info`'dan eklenir (`_attach_bids`,
"Maks. bid" filtresi en sonda, geniş havuzla).

### 6b. Yanıt metninin BAŞINDA duyuru olabilir — `mcp_client.parse_tool_text`
v1 döneminde (2026-11) yanıtların önüne Çince duyuru eklenmişti; v2 `structuredContent` kullandığından metin
ayrıştırması yalnızca yedek yol. Yine de yeni bir ayrıştırma yazma, `parse_tool_text` kullan.

### 7. Paket sürümleri — `requirements.txt` SABİT (==), aralık YAZMA
`mcp==1.2.0`'da Streamable HTTP transport (`streamable_http.py`) YOK (1.8.0'dan itibaren var) — `mcp` en az 1.9.4.
**Vercel her deploy'da paketleri sıfırdan kurar.** Eskiden `mcp>=1.9.4,<2.0.0` ve `pydantic>=2.10.1,<3.0.0` aralık
olarak yazılıydı; pydantic 2.14.0 çıkınca `mcp 1.12.4` import anında çöktü (`ImportError: eval_type_backport`),
uygulama hiç başlamadı ve TÜM uçlar açıklamasız 500 döndü (giriş bile yapılamadı) — kodda hiçbir değişiklik
yokken, bir sonraki deploy'la. Artık `mcp==1.12.4`, `pydantic==2.13.5`, `pydantic-settings`, `sse-starlette`
sabit. Yükseltirken temiz ortamda (`uv venv` + `uv pip install -r requirements.txt`) uygulamayı import edip test et.
- Açılışta veritabanı hazırlanamazsa (yanlış DATABASE_URL, Neon erişilemez) uygulama artık ÇÖKMEZ:
  `index._ensure_db` hatayı saklar, her /api isteğinde yeniden dener, başarısızsa okunabilir JSON 503 döner.

### 8. "Keyword Conversion Rate" — SellerSprite'ın web arayüzündeki rakamı
BİREBİR ÇEKEMİYORUZ. O sayfa muhtemelen ABA 3-tık dönüşüm payı metodolojisi
kullanıyor, ham `purchases/clicks`'ten farklı. Bunun yerine **kendi
hesapladığımız CVR**'yi kullanıyoruz: `click_cvr = purchases/clicks`,
`ACOS = bid/(click_cvr × avgPrice)` (bkz. `scoring.py::calc_keyword_ad_metrics`).
Panelde her yerde **"(hesaplanan)"** etiketiyle gösteriliyor — SellerSprite'ın
resmi sayısıyla karıştırılmasın diye. Bu bilinçli bir tasarım kararı, "bozuk"
değil. Değiştirmek istersen `aba_research_weekly/monthly/trend` tool'larını
gerçek bir keyword'le test et (henüz denenmedi).

## Vercel serverless'e özgü tuzaklar

- **`api/index.py`'nin en başında `sys.path.insert(0, ...)` şart** — Vercel'in
  Python runtime'ı `api/` klasörünü otomatik olarak import yoluna eklemiyor,
  kardeş modül importları (`database.py`, `mcp_client.py` vb.) bunsuz patlar.
- **`SELLERSPRITE_SECRET_KEY` okuması İSTEK ANINDA yapılmalı, import anında
  değil** — env var eksikse `os.environ["X"]` import anında çalışırsa TÜM
  uygulama (health check dahil) çöker. `mcp_client.py::_get_mcp_url()` bunu
  lazy yapıyor.
- **Env var değeri hem ham key hem eski tam v1 URL'si olabilir** — `_get_secret_key()` URL'deki `secret-key`
  parametresini ayıklar; anahtar her zaman `secret-key` başlığıyla gider, adres `SELLERSPRITE_MCP_URL`'den.
- **Postgres bağlantı env adı değişken** — Neon/Vercel entegrasyonu
  `DATABASE_URL`, `POSTGRES_URL`, ya da kullanıcının seçtiği herhangi bir
  "Custom Prefix" olabilir. `db_adapter.py::_discover_database_url()` önce
  bilinen isimleri dener, sonra TÜM env var'ları tarayıp `postgres://` ile
  başlayan ilk değeri kullanır.
- **Neon'un bağlantı URL'i `channel_binding` gibi asyncpg'nin anlamadığı
  parametreler içerir** — `_clean_pg_url()` bunları temizliyor, `sslmode`
  hariç.
- **Şema migrasyonu elle yapılmalı** — `CREATE TABLE IF NOT EXISTS` var olan
  tabloyu DEĞİŞTİRMEZ. Canlı veritabanı eski şemayla kurulmuşsa (örn.
  `market_decision`'a sonradan `user_id` eklendi), yeni kod eksik sütunu
  sorgulayınca çöker. `database.py::_add_column_if_missing()` +
  `_migrate_schema()` bunu `init_db()` içinde otomatik halleder — yeni bir
  sütun eklersen buraya da ekle.
- **ŞEMA SÜRÜMÜ — her şema/migrasyon değişikliğinde `database.SCHEMA_VERSION`'ı ARTIR.** Açılışta
  `init_db()` yalnızca TEK sorgu çalıştırır (`schema_version` tablosu); sürüm güncelse ve `OWNER_EMAILS`
  özeti (sha256) değişmediyse hiçbir CREATE/ALTER/UPDATE/tohum çalışmaz. Değilse tüm migrasyonlar
  (`_SCHEMAS` + `forum.SCHEMAS` + `_migrate_schema` + sertifika tohumu) TEK bağlantıda
  (`db_adapter.single_connection()`) çalışır ve sürüm yazılır. Yeni tablo, sütun, indeks, veri düzeltmesi
  ya da tohum ekleyip sürümü artırmazsan canlı veritabanında migrasyon HİÇ çalışmaz. Sonuç: veritabanına
  elle yapılan bir değişikliği (ör. kalıcı owner'ın rolünü DB'de düşürmek) artık bir sonraki açılış
  "düzeltmez" — sürüm artınca ya da OWNER_EMAILS değişince düzeltilir (yetki zaten sunucuda e-postadan owner).
- **Dosya adı başlıkları (Content-Disposition) latin-1 ile kodlanır** — Türkçe keyword'ü
  doğrudan `filename="..."` içine yazmak ş/ğ/ı'da `UnicodeEncodeError` → 500 veriyordu (tüm Excel
  export'ları). Dosya döndüren HER uçta `index.py::_content_disposition()` kullan: ASCII yedek
  (ş→s, ğ→g, ı→i, İ→I, ç→c, ö→o, ü→u, kalan ASCII dışı → _) + RFC 5987 `filename*=UTF-8''...`.
  Frontend `downloadBlob` adı istemcide kurar ve Türkçe harfleri korur. (Test notu: Chromium
  `C` yerelinde ASCII dışı indirme adlarını "download"a çevirir — Playwright'ı `LC_ALL=C.UTF-8` ile çalıştır.)
- **Excel'de formül enjeksiyonu** — openpyxl "=" ile başlayan HER metni formül yazar. Tüm Excel
  üreticileri sonunda `excel_export._neutralize_user_formulas(wb, kasıtlı_formüller)` çağırır:
  kasıtlı olmayan formüller metne (`data_type='s'`) çevrilir, "=,+,-,@" ile başlayan metinlere
  `quotePrefix` verilir. Yeni bir Excel üreticisi eklersen bunu ÇAĞIR; kasıtlı formülleri
  (Kâr Analizi gibi) `allowed` kümesine ekle. Raporlar sayfası artık CSV değil `POST /api/export/reports`.
- **Yakalanmayan hatalar düz metin döner, JSON değil** — Vercel'in runtime'ı
  FastAPI'yi atlayıp kendi "Internal Server Error" sayfasını gösteriyor,
  frontend bunu JSON sanıp parse edince anlaşılmaz hata veriyor.
  `index.py`'deki `@app.exception_handler(Exception)` bunu her zaman JSON'a
  çeviriyor — silme, hiçbir backend hatası artık düz metin dönmemeli.

## Veri politikası (kasıtlı kararlar)

- **30 günlük analiz önbelleği** (kullanıcı isteği; önce "hep canlı", sonra 72 saatti): `/api/analyze` ve
  `/api/analyze-asin`, aynı anahtar (keyword / `ASIN:B0..`) + pazar + istek parametreleri (`_req`: keyword modunda
  top_relevancy, keyword_list_size, category_override_node_id; ASIN'de keyword_list_size) son `db.CACHE_TTL_SECONDS`
  (30 gün) içinde çekildiyse MCP'ye GİTMEZ, `keyword_analysis` kaydını döner (`source="cache"`, `cache_age_seconds`,
  `cache_ttl_seconds`, `first_fetched_at`). Süre İLK çekimden sayılır (önbellekten dönüş kaydı yenilemez); panel bu anı
  "İlk rapor tarihi" olarak gösterir (canlıda da `first_fetched_at` = şimdi). `force_refresh=true` (panelde "Yeni veri
  çek") her zaman canlı çeker ve kaydı yeniler (ekip için yeni ilk rapor tarihi). Önbellek PAYLAŞIMLI (başka kullanıcının çektiği veri de döner) ama
  **kişiye özel kısım yeniden hesaplanır**: payload `_assess_inputs` (avg_price, gross_margin, acos_detail,
  top_brand_share, strong_new_brands, return_rate) taşır, `index._initial_assessment` bu kişinin eşikleri + analiz öncesi
  maliyetiyle `profit_inputs` ve `pre_assessment`'ı üretir (canlı yol da aynı fonksiyonu kullanır). Sorgu Geçmiş'e
  yine yazılır. `_` ile başlayan alanlar yanıtta dönmez. `PAYLOAD_VERSION` artık ETKİN: payload biçimi değişirse artır.
  **Hata geçmişi (canlıda "önceden aranmış ama canlı çekiyor"):** (1) önbellekten ÖNCEKİ v3 kayıtlar sayılmıyordu →
  artık `CACHE_MIN_PAYLOAD_VERSION`=3: `_req` yoksa varsayılan parametreler, `_assess_inputs` yoksa
  `index._assess_inputs_from_payload` payload'dan kurar; (2) anahtar harf/boşluk duyarlıydı → `get_cached`
  `LOWER(keyword)` ile en yeni kaydı alır, `/api/analyze` keyword'deki fazla boşlukları sadeleştirir.
- **Trendler 72 saatte KALDI** (`index.TREND_CACHE_TTL`, analizlerden ayrı — ABA listeleri haftalık değişir): `mcp_cache` tablosu (anahtar = tool + parametrelerin sha256'sı, ham yanıt). `aba_research_*`
  sayfaları ve keyword hacim geçmişi (`aba_research_trend`, keyword küçük harfle) buradan; yalnızca başarılı yanıt
  saklanır. `force_refresh` ("Canlı veriyle tara") atlar ve yeniler. Yanıtta `source` (live|cache|mixed),
  `cache_age_seconds`, `scan.mcp_calls` (GERÇEK çağrı — hata verenler dahil, çağrıdan önce sayılır) / `cached_calls`.
- **Kararlar ve Geçmiş kullanıcıya özel** — `market_decision` ve
  `user_query_log` tabloları `user_id` ile izole. Ham SellerSprite verisi
  (`keyword_analysis`) paylaşımlı kalabilirdi ama artık önbellek okunmadığı
  için bu ayrımın önemi kalmadı.
- **İSTİSNA — Ekip Aktivitesi (yalnızca owner, Ekip Yönetimi → Aktivite):** `GET /api/team/activity` (`require_owner`;
  admin/member 403; `team_id` filtresi) ŞU AN en az bir ekipte olan kullanıcıların `user_query_log` ve `market_decision` kayıtlarını
  kişi/tarih/karar/keyword filtresi ve kişi başına özetle döner (özet varsayılan TÜM ZAMANLAR;
  since/until verilirse özet de listeler de yalnızca o aralık). SALT OKUNUR: bu
  bölüm için yazma ucu yok; karar/geçmiş silme uçları zaten yalnızca isteği yapanın KENDİ
  `user_id`'siyle çalışır. Kararın "ön öneri"si = aynı kişinin aynı keyword/pazar için karar anına
  kadarki son sorgusunun verdict'i. Panelde kayda tıklamak `runAnalysis` ile analiz başlatır (30 gün önbellek kuralıyla)
  (ASIN kayıtlarındaki `ASIN:` öneki ayıklanır). Giriş ekranı metni bunu kullanıcıya söylüyor.
- **Giriş sistemi "ilk kullanıcı kaydolunca kilitlenir"** — hiç kullanıcı
  yokken `auth_required=false`, panel açık. İlk `/api/auth/register`'dan
  sonra herkes (kendisi dahil) giriş yapmak zorunda. `require_auth()`
  dependency'si bunu kontrol ediyor — yeni bir endpoint eklersen bunu
  UNUTMA, MCP kotası yakan ya da veri yazan her endpoint'e ekle (bir
  denetimde 21 endpoint'in korumasız kaldığı bulunmuştu).

## Test metodolojisi — MCP'ye canlı erişimin yoksa böyle test et

Bu proje boyunca en pahalı hatalar **gerçek MCP yanıt şeklini görmeden
tahminle kod yazmaktan** çıktı (alan adları, sarmalama, liste/dict farkı hep
yanlış tahmin edildi, sonra gerçek çağrıyla düzeltildi). İki yol var:

1. **Gerçek MCP erişimin varsa** (Claude Code'a SellerSprite MCP bağlıysa):
   yeni bir tool/alan kullanmadan önce gerçek bir çağrı yap, `data` şeklini
   gözünle gör, sonra kodu yaz. Asla şemadan/isimden tahmin yürütme.

2. **Erişimin yoksa:** `mcp_client.py`'nin `ClientSession`'ını taklit eden
   bir stub yaz (bu konuşma boyunca hep bu kalıp kullanıldı):
   ```python
   class ClientSession:
       def __init__(self, *a, **k): pass
       async def __aenter__(self): return self
       async def __aexit__(self, *a): pass
       async def initialize(self): pass
       async def call_tool(self, name, args):
           # bu dosyadaki gerçek alan adlarıyla sahte yanıt üret
           ...
   ```
   `PYTHONPATH` ile gerçek `mcp` paketinin önüne koy, `SELLERSPRITE_SECRET_KEY=test`
   ile çalıştır. FastAPI `TestClient` ile uçtan uca test et — sadece syntax
   kontrolü YETERSİZ, gerçek değerleri elle hesaplayıp karşılaştır.

3. **Her önbellek/veri şekli değişikliğinde**: eğer bir alan formatı
   değişiyorsa, canlı veritabanında o alanın ESKİ halde kayıtlı olabileceğini
   unutma (bkz. şema migrasyonu tuzağı yukarıda).

## Bilinen eksikler / yarım kalan işler

- **Hercules v2.1/v3 modülleri backend'de var, frontend'i YOK:**
  `signal_engine.py` (Market/Demand/Truth/Risk/Proof, Opportunity Score, Blue
  Ocean rozeti), `bayesian.py` (öğrenme döngüsü), `portfolio.py` (QIPO,
  CP-SAT ile bütçe optimizasyonu — `ortools` gerektirir, Vercel deploy
  boyutu yüzünden `requirements.txt`'ten opsiyonel bırakıldı),
  `supplier_scoring.py`, `launch_control.py` (Discovery/Supplier
  Score/Creative Pipeline/Launch Control). API endpoint'leri çalışır durumda
  ve test edilmiş ama panelde hiçbir arayüzleri yok.
- **`signal_engine.py`'deki Demand/Truth sinyal ağırlıkları VARSAYIM** —
  orijinal Hercules dokümanı bu ikisi için iç ağırlık vermiyordu (Market ve
  Risk'inki net). Kodda `# VARSAYIM` yorumlarıyla işaretli, kalibrasyon
  gerektirir.
- **Discovery Engine'in Keepa/Google Trends filtreleri yok** — yalnızca
  `keyword_related_list` ile tarama yapıyor, sahte fırsat eleme adımı eksik.
- **Kar analizindeki "Güçlü Yeni Marka" proxy'si küçük örneklemli** — top 10-20
  rakibin `availableDate`'ine bakıyor, pazarın TAMAMINI taramıyor.

## Geliştirme akışı önerisi

- `api/` altındaki her dosya bağımsız import edilebilir olmalı (Vercel tek
  dosyalık `api/index.py` giriş noktası bekliyor, kardeş dosyalar `sys.path`
  hilesiyle bulunuyor — yukarı bakın).
- Yerelde çalıştırmak için: `cd api && uvicorn index:app --reload` (SQLite
  fallback otomatik devreye girer, `DATABASE_URL` yoksa).
- Deploy: GitHub'a push → Vercel otomatik build eder (`vercel.json`'daki
  rewrite kuralı `/api/*`'ı `api/index.py`'a yönlendiriyor).
- Yeni bir SellerSprite tool'u eklerken sırayla: (1) gerçek çağrıyla şemayı
  doğrula (`tools/list` + gerçek çağrı), (2) `ss_v2.py`'ye v1 adlarına çeviriyle
  ekle, (3) stub ile uçtan uca test et, (4) gerçek deploy sonrası kullanıcıdan
  ekran görüntüsü/log iste, tahmin etme.


## Trendler & Fırsatlar — gerçek MCP kaynağı (v2: keyword_aba_list; v1: aba_research_weekly/monthly)

`/api/discovery/trending` endpoint'i v2'de `keyword_aba_list(dateType=WEEK|MONTH)` kullanıyor (çapa = "İçermeli"
kelimesi ZORUNLU, bkz. madde 6; sayfalama `page{cursor,size}`). Aşağıdaki alan notları v1 döneminden; v2'de
`top3AsinDtoList` → `top3Asins[{clickShare, conversionShare}]`, `clickShareRate` yok (top3 clickShare toplanır),
`top3Brands`/`bid`/`w4|w12RankGrowthRate` yok. `searchModel`
parametresi (1-6) pazar tipini seçiyor: 1=Popüler, 2=Anormal Hareketli,
3=Sürekli Büyüyen, **4=Hızlı Yükselen** (Stitch tasarımındaki "Breakout
Nişler" kartının gerçek karşılığı), 5=Potansiyel, 6=Uzun Kuyruk.

Gerçek alan adları: `data.items` (dict içinde liste, keyword_miner gibi),
her item'da `searches` (arama HACMİ — hacim için tek doğru alan),
`searchRankGrowthRate` (0-1 oran; arama SIRALAMASININ yükselme oranı, hacim
büyümesi DEĞİL — ör. 0.909 ≈ 11. sıradan 1. sıraya çıkış; panelde "Sıralama
İvmesi" olarak etiketleniyor, asla "hacim büyümesi" deme),
`w4RankGrowthRate`/`w12RankGrowthRate` (aynı sıralama ivmesinin 4/12 haftalık
karşılaştırması),
`top3Brands`, `top3AsinDtoList` (görsel URL + CTR/CVR ile).

**Oran birimleri (gerçek MCP verisiyle doğrulandı):** `purchaseRate`,
`top3AsinDtoList[].clickRate` ve `top3AsinDtoList[].conversionRate` (backend'de
`purchase_rate`, `click_rate`, `conversion_rate`) HER ZAMAN 0-1 oran. Kanıt:
`purchaseRate = purchases / searches` (17881 / 2518485 = 0.0071 = %0.71).
Frontend'de büyüklüğe bakan tahmin mantığı YOK — daima ×100 ile yüzdeye
çevrilir (`app.js::fmtRate`). Küçük değerler (%0.71 gibi) doğrudur, "yanlış
birim" sanıp düzeltmeye çalışma.

**Kategori yasağı & filtreler (gerçek MCP çağrılarıyla doğrulandı — `api/trends.py`):**
- `departments` İSTEK parametresi görünen adı DEĞİL Amazon arama takma adını ister ("Toys & Games" → 0 sonuç,
  "toys-and-games" → çalışır); yanıttaki `departments` ise görünen ad. Takma adlar pazara göre değişir (UK'de
  "toys") → yalnızca US listesi (`trends.US_DEPARTMENTS`, 22 kategori) doğrulandı; UK/CA'da kategori filtresi
  taranan sayfalarda panelde (görünen adla) uygulanır (`category_mode="panel"`).
- `includeKeywords`/`excludeKeywords` çalışır. `minSearches`/`maxSearches`, `maxWordCount`, `minConversionRate`,
  `maxMonopolyClickRate` SESSİZCE YOK SAYILIR → tüm sayısal filtreler sunucuda (`trends.passes_filters`). Eski
  "Min. arama hacmi" filtresi bu yüzden hiç çalışmıyordu. Sayfa başına en fazla 40 kayıt; yasak/filtre sonrası
  sonuç azalırsa sonraki sayfa çekilir (en fazla `MAX_SCAN_PAGES`=5 MCP çağrısı). `order` parametresi de etkisiz.
- `clickShareRate`/`cvsShareRate` = ilk 3 ASIN'in clickRate/conversionRate TOPLAMI (0-1).
- **Yasak:** `banned_categories` (name_key = küçük harfli görünen ad). `POST/DELETE /api/trends/banned-categories`
  yalnızca owner (admin/member 403); `GET /api/trends/categories` herkese liste + `can_manage`. Keyword'ün
  kategorilerinden HERHANGİ BİRİ yasaklıysa SUNUCUDA atılır (kategorisiz keyword etkilenmez); yasaklı kategori
  filtre olarak istenirse 403. Panel owner'a kart etiketlerinde yasakla düğmesi gösterir.
- **Kelime yasağı** (`banned_keywords`, v13; `POST/DELETE /api/trends/banned-words`, yalnızca owner): keyword METNİNDE tam
  kelime/ifade olarak geçen (harf duyarsız, sondaki -s/-es dahil, başka kelimenin parçası değil: "halloween" →
  "halloween costumes" ✓, "halloweentown" ✗) satırlar kategorisinden bağımsız SUNUCUDA atılır (`trends.word_ban_hit`;
  panelde aynı kural `app.js::trdWordBanned`). **Hata geçmişi:** kelime yasağı yokken "Yasaklı Kategoriler" kutusuna
  "Halloween" yazılabiliyordu → hiçbir kategoriyle eşleşmediği için HİÇ uygulanmıyordu. v13 migrasyonu
  (`_split_banned_words_once`, bir kez) bilinen kategori olmayan ve `mcp_cache`'teki Trend yanıtlarında kategori olarak
  görülmemiş kayıtları kelime yasağına taşıdı. Panel formunda tür seçimi (Kategori / Kelime) var.

**Periyot & kart grafiği (v2 `keyword_aba_trend` — gerçek çağrıyla doğrulandı):** keyword, marketplace,
`granularity="MONTH"`, `metrics=["abaSearchVolume"]`, `dateRange` (~40 ay, ay başına sabit — verilmezse yalnızca 1 yıl);
yanıt `series.abaSearchVolume[{date:"yyyy-MM-01", value}]` (`trends.parse_history` v1 biçimini de okur). Her sonuç kartına `volume_history` (son 37 ay,
`trends.parse_history`) eklenir — keyword başına +1 MCP çağrısı (önbellek anahtarı araç adını içerir; v1 kayıtları karışmaz) (`HISTORY_CONCURRENCY`=6 eşzamanlı; biri hata verirse
yalnızca o kartın grafiği boş). Periyot `granularity`: weekly | monthly (SellerSprite'ın listesi) | 3m/6m/9m/12m/36m →
aylık listeden aday havuzu (`max(size, min(2×size, 40))`), her adayın `period_change` = son ayın hacmi ÷ N ay önceki
ayın hacmi − 1 (`trends.period_change`; uçlardan biri yoksa None, sonda) ile sıralanıp `size`'a kesilir. Bu GERÇEK arama
HACMİ değişimidir (sıralama ivmesiyle karıştırma). Panel kartta son 12 ayı (12 ayda 13, 3 yılda 37) çizer.

**Kullanılmayan (bilerek):** `google_trend` tool'u da var (Amazon dışı,
Google arama trendini veriyor) ama henüz backend'e bağlanmadı —
"Mevsimsellik Riski" kartı için kullanılabilir, ihtiyaç olursa test edilip
eklenmeli. **TikTok/sosyal medya viral katsayısı için hiçbir gerçek MCP
kaynağı YOK** — Stitch tasarımındaki "Viral Dönüşüm Katsayısı" kartı bu
yüzden backend'e hiç bağlanmamalı, sahte veri olur.


## Roller & Eğitim / Görevler (owner / admin / member)

- **Rol kaynağı:** `users.role` sütunu (`_migrate_schema` içinde `_add_column_if_missing`
  ile eklenir — canlı Postgres'te users tablosu zaten vardı). Owner **atanabilir** bir
  roldür, birden fazla owner olabilir; yetki her istekte bu sütundan okunur
  (`database.py::get_user_role`). Migrasyon idempotent: boş/geçersiz rol → member;
  yalnızca HİÇ owner yoksa en küçük id'li kullanıcı owner yapılır (mevcut owner'lara
  dokunmaz). Hiç kullanıcı yokken ilk kayıt olan owner olur.
- **Yetki SUNUCUDA:** `index.py` → `require_user` (gerçek hesap şart; auth kapalıyken
  401), `require_staff` (owner/admin), `require_owner`. Arayüzde gizlemek yalnızca kolaylık.
  - Member yalnızca kendisine atanan dersleri görür (bkz. "Eğitim ataması" — tüm ekipler / ekiplerinden biri /
    kişisel; ekip dışı hiçbirini) ve yalnızca KENDİ tamamlamasını değiştirir:
    `/api/training/lessons/{id}/complete` gövdesinde user_id YOK, oturumdan alınır;
    atanmamış derse 404.
  - Rolleri yalnızca owner'lar değiştirir (`/api/users/{id}/role`: owner|admin|member;
    başka bir owner'ı ve kendini düşürebilir). **Kilitlenme koruması:** son kalan owner
    düşürülemez → 409 (`set_user_role` → `LastOwnerError`; koşul UPDATE içinde de var ve
    sonrasında 0 owner kalırsa değişiklik geri alınır).
- **Kalıcı owner (`OWNER_EMAILS`):** Vercel ortam değişkeni, virgülle ayrılmış e-postalar
  (küçük harfe çevrilip boşlukları temizlenir; istek anında okunur — `database.permanent_owner_emails`).
  E-postaları KODA YAZMA (repo herkese açık). Listedekiler `_migrate_schema`'da owner yapılır, bu
  e-postayla yeni kayıt doğrudan owner olur, `get_user_role` onları DB'deki değerden bağımsız owner
  sayar. Kimse (kendileri dahil) düşüremez → 409 (`PermanentOwnerError`); `/api/users` `permanent`
  bayrağı döner, rol ekranında seçim kilitli + "kalıcı owner" etiketi. Değişken yoksa hiçbir şey değişmez.
- **Video linkleri:** yalnızca https. YouTube ID'si sunucuda (`youtube_video_id`) ve
  istemcide (`YT_ID_RE`) 11 karakter `[A-Za-z0-9_-]` olarak doğrulanır, yalnızca bilinen
  YouTube host'larında; gömme `youtube-nocookie.com/embed/{id}`. Diğer linkler yeni sekmede
  (`rel="noopener noreferrer"`).
- Tablolar: `training_lessons`, `training_assignments`, `training_completions`
  (`completed_at` zaman damgası), `training_notes`. Ders silinince atama/tamamlama/notlar da silinir.
- **Kazanım notu** (`training_notes`, kişi × ders tek kayıt, düz metin ≤4000): kişi derste "neler öğrendim" yazar —
  `PUT /api/training/lessons/{id}/note {note}`, user_id oturumdan, atanmamış derse 404, boş not = sil. Kişi kendi notunu
  `my_lessons[].my_note` ile görür; owner/admin `GET /api/training/progress` → `notes` (ekip filtresiyle) — panelde
  "Kazanım Notları" bölümü + matriste çerçeveli hücre. Kart üzerinde "Owner/admin bu notu görebilir" yazar.

## Eğitim tamamlama koşulları — video izleme takibi + kazanım notu (`api/watch.py`)

- **Kural (kullanıcı isteği, TÜM derslerde):** "Tamamladım" yalnızca (1) YouTube dersinde videonun en az %80'i
  (`watch.WATCH_MIN_RATIO`) izlendiyse ve (2) KAYITLI kazanım notu en az 100 karakterse (`TRAINING_NOTE_MIN_CHARS`;
  boşluklar tekilleştirilerek sayılır — `watch.normalized_len`, panelde aynı) açılır. SUNUCUDA denetlenir
  (`/complete` completed=true → 409 + eksikler); geri almak serbest. Panel koşulları `requirements`'tan alır,
  kaydedilmemiş notu "Tamamladım"da önce kaydeder. YouTube dışı bağlantılar takip EDİLEMEZ → yalnızca not şartı.
  Önceden tamamlanmış dersler tamamlanmış kalır (geriye dönük uygulanmaz).
- **Takip:** panel YouTube IFrame API ile (`app.js::embedYouTube`, `host` youtube-nocookie) oynarken ve sekme
  görünürken her saniye konumu okur; ardışık iki okuma arası ilerleme (≤ 2× hız + pay) aralık olur, ileri sarma
  sayılmaz; oynatma başında ve duraklatmada konum hemen alınır. Aralıklar ~10 sn'de bir
  `POST /api/training/lessons/{id}/watch {duration, segments}` (kendi kaydı, atanmış YouTube dersi; değilse 404/409).
  Sunucu `watch.apply_beat`: birleştirir (tekrar izleme iki kez sayılmaz), **zaman kuralı** yeni sayılan süre ≤
  `MAX_SPEED`(2)×geçen gerçek zaman (+5 sn; geçen süre en çok `MAX_GAP`=60 sn sayılır) — 2× izleyen tam sayılır,
  daha hızlısı/sahtesi kırpılır. İlk bildirilen süre sabitlenir. Tablo `training_watch` (v10; `DOUBLE PRECISION`
  — Postgres REAL float4 zaman damgasında hassasiyet kaybeder). İlerleme matrisi `watch` oranlarını gösterir.
- **Sınır:** tarayıcı araçlarıyla sahte bildirim gönderen biri yine de videonun en az yarı süresi kadar beklemek
  zorunda; videoyu açıp başka iş yapanı ayırt edemeyiz. API yüklenemezse (engelleyici) video düz iframe ile açılır,
  takip edilmez → tamamlama açılmaz (panel uyarır).

## Video içi sorular (`api/quiz.py` + `/api/training/lessons/{id}/questions/{qid}/answer`)

- **Kullanıcı isteği:** dersi ekleyen (owner/admin) YouTube dersinde istediği saniyeye çoktan seçmeli soru koyar
  (2–4 şık, tek doğru, isteğe bağlı açıklama; ders başına ≤20). Ders formunda "Video içi sorular" (dk:sn). Sorular
  `LessonIn.questions` ile ders kaydıyla birlikte gider: **None = dokunma** (eski istemci), `[]` = hepsini sil.
  YouTube olmayan derse soru → 422; video YouTube olmaktan çıkarsa sorular silinir.
- Tablolar `training_questions` (at_sec, options_json, correct) + `training_answers` (kişi × soru: attempts, wrong_json,
  first_correct, solved_at) — v12. `db.replace_questions` kümeyi eşitler: aynı id güncellenir; **şıklar ya da doğru
  şık değişirse o sorunun cevapları sıfırlanır** (yalnızca metin/zaman/açıklama değişirse korunur); listede olmayan
  soru cevaplarıyla silinir. Ders silinince sorular/cevaplar, hesap silinince cevaplar (`USER_ID_TABLES`) silinir.
- **Doğru şık SUNUCUDA kalır:** izleyiciye (`my_lessons[].questions`) doğru şık ve açıklama yalnızca kişi soruyu
  ÇÖZDÜKTEN sonra gider (`quiz.viewer_view`); owner/admin `all_lessons[].questions`'ta görür. Cevap ucu yalnızca
  kendi kaydı + atanmış ders (404); doğruyu bulana kadar denenir (kullanıcı isteği), aynı yanlış şık iki kez sayılmaz,
  çözülmüş soruda kayıt değişmez. **Tamamlama şartı DEĞİL** (kullanıcı isteği).
- Panel (`app.js::embedYouTube`): oynarken 250 ms'de bir konum okunur; çözülmemiş ve anı gelmiş İLK soru (ileri
  sarılarak geçilmiş olsa da) videoyu durdurur, tam ekrandan çıkarır, videonun üstünü örter (oynatma engellenir) ve
  altında kart açar: yanlış şık kırmızı (devre dışı), doğru şık yeşil + açıklama + "Devam et". Çözülmüş soru tekrar
  sorulmaz. YouTube API yüklenemezse sorular gösterilemez (uyarı). İlerleme matrisinde ipucu: cevaplanan / ilk
  denemede doğru (`/api/training/progress` → `quiz`, `lessons[].question_count`).

## Çoklu ekip, Ekip Yönetimi & kalıcı hesap silme (yalnızca owner)

- **Model:** `teams` (ad, created_at) + `team_members` (team_id, user_id, added_at). Bir kişi birden fazla ekipte
  olabilir; HİÇBİR ekipte olmayan = **ekip dışı** (paneli normal kullanır: analiz, karar, kendi geçmişi/listeleri;
  ekip özelliklerinde görünmez). Roller (owner/admin/member) GENEL, ekibe bağlı değil.
- **Migrasyon (bir kez):** `schema_flags.teams_seeded` işareti ÖNCE yazılır (eşzamanlı sunucusuz örneklerde tek
  kurulum; ekipler sonradan silinse de yeniden kurulmaz), "Genel" oluşturulur, mevcut TÜM kullanıcılar eklenir.
  Önceki tekli `users.in_team` sütunu varsa dönüştürülür (1/NULL → Genel, 0 → ekip dışı); sütun kaldı ama artık
  OKUNMAZ/YAZILMAZ. `_ensure_staff_in_team()` migrasyon her çalıştığında (şema sürümü artınca ya da
  `OWNER_EMAILS` değişince — bkz. "Şema sürümü") ekipsiz owner/admin/`OWNER_EMAILS`'i varsayılan
  (en eski) ekibe ekler. Yeni kayıt ekip dışı başlar; owner olarak kaydolan (ilk kullanıcı / `OWNER_EMAILS`)
  varsayılan ekibe girer (hiç ekip yoksa "Genel" oluşturulur).
- **Hiyerarşi (iki seviye):** `teams.parent_id` (`_add_column_if_missing`; NULL = ana ekip; mevcut ekipler ana ekip
  kaldı, üyelik değişmedi). Alt ekibin altına ekip açılamaz (409); birden fazla ana ekip olabilir. **Kalıtım
  hesaplanır, satır yazılmaz:** `team_members` yalnızca DOĞRUDAN üyelik; alt ekip üyesi ana ekibin de üyesi sayılır
  (`db._effective`, `list_users().team_ids` = etkin, `direct_team_ids` = doğrudan). `team_member_ids(ana)` = doğrudan +
  tüm alt ekiplerin üyeleri, `team_member_ids(alt)` = yalnızca kendisi → Aktivite, ilerleme, Yetenek Haritası
  filtreleri buradan. Ana ekibe atanan ders alt ekip üyelerine de görünür (`_LESSON_VISIBLE_SQL` `mt.parent_id`),
  alt ekibe atanan yalnızca o alt ekibe. `DELETE /api/users/{id}/teams/{team}`: ana ekipten çıkarma o ana ekibin TÜM
  alt ekiplerinden de çıkarır (`removed` döner; panel onayda alt ekipleri listeler); `POST …/teams/{team}` ekler.
  (`POST /api/users/{id}/teams {team_ids}` doğrudan kümeyi eşitler, zincirleme çıkarma yapmaz.) Taşıma
  `PUT /api/teams/{id} {parent_id}` (gönderilirse; null = ana ekip yap): alt ekipleri olan ana ekip taşınamaz, hedef
  ana ekip olmalı, kendi altına olmaz (409; koşul UPDATE'te de). Alt ekipleri olan ana ekip silinemez (409). Ad
  benzersizliği aynı düzeyde (kardeşler arasında). Etiket `"Ana › Alt"` (`list_teams().label`, filtre/seçim listeleri
  `_team_opts`). Davet alt ekip için de üretilir; davetle kaydolan o alt ekibe (dolayısıyla ana ekibe) katılır.
  Owner/admin koruması etkin üyelikle: yalnızca alt ekipteki admin ana ekipten çıkarılamaz (409).
- **Ekip yalnızca şunları kapsar** (filtre SUNUCUDA, `db.team_member_ids(team_id=None)` = en az bir ekipte olanlar):
  Aktivite (arama/karar/özet; `team_id` filtresi, varsayılan tüm ekipler; tüm ekiplerden çıkarılanınki görünmez,
  geri eklenince kayıtlar silinmediği için geri gelir), eğitim, owner/admin'in BAŞKALARININ kontrol listelerini
  görmesi (sahibi hiçbir ekipte değilse 404; kişi kendi listesini her zaman görür).
- **Rol kuralları:** owner/admin yalnızca en az bir ekipte olana (`TeamRuleError` → 409); owner/admin (ve kalıcı owner)
  SON ekibinden çıkarılamaz → 409. Koşullar UPDATE'lerde de var (`EXISTS team_members`) + sonradan denetim/geri alma.
- **Ekip Yönetimi sayfası** (menü "Ekip Yönetimi", yalnızca owner; admin/member tüm uçlarda 403):
  - Ekipler: `GET/POST /api/teams`, `PUT/DELETE /api/teams/{id}`. Ad boşluklardan temizlenir, ≤60, büyük/küçük harf
    duyarsız benzersiz (422). Silme kullanıcı ve verilerine DOKUNMAZ; yalnızca üyelikler, `training_lesson_teams`
    ve ekibin davetleri silinir. Bir owner/admin'in TEK ekibiyse 409 (`delete_blockers`). Yalnızca o ekibe atanmış
    dersler `exclusive_lessons` olarak döner → onay penceresinde uyarı.
  - Üyeler: `POST /api/users/{id}/teams {team_ids}` kümeyi eşitler (boş = ekip dışı). Rol değişikliği (`/role`) bu
    sekmeye taşındı (Eğitim sayfasında artık yok). "Ekip dışı" filtresi en yeniden eskiye; son 7 günde kaydolana "yeni".
  - Davetler: `POST /api/invites {team_id, multi_use, days=7 (1–90)}` düz kodu YALNIZCA bir kez döner; sunucuda
    `sha256` (`team_invites.code_hash`). `GET /api/invites` aktifleri (iptal/süre/kullanım hakkı), `POST
    /api/invites/{id}/revoke`. Kayıt: `POST /api/auth/register {invite}` → `redeem_invite` tek `UPDATE … RETURNING`
    ile kullanımı artırır (tek kullanımlık iki kez kullanılamaz; `db_adapter.execute_fetch` COMMIT eder — `fetch_all`
    etmez). Geçersiz/süresi dolmuş/iptal davet kaydı ENGELLEMEZ → ekip dışı (`invite.status="invalid"`). Davet hesap
    oluşturulduktan SONRA harcanır. Panel `?invite=` kodunu sessionStorage'a alıp adres çubuğundan siler.
  - Aktivite: eski "Ekip Aktivitesi" (`GET /api/team/activity`) + `team_id` filtresi; özet ekip adlarıyla.
    Listeler SUNUCUDAN SAYFALI (`q_page`/`d_page`, `TEAM_PAGE_SIZE`=50; `totals` ve özet tüm filtrelenmiş kümeden,
    aralık dışı sayfa son sayfaya çekilir). Ön öneri yalnızca o sayfadaki kararlar için hesaplanır.
  - Yetenek Haritası: bkz. "Ad Soyad, Profil & Yetkinlik Formu".
  - Owner menü rozeti: `/api/auth/status.new_outsiders_7d` (son 7 günde kaydolan ekip dışı; owner değilse null).
- **Eğitim ataması** `training_lessons.assign_mode` = `all` (tüm ekipler) | `teams` (`training_lesson_teams`,
  DİNAMİK: ekibe sonradan katılan görür, çıkan görmez) | `users` (`training_assignments`). Eski istemci
  `assign_all` gönderirse mod ondan türetilir. Ekip dışı hiçbir ders görmez/tamamlayamaz; tamamlama kayıtları
  üyelik değişince SİLİNMEZ. İlerleme `GET /api/training/progress?team_id=` (atananlar dinamik hesaplanır).
- **Kalıcı silme:** `POST /api/users/{id}/delete {confirm_email}` (onay e-postası tutmazsa 422; kendi hesabı,
  kalıcı owner, son owner → 409). `db.delete_user_completely`: oturumlar, eşikler, geçmiş, kararlar, kendi kontrol
  listeleri (madde + olaylarıyla), eğitim tamamlama/atamaları, ekip üyelikleri, yetkinlik formu ve hesap SİLİNİR;
  yer tutucu YOK.
  Başkalarının kayıtlarındaki referanslar silinmez, NULL'lanır (`EMAIL_REF_COLUMNS`, `ID_REF_COLUMNS` — eklediği
  dersler, oluşturduğu davetler — ve `checklist_events.details_json`) → panelde "—". **Kişi e-postası/id'si yazan
  yeni bir sütun eklersen `EMAIL_REF_COLUMNS` / `ID_REF_COLUMNS` / `USER_ID_TABLES`'a da ekle.** Aynı e-posta sonra
  yeni (ekip dışı, member) hesap olarak kaydolabilir.

## Ekip Performansı (menü "Ekip Performansı", yalnızca owner — `api/team_perf.py` + `GET /api/team/performance`)

- `require_owner` (admin/member 403), SALT OKUNUR, MCP YOK. Parametreler: `since`/`until` (istemcinin yerel gün sınırları,
  ≤366 gün, aksi 422), `team_id`, `tz` (dakika, `-getTimezoneOffset()`; gün/saat kovaları için). Kişiler = Aktivite ile aynı:
  ŞU AN en az bir ekipte olanlar (`team_member_ids`). Ham kayıtlar `db.team_performance_raw`, hesap SAF `team_perf.build`.
- **Yalnızca gerçek kayıtlar:** analiz (`user_query_log`), karar (`market_decision`), kontrol listesi, eğitim tamamlama,
  forum başlık/cevap/çözüm. Tasarımdaki görev/departman/hedef %/günlük rapor/"Ekip skoru" verisi sistemde YOK → eklenmedi;
  kompozit performans puanı da YOK (ağırlıklar keyfi olurdu). Her sayı önceki EŞİT uzunluktaki dönemle karşılaştırılır.
- Tanımlar: **Dönüşüm** = dönemde analiz edilen tekil (kişi × ürün anahtarı × pazar) içinde `until`'den önce karar
  verilmiş olanların payı (anahtar `team_perf.product_key` = `_analysis_key` + küçük harf). **Öneriyle uyum** = dönem
  kararlarının, aynı kişinin karar anına kadarki son sorgusunun ön önerisiyle aynı olma oranı. **Ürün hattı** (iç içe):
  analiz → karar → son kararı Uygun → kontrol listesi açılan → onaylanan (kilitli). **Eğitim** tüm zamanlar, atananlar
  `/api/training/progress` ile aynı dinamik kural; gecikmiş = tamamlanmamış + `due_date` bugünden (yerel) önce.
  **Durum:** İlgi gerekiyor (gecikmiş ders | `QUIET_DAYS`=14+ gündür hiç etkinlik | `STALE_LIST_DAYS`=7+ gündür
  güncellenmeyen açık liste) > Aktif (dönemde etkinlik) > Sessiz. Son etkinlik = tüm tablolardaki en son an.
- Panel (`app.js::loadPerf`, `tp-` sınıfları styles.css'te): KPI'lar, günlük hareket (Chart.js), ürün hattı, haftalık
  ritim ısı haritası (gün × saat), karar karışımı, Spot ışığı, İlgi gerekiyor, sıralanabilir kişi tablosu (sparkline) ve
  kişi yan paneli (son kayıtlar `/api/team/activity?user_id=`; kayda tıklamak `runAnalysis`, 30 gün önbellek kuralı).

## Trello aktarımı (`api/trello.py` + `api/png_chart.py` + `/api/trello/*`, yalnızca owner — TEK YÖNLÜ: panel → Trello)

- **Ortam değişkenleri (istek anında):** `TRELLO_API_KEY`, `TRELLO_TOKEN` (trello.com/power-ups/admin → entegrasyon →
  **Trello Auth** → API key + "Token" bağlantısı; OAuth 2.0 bölümü KULLANILMAZ). Yoksa entegrasyon kapalı; panel kurulum
  adımlarını gösterir. Kimlik bilgisi URL'ye DEĞİL `Authorization: OAuth oauth_consumer_key=…, oauth_token=…` başlığına.
  Kartlar token sahibinin adına açılır.
- **Ayar** `app_settings.trello` (Ekip Performansı → "Trello"): pano, özet listesi, kişi listesi (isteğe bağlı), `auto`
  (her sabah; eski kayıtlarda `auto_weekly` okunur), `monthly`, `custom_fields`, otomatik aktarım ekibi, saat dilimi,
  `members` {panel kullanıcı id → Trello üye id}. `PUT /api/trello/settings` pano/listeleri/üyeleri Trello'dan çekip
  SUNUCUDA doğrular (başka panonun listesi/üyesi 422). `GET /api/trello/boards/{id}/members` = pano üyeleri + ekipteki
  kişiler + ada göre öneri (`trello.suggest_members`: aksansız, harf duyarsız TAM eşleşme, yalnızca tek aday).
- **Veri:** `_perf_data` (panelle AYNI hesap) + `db.activity_detail` (KİM NE YAPTI: keyword'ler + ön öneri, kararlar,
  başlatılan/onaylanan kontrol listeleri, tamamlanan dersler, forum başlık/cevapları — `trello.activity_lines`, aynı öğe ×N,
  kategori başına ≤12). Kullanıcı metni `trello.md()` ile Markdown'dan kaçırılır. Uydurma puan/hedef YOK.
- **Özet kartı** (haftalık `perf:week:<pazartesi>:<ekip>` / aylık `perf:month:<ay başı>:<ekip>` / elle `perf:<since>:<until>:<ekip>`):
  kapak = `trello.team_dashboard` (KPI kutuları + önceki döneme göre ▲▼, son 30 gün yığılmış çubuk, kişi bazında etkinlik,
  karar dağılımı, ürün hattı); açıklama = özet, **Öne çıkanlar** (`trello.highlights` — gerçek sayılar, eşitlikte "+N kişi"),
  ilgi gerekiyor, kişi satırları, kim ne yaptı; etiket "Ekip özeti" (+ "Aylık rapor"); **"Aksiyon listesi"** kontrol listesi
  (`trello.action_items`, yalnızca EKSİK madde eklenir — Trello'da işaretlenenler korunur).
- **Kişi kartı** (`person:<id>`, kişi başına TEK kalıcı): kapak = `trello.person_dashboard`; durum etiketi Aktif (yeşil) /
  Sessiz (sarı) / İlgi gerekiyor (kırmızı) — `sync_labels` yalnızca BİZİM etiketlerimizi değiştirir, elle eklenen kalır;
  sayısal özel alanlar (Analiz, Karar, Aktif gün — kartın yüzünde; yalnızca DEĞİŞEN değer yazılır, `meta.cf`); eşleşen
  Trello üyesi karta atanır (`ensure_member`; eşleşme değişirse eskisi çıkarılır, diğer üyelere dokunulmaz) → günlük
  yorumlar ona Trello bildirimi olarak gider.
- **Görseller — MODERN çizim `api/dash_render.py`** (Pillow + Inter): gerçek kenar yumuşatmalı yazı (Inter TTF'leri
  `api/fonts/`, SIL OFL lisansı `Inter-LICENSE.txt`), yuvarlak kartlar, hap rozetler, üstü yuvarlak çubuklar; 1000 birimlik
  düzen `SS`=3 kat çizilip `OUT`=2× (2000 px) çıktıya küçültülür → pürüzsüz ve Retina'da net. `vercel.json` →
  `functions["api/index.py"].includeFiles = "api/fonts/**"` (yazı tipi dosyaları sunucuya paketlensin — KALDIRMA).
  `pillow==11.3.0` sabit. Çizim `asyncio.to_thread` ile ayrı iş parçacığında (~0,4 sn/kişi; ağ istekleri beklemesin).
  **Yedek:** Pillow ya da yazı tipi yüklenemezse `trello._modern()` None → eski bit eşlem çizim `png_chart.py` (saf Python,
  5×7 piksel yazı tipi) — aktarım görsel yüzünden asla durmaz. Yeni görsel ek olarak yüklenip kapak yapılır, öncekisi
  silinir (`meta.cover`). Görseli değiştirince örnek veriyle çizip GÖZLE kontrol et (boş veri durumu dahil).
- **Dayanıklılık:** ad + açıklama ZORUNLU adım (başarısızsa kişi hatası); etiket/özel alan/üye/görsel/kontrol listesi/yorum
  `best_effort` — Trello hatası ya da beklenmeyen yanıt (KeyError/TypeError/ValueError) aktarımı DÜŞÜRMEZ, `warnings` ve
  `last_sync.error_samples`'a yazılır (panelde "N uyarı" açılır listesi). İstekler arası en az `MIN_INTERVAL`=0,12 sn
  (≈8/sn; Trello sınırı 10 sn'de 100), 429'da artan beklemeyle 2 kez daha denenir; kişi kartları 3 eşzamanlı.
- **Tetik:** (1) Vercel cron `GET /api/cron/trello-daily` HER GÜN 06:10 UTC (`CRON_SECRET`): kayıtlı saat diliminde DÜNÜN
  haftası için tek özet kartı (hafta boyunca güncellenir, pazartesi son hali) + kişi kartlarına DÜNÜN ayrıntısı yorum
  (etkinlik yoksa yok; aynı gün tekrar yok — `meta.last_day`; yorum başarısızsa ertesi çalışmada yeniden). Ayın 1'inde
  (`monthly`) ayrıca geçen ayın "Aylık Rapor" özet kartı (kişi kartlarına dokunmaz). (2) "Seçili dönemi şimdi gönder"
  (`POST /api/trello/sync/performance`): seçili dönem kartı + kişi kartına dönem özeti yorumu (`meta.last_period`).
  Kart bağlantısı `APP_BASE_URL/#perf`. 401/403 → okunur 502 ("anahtar/izin geçersiz").
- Test: `trello.httpx.AsyncClient`'ı `httpx.MockTransport`'lu istemciyle değiştir, `trello.MIN_INTERVAL = 0` (gerçek
  Trello'ya gitme). Sahte Trello etiket/özel alan/kontrol listesi/üye uçlarını da taklit etmeli.

## Ad Soyad, Profil & Yetkinlik Formu

- **Ad soyad zorunlu:** kayıtta `first_name`/`last_name` (boşluk temizlenir, 1–60, yoksa 422). `users`'a
  `first_name, last_name, username, title, phone` sütunları `_add_column_if_missing` ile; `username` için
  `ux_users_username` (LOWER) benzersiz indeksi. **Kapı SUNUCUDA:** `require_auth` adı/soyadı olmayan (eski) hesaba
  428 verir; yalnızca profil uçları (`require_session` → `require_profile_user`) muaf. Panel 428'de ve
  `auth/status.needs_name`'de ad soyad ekranını açar (kapatılamaz; çıkış yapılabilir).
- **E-posta yerine "Ad Soyad" her yerde:** `db.display_name()`. Kayıtlarda e-postayla anılan kişiler (kontrol listesi
  işaretleyen/onaylayan/olaylar, şablonu güncelleyen, liste sahibi `owner_name`) çıktıda `index._person()` ile ada
  çevrilir — e-posta ASLA dönmez (kişi yoksa/adı yoksa "—"). E-posta yalnızca OWNER ekranlarında ikincil bilgi:
  `/api/users` ve `/api/training/progress` owner olmayana `email` göndermez; Aktivite/Ekip Yönetimi'nde ad + e-posta.
  Veritabanında e-posta sütunları (checked_by vb.) aynen kalır; dönüşüm yalnızca çıktıda.
- **Profil** (`GET/PUT /api/profile`, herkes yalnızca KENDİSİ): ad, soyad, kullanıcı adı (3–30, `[a-z0-9._-]`, küçük
  harfe çevrilir, büyük/küçük harf duyarsız benzersiz → 409; forumda görünecek, GİRİŞİ DEĞİŞTİRMEZ — giriş e-postayla),
  unvan (≤80; **owner atar** — aşağıya bak), telefon (opsiyonel). PUT yalnızca gönderilen alanları değiştirir. Departman serbest metni YOK → kişinin
  ekipleri gösterilir. Fotoğraf yok, baş harflerden avatar (`app.js::initials`). **TC kimlik, doğum tarihi, adres,
  medeni durum, sağlık gibi kişisel veri alanları bilinçli olarak YOK — ekleme.** Hesap & Güvenlik:
  `POST /api/profile/password` (mevcut şifre yanlışsa 403; değişince bu oturum dışındakiler kapanır).
- **Unvan (owner atar):** `PUT /api/users/{id}/title {title}` (`require_owner`; ≤80, boş = unvansız) — Ekip Yönetimi →
  Üyeler'de rolün altındaki alan (öneri listesi `GET /api/users/titles`: kullanılanlar + `TITLE_SUGGESTIONS`). Profilde
  yalnızca owner kendi unvanını değiştirir; diğerleri farklı değer gönderirse 403 (aynı değer yok sayılır, panelde alan
  salt okunur). `users.title` sütunu; adın yanında gösterilir: forum yazarı, Aktivite (özet + listeler + kişi filtresi),
  eğitim ilerleme tablosu, Yetenek Haritası.
- **Yetkinlik formu** — şema TEK kaynak `api/competency.py` (15 bölüm; `GET /api/competency/schema`, panel buradan
  çizer). Cevaplar düz sözlük; 04–13 bölümlerinin seviyeleri tek `levels` sözlüğünde (madde → 1–5). `clean_answers()`
  bilinmeyeni atar, seçenek/seviye doğrular, metni kırpar. Tablo `competency_forms` (user_id PK, answers_json, status
  draft|submitted, updated_at, submitted_at). `PUT /api/competency/me` = otomatik taslak (panel ~0,9 sn debounce),
  `POST /api/competency/me/submit` = "gönderildi" + tarih; onay akışı YOK, gönderdikten sonra da düzenlenebilir
  (durum gönderildi kalır, panel "gönderimden sonra düzenlendi" der). Bölüm "tamam" = içindeki tüm alanlar dolu.
  **Görünürlük SUNUCUDA:** `GET /api/competency/users/{id}` yalnızca kişinin kendisi ya da OWNER; admin/üye 403
  (var olmayan id'de bile 403 — varlık sızmaz; owner'a 404). Hesap silinince form da silinir (`USER_ID_TABLES`).
  Tasarımdaki radar/skor/"Yönetici Notu"/rol eşleşmesi kartı uydurma veri olacağı için YOK.
- **Yetenek Haritası** (Ekip Yönetimi sekmesi, `GET /api/skills/map`, `require_owner`): kişi × 37 madde (04–13).
  Filtreler: `team` (all = en az bir ekipte | none = ekip dışı | ekip id), `field` (madde anahtarı | `s:<bölüm>` | boş),
  `min_level` (madde seçiliyse o maddede; değilse gösterilen maddelerden EN AZ BİRİNDE ≥). Haritada yalnızca formunu
  GÖNDERENLER; göndermeyenler (hiç başlamamış / taslak) `pending` listesinde. Kişiye tıklayınca salt okunur tam form.

## Topluluk & Forum (`api/forum.py` + `/api/forum/*`)

- **MCP çağrısı YOK.** Giriş yapmış herkes (ekip dışı dahil, ad soyad kapısından sonra — `require_user`) okur,
  başlık açar, cevap yazar. Başlık türleri: Soru / Tartışma / Bülten (herkes açabilir). Son 3 bülten şeritte.
- **Görünürlük SUNUCUDA:** `visibility` = `public` (varsayılan) | `team`. Hiçbir ekipte olmayan kullanıcı `team`
  başlıkları HİÇBİR yerde göremez: liste/arama/etiket/kategori sayıları/istatistik/bülten şeridi/katkıcılar
  (SQL'de süzülür, `forum.visible_threads`) ve doğrudan link + cevap/oy/kayıt/çözüm uçları (`index._visible_thread`
  / `_visible_reply` → 404, var olmayanla aynı yanıt). Ekip dışı `team` başlık açamaz/düzenleyemez (403). Tüm
  ekiplerden çıkarılan kişi kendi `team` başlığını da göremez. Yeni bir forum ucu eklersen bu yardımcıları KULLAN.
- **Yetkiler:** yazar kendi başlık/cevabını düzenler ve siler (owner dahil başkası METNİ düzenleyemez); owner/admin
  her başlığı ve cevabı siler, sabitler, kilitler. Kilitli başlığa cevap → 423 (koşul INSERT'in içinde). Çözüm:
  başlık sahibi ya da owner/admin işaretler/kaldırır (bültende 409; cevap başka başlığınsa 422); çözüm cevabı
  silinirse "Çözüldü" kalkar. Kategoriler: varsayılan 6 + "Genel" bir kez tohumlanır (`schema_flags.forum_seeded`),
  ekleme/adlandırma/silme yalnızca owner (içinde başlık olan kategori silinmez → 409).
- **Faydalı:** `forum_votes` birincil anahtarı (tür, id, kişi) → kişi başına bir; ikinci oy 409, kendi içeriğine 403,
  DELETE geri alır. **Görüntülenme** = başlığı açan BENZERSİZ kişi (`forum_views`). **Kaydet** = "Takip Edilen
  Başlıklar" (`forum_saves`). Sekmeler: Tümü (sabitler üstte, son etkinliğe göre), Çözülenler, Sıcak (son 7 günde
  cevap + faydalı oyu sayısına göre, yalnızca etkileşimi olanlar), Bültenler; ayrıca kayıtlılar, kategori, etiket, arama
  (başlık + metin + etiket, Türkçe harf duyarsız).
- **Gerçek veri:** istatistikte yalnızca toplam ve çözülen başlık; "Haftanın Katkıcıları" = son 7 gündeki cevap ve
  çözüm seçilen cevap sayısı (puan yok); popüler etiketler gerçek sayım. Tasarımdaki aktif satıcı/çözüm oranı/yanıt
  süresi, canlı yayın kartı, "Detay Raporu"/CPC kutuları uydurma olacağı için YOK.
- **Metin DÜZ METİN:** sunucu ham saklar (kontrol karakterleri atılır, uzunluk sınırları). Panel `app.js::forumRich`
  (blok: ``` kod bloğu ```, "- "/"1. " listeler, paragraflar `pre-wrap`) + `forumText` (satır içi: `` `kod` `` dokunulmaz,
  `**kalın**`, `@kullanıcıadı`, yalnızca `http/https` → `<a target=_blank rel="noopener noreferrer nofollow">`) her parçayı
  `esc()` ile kaçırır; HTML/`javascript:` asla üretilmez. Kart önizlemesi `fmPlain` ile işaretleri atar. Etiketler
  `[\w.+-]` (≤5, ≤30 karakter; `#` atılır, boşluk → tire, harf duyarsız tekilleştirme).
- **Görseller** (`forum_images`, veritabanında base64): gönderi başına ≤4, ≤1,5 MB, saatte ≤30 yükleme. İstemci
  küçültür (≤1600 px, WebP/JPEG; hareketli GIF dokunulmaz), panodan yapıştırma çalışır. Sunucu türü DOSYA İMZASINDAN
  belirler (png/jpeg/gif/webp; SVG ve diğerleri 415). Önce `POST /api/forum/images {data}` (bağlanmamış, yalnızca
  yükleyen görür), gönderi kaydedilince `image_ids` ile bağlanır (`set_post_images`: kümeye eşitler, başkasının
  görseli sessizce yok sayılır); 24 saat bağlanmayan silinir. `GET /api/forum/images/{id}` başlığın görünürlük
  kuralıyla (yoksa 404), `nosniff` + `sandbox` CSP; panel yetkili `fetch` → blob URL ile gösterir. Neon'da yer
  kapladığını unutma (ileride Vercel Blob'a taşınabilir).
- **Takip & okunma:** başlığı açan ve cevap yazan OTOMATİK takipçi olur (`forum_saves`; "Takipten çık" ile bırakılır).
  `forum_reads` = kişinin başlığı son açtığı an + o anda görülen SON CEVAP KİMLİĞİ (`last_reply_id`; saniye
  karşılaştırması aynı saniyedeki cevabı kaçırıyor ya da kalıcı "yeni" bırakıyordu — kimlik kullan); `mark_read`
  cevaplar okunmadan ÖNCE çağrılır. `thread_id=0` satırı başlangıç çizgisi (forumu ilk açışta son 7 gün "yeni";
  "Tümünü okundu say" `POST /api/forum/read-all` çizgiyi şimdiye çeker). Listede `is_new` (hiç açılmamış yeni
  başlık) ve `new_replies` (çizgiden sonra, görülen kimlikten büyük, BAŞKASININ cevabı), sekmeler
  "Okunmamış" ve "Cevapsız" (soru + 0 cevap + çözülmemiş + kilitsiz; en uzun bekleyen önce). Owner/admin'e meta'da
  `stale_unanswered` (24 saatten eski) ve açık bildirim sayısı.
- **@bahsetme:** profildeki kullanıcı adı (`forum.MENTION_RE`, gönderi başına ≤10). Başlığı göremeyen kişiye bildirim
  gitmez; düzenlemede yalnızca YENİ eklenen bahsetmeler. Öneri listesi `GET /api/forum/people?q=` (yalnızca kullanıcı
  adı olanlar). Kullanıcı adı yoksa panel Profil'e yönlendiren ipucu gösterir.
- **Analizden tartışma:** Ürün Analizi → "Forumda Tartış" → editör `analysis {key, marketplace}` ile açılır; özet
  (`_analysis_brief`: ön öneri, arama, fiyat, ilk 10 ciro, yorum, ilk 3 marka payı, yeni marka) SUNUCUDA
  `keyword_analysis` kaydından alınır (istemci değer göndermez; kayıt yoksa 422) ve `forum_threads.analysis_*`'a
  yazılır — sonradan değişmez. "Analizi aç" `runAnalysis` (30 gün önbellek kuralı).
- **Ders soru-cevap:** `POST /api/training/lessons/{id}/discussion` (dersi görebilen ya da owner/admin; değilse 404)
  dersin TEK başlığını döner/oluşturur (`forum_threads.lesson_id`, `ux_forum_threads_lesson`; eşzamanlı ikinci oluşturma
  var olanı döner). "Sadece ekip", tür Tartışma, kategori "Genel", yazarı dersi ekleyen (sorular ona bildirilir).
  Ders silinince başlık kalır, bağ kopar. Kazanım notu yalnızca kişi "Başlıkta paylaş" derse cevap olarak eklenir.
- **İçerik bildirme:** `POST /api/forum/{threads|replies}/{id}/report {reason ≥5}` (kendi içeriğine 403, ikinci kez 409),
  owner/admin'e bildirim; `GET /api/forum/reports` + `POST …/reports/{id}/resolve` yalnızca owner/admin.
- **Soru şablonu** (yalnızca yeni "Soru"): ASIN/keyword, pazar, ne denedin, ne bekliyordun → metnin başına
  `**Alan:** değer` satırları olarak eklenir (istemcide; sunucu yine düz metin saklar).
- **Paylaşım sınırı** (`forum.POST_LIMITS`/`THREAD_LIMITS`): başlık + cevap 1 dakikada 5, 1 saatte 40; yeni başlık
  10 dakikada 3 → 429. Düzenleme sınırlanmaz.
- Doğrudan link `#forum/<id>`. Hesap silinince kişinin başlıkları (cevaplarıyla), cevapları, oy/kayıt/görüntüleme/okuma
  kayıtları, bildirdiği içerikler, görselleri ve bildirimleri silinir (`forum.delete_user_content`). Forum küçük ölçek varsayar: liste görünür başlıkların tamamını çekip
  Python'da süzer/sayfalar (sayfa 10).

## Panel içi bildirimler (`api/notify.py` + `/api/notifications*`)

- Tablo `notifications` (alıcı, tür, actor_id, thread/reply/lesson id, `data_json` anlık görüntü: başlık adı, alıntı, oy
  sayısı; `read_at`). Türler: reply (başlığına cevap), follow_reply (takip ettiğin başlık), mention, solution (cevabın
  çözüm seçildi), vote (okunmamış oy bildirimi varsa sayaç artar — 10 oy = 1 bildirim), bulletin (herkese; "Sadece
  ekip" bültende yalnızca ekiptekilere — TEK `INSERT … SELECT`), lesson (ders oluşturulunca görebilenlere,
  düzenlemede yalnızca YENİ görebilenlere — `db.lesson_audience`), report (owner/admin'e), **new_thread / new_reply**
  (kullanıcı isteği: forumdaki HER yeni soru/tartışma ve HER cevap tüm kullanıcılara — `notify.broadcast`, "Sadece ekip"te
  yalnızca ekiptekilere; cevapta başlık sahibi/bahsedilen/takipçi zaten kendi bildirimini aldığı için hariç). Olayı yapan kendine
  bildirim almaz; bir cevapta öncelik: başlık sahibi "reply" > bahsedilen "mention" > diğer takipçiler "follow_reply".
- **Görünürlük ÇIKTIDA da:** başlığı silinmiş ya da kişinin artık göremediği ("Sadece ekip" + ekip dışı) bildirimler
  liste/sayımda görünmez (`index._visible_notifications`). Başlık/cevap/ders silinince bildirimleri de silinir; 90 günden
  eski bildirimler liste okunurken temizlenir. Başlığı açmak o başlığın bildirimlerini okundu yapar.
- Uçlar: `GET /api/notifications` (son 40 + unread), `GET /api/notifications/count` (panel sekme açıkken ~60 sn'de bir
  yoklar), `POST /api/notifications/read {ids | all}` — hepsi `require_user`, yalnızca kişinin kendi kayıtları.
- Panel: üst bardaki zil (`app.js::ntStart/ntPoll/ntGo`); tıklama ilgili başlığa (cevaba kaydırıp vurgular) ya da
  Eğitim'e götürür. Zil başlatma kodu dosyanın BAŞINDA çalışır — orada `$` yardımcısı henüz tanımlı DEĞİL
  (`getElementById` kullan). E-posta (`notify_email`) ve Slack DM'i (`slack_notify`) her kayıtta buradan tetiklenir.

## E-posta (Resend) — doğrulama, şifre sıfırlama, bildirimler (`api/mailer.py`, `api/notify_email.py`)

- **Ortam değişkenleri (istek anında okunur):** `RESEND_API_KEY`, `EMAIL_FROM` ("Ad <adres@doğrulanmış-alan>"),
  `APP_BASE_URL` (https; e-postadaki TÜM bağlantılar buradan — Host başlığından ASLA, yoksa sıfırlama bağlantısı
  saldırganın sitesine yönlendirilebilir), `CRON_SECRET` (haftalık özet), isteğe bağlı `EMAIL_VERIFY_MODE=soft`.
  İlk üçü yoksa e-posta KAPALI: doğrulama zorunlu değil, `/api/auth/forgot` 503, bildirim e-postası yok — sistem
  e-postasız çalışmaya devam eder. Gönderim `httpx` ile `https://api.resend.com/emails` (tek) ve `/emails/batch` (≤100).
- **Doğrulama kapısı SUNUCUDA** (`require_auth`, ad soyad kapısından sonra): e-posta açık + mod strict + `users.email_verified_at`
  NULL → 403 + `X-Email-Verify: required` başlığı; panel `apiFetch` bu başlıkta doğrulama ekranını açar. Profil uçları ve
  `/api/auth/resend-verification` (`require_session`) muaf. İlk kullanıcı doğrulanmış başlar (kurulum kilitlenmesin);
  OWNER_EMAILS DAHİL diğer herkes doğrular (o adresle başkası kaydolup owner olamasın). **Doğrulama YALNIZCA kayıtta
  kendisine doğrulama bağlantısı gönderilmiş (`email_tokens` kind=verify) kişilerden istenir:** e-posta kapalıyken
  kaydolan anında doğrulanmış sayılır (`auth_register`), eski kullanıcılar her migrasyonda (v7+) doğrulanmış yapılır.
  (Hata geçmişi: tek seferlik eşik `schema_flags.email_verify_grandfathered` PR önizleme sürümü aynı veritabanında erken
  çalıştırınca sonradan eski kodla kaydolanları dışarıda bırakıyordu → bu kişilere bildirim e-postası da gitmiyordu.)
  Şifre sıfırlamak da e-postayı doğrular.
- **Bağlantı kodları** `email_tokens` (kind verify|reset; yalnızca sha256; tek kullanımlık, `consume_email_token` TEK
  `UPDATE … RETURNING`; yeni kod aynı türdeki eskileri geçersiz kılar). Doğrulama 24 saat, sıfırlama 60 dk. Panel
  `?verify=`/`?reset=` parametrelerini adres çubuğundan siler; doğrulama bağlantısı oturum durumu OKUNMADAN önce
  işlenir (yoksa doğrulama ekranı açık kalıyordu).
- **Şifremi unuttum:** `POST /api/auth/forgot` hesap olsun olmasın AYNI yanıt (`FORGOT_OK`); `POST /api/auth/reset` yeni
  şifre + TÜM oturumlar kapanır + giriş kilidi temizlenir + "şifren değişti" e-postası (profilden şifre değişince de).
- **Deneme sınırları** (`auth_attempts`, veritabanında — sunucusuz örnekler ortak): giriş hatası e-posta başına 15 dk'da 5,
  IP başına 30 → 429; doğrulama/sıfırlama e-postası kişi başına dakikada 1, saatte 3; şifre sıfırlama isteği IP başına
  saatte 10. IP = `X-Forwarded-For` ilk değeri.
- **Bildirim e-postaları:** her bildirim kaydı (`notify.add` / `broadcast`) `notify_email.dispatch`'i çağırır; e-posta yalnızca
  alıcının e-postası DOĞRULANMIŞ + tercihi o grup için anlık + `email_off` değilse. Gruplar ve varsayılanlar
  `notify_email.GROUPS`/`DEFAULTS` — HEPSİ AÇIK (kullanıcı isteği; isteyen kapatır). İlk sürümün varsayılanında
  (takip/bülten/oy kapalı) KAYITLI satırlar bir kez yeni varsayılana çekildi (`migrate_defaults_once`,
  `schema_flags.notif_defaults_all_on`); kişinin kendi değiştirdiği tercihlere dokunulmaz.
  Grup `forum` = new_thread + new_reply ("Forumdaki tüm yeni paylaşımlar", varsayılan açık). Eski "aynı başlık için 30 dk'da
  bir e-posta" sınırı KALDIRILDI (her paylaşım gitsin); okunmamış oy bildirimi varken yeni oy yine sayaca eklenir (e-posta yok). Gönderim isteğin içinde tek toplu çağrı; hata isteği düşürmez, loglanır; gidenler `notifications.emailed_at`.
  **Toplu gönderim:** Resend `/emails/batch` TEK geçersiz adres yüzünden TÜM grubu reddeder (4xx) — bülten gibi herkese
  giden bildirimde kimseye gitmiyordu. `mailer.send_batch` 4xx'te (429 hariç) grubu tek tek gönderir, yalnızca hatalı
  adres düşer ve loglanır (`[mailer] … gönderilemedi`). Cümleler panelle ortak (`notify.render`). Kullanıcı içeriği şablonlarda `html.escape`. Her e-postada ayarlar bağlantısı
  (`/#bildirim-ayarlari`) + `List-Unsubscribe` + girişsiz "tüm e-postaları kapat" (`GET /api/notifications/unsubscribe?t=`,
  kişiye özel rastgele `notification_prefs.unsub_token`). Tercihler `GET/PUT /api/notification-prefs` (Profilim → Bildirim Ayarları).
- **Haftalık özet:** `vercel.json` `crons` → `GET /api/cron/weekly-digest` pazartesi 06:00 UTC; Vercel `Authorization: Bearer
  CRON_SECRET` gönderir (yoksa 401/503). Kişi başına: son 7 günün okunmamış bildirimleri, bültenler, cevap bekleyen sorular
  (görünürlük kuralıyla); boşsa gönderilmez; `digest_sent_at` ile 6 günde bir.
- **Teşhis (owner):** `/api/users` owner'a kişi başına `email_verified` + `email_notify {enabled, off, groups_off}` döner;
  Ekip Yönetimi → Üyeler'de "e-posta doğrulanmadı / e-postalar kapalı / kapalı: eğitim…" rozetleri. Doğrulanmamış kişiye
  owner `POST /api/users/{id}/resend-verification` ile bağlantıyı yeniden gönderir (kişinin kendi sınırıyla aynı).
  "Owner'a ders e-postası gelmiyor" incelemesinde owner'a özel bir engel YOKTU (kişiler/ekipler/tümü hepsi gönderiyor);
  nedenler alıcıya özel: doğrulanmamış adres, kapatılmış tercih ya da DÜZENLEMEDE kişinin dersi zaten görüyor olması.
  Düzenlemede artık "Seçilen kişiler"e AÇIKÇA yeni eklenen herkes de bildirim alır (`lesson_explicit_assignees`).
- Test: `mailer.httpx.AsyncClient`'ı `httpx.MockTransport`'lu istemciyle değiştirip giden gövdeleri doğrula (gerçek Resend'e gitme).

## E-posta adresi değiştirme (hesap ve geçmiş korunur)

- Kişinin kayıtları `user_id` ile bağlı; `db.change_user_email` yalnızca `users.email`'i değiştirir ve e-postayla anılan
  yerleri yeni adrese TAŞIR: `EMAIL_REF_COLUMNS`, `checklists.user_email`, `checklist_events.details_json`,
  `sessions.email` (ayrıca `get_session` adresi artık `users`'tan okur). Eski adrese giden kullanılmamış
  doğrulama/sıfırlama bağlantıları geçersizleşir, `login_email` deneme sayacı silinir, otomatik Slack eşleşmesi
  (`source=auto`) silinip yeni adresle yeniden aranır. **E-postayla kişiyi anan yeni bir sütun eklersen
  `EMAIL_REF_COLUMNS`'a ekle — hem silme hem değiştirme oradan çalışır.**
- **Doğrulama bağlantısı YOK (kullanıcı isteği):** değişiklik HEMEN uygulanır, yeni adres doğrulanmış sayılır.
  Eski adrese yalnızca bilgi e-postası gider (`mailer.email_changed_notice`; e-posta kapalıysa gitmez).
- **Kişi kendisi:** `POST /api/profile/email {new_email, current_password}` (`require_profile_user` — ad soyad/doğrulama
  kapısından muaf, kayıtta adresini yanlış yazan düzeltebilsin; hatalı şifre 15 dk'da 5 → 429).
- **Owner (başkası için):** `POST /api/users/{id}/email {new_email}` (`require_owner`; kendi hesabına 409 → Profilim).
- **Kurallar (her iki yol):** geçerli biçim (422), aynı adres (422), başka hesapta kayıtlı (409),
  `OWNER_EMAILS` — listedeki bir adrese yalnızca zaten kalıcı owner olan geçebilir, kalıcı owner listede olmayan adrese
  geçemez (409; kişiye "kullanılamıyor" der, listeyi sızdırmaz). Panel: Profilim → Hesap & Güvenlik, Ekip Yönetimi →
  Üyeler → "e-postayı değiştir".

## Slack (`api/slack.py` + `api/slack_notify.py` + `/api/slack/*`) — bildirimler + Slack'ten forum cevabı

- **Ortam değişkenleri (istek anında):** `SLACK_BOT_TOKEN` (xoxb-; yoksa Slack tamamen KAPALI, hiçbir çağrı yapılmaz),
  `SLACK_SIGNING_SECRET` (yoksa Slack'ten yanıt KAPALI, bildirimler gider). Bağlantılar `APP_BASE_URL`'den. Uygulama
  panelin verdiği manifest'le kurulur (`slack.manifest`, kapsamlar `BOT_SCOPES`, olaylar message.channels/groups/im;
  Request URL = `APP_BASE_URL/api/slack/events`). Ayarlar `app_settings.slack`, yalnızca owner (Ekip Yönetimi → "Slack").
- **Kişi eşleştirme** `slack_users`: panelde DOĞRULANMIŞ e-posta = Slack e-postası → otomatik (`users.lookupByEmail`,
  bulunamayan günde bir yeniden). Owner elle bağlar ya da kapatır (`source=manual`, NULL = kapalı → ne DM gider ne
  Slack'ten yazdığı panele bağlanır). Bir Slack hesabı tek kişiye (409).
- **DM:** `notify.add` → `slack_notify.dispatch_dm` (e-postayla aynı kayıttan). Owner ayarı `dm` + kişinin tercihi
  (`notification_prefs.prefs_json.slack` gruplar `notify_email.SLACK_GROUPS`, `slack_off`; Profilim → Bildirim Ayarları).
  Herkese giden new_thread/new_reply ve bültenler DM DEĞİL → kanala. PUT prefs `slack` göndermezse kayıtlı Slack tercihi korunur.
- **Kanal** (`channel_id`; özel kanalda bot üye olmalı, herkese açıkta kaydederken katılır): `events.forum` yeni başlık/bülten
  (kök mesaj), `events.replies` cevaplar kökün altına thread (kök yoksa yeni kök açılır), `events.lessons` yeni ders,
  `events.due` son tarih. "Sadece ekip" başlıkları yalnızca `team_threads` açıksa (kanalda ekip dışı varsa kapat).
- **Slack'ten cevap** `POST /api/slack/events`: imza (v0 HMAC, 5 dk), `slack_events` ile olay bir kez (Slack 3 sn'de yanıt
  alamazsa yeniden gönderir). Yalnızca `slack_messages`'ta kayıtlı bir mesajın (kanal kökü / DM bildirimi) ALTINA thread
  yanıtı işlenir; düzenleme/silme/bot mesajı yok sayılır. Cevap `index._post_reply` ile — panel ucuyla AYNI yol (görünürlük
  `forum.visible`, kilit 423, paylaşım sınırı 429, bildirimler, kanala kopya; geldiği thread'e geri yazılmaz). Ret
  sebebi kişiye ephemeral (DM'de thread) mesajla söylenir; başarıda ✅ tepkisi. Metin `slack.to_plain` (<@U> → @kullanıcıadı,
  bağlantılar, *kalın*); dosyalar aktarılmaz. `url_verification` signing secret henüz yoksa da yanıtlanır (kurulum).
- **Son tarih hatırlatması** cron `GET /api/cron/slack-daily` 06:20 UTC (`CRON_SECRET`): kayıtlı saat diliminde yaklaşan
  (`due_days`, varsayılan 2) / bugün / geçen (≤7 gün) dersler → kanala TEK özet ("x/y kişi tamamladı") + tamamlamamış
  kişilere DM (tercih `lesson`). `slack_reminders` (ders, kişi|0=kanal, aşama, son tarih) bir kez; tarih değişirse yeniden.
- **Güvenlik:** Slack'e giden HER kullanıcı metni (blocks VE yedek `text`) `slack.esc` ile — "<!channel>" toplu etiket
  üretilemez. Hiçbir Slack hatası panel isteğini düşürmez (loglanır). Hesap silinince `slack_users/reminders/messages` silinir.
- Test: `slack.httpx.AsyncClient`'ı `httpx.MockTransport`'lu istemciyle değiştir (gerçek Slack'e gitme); olayları
  `SLACK_SIGNING_SECRET` ile imzalayıp `/api/slack/events`'e gönder.

## Ön öneri kuralı (Uygun / Sınırda / Elenmiş)

- **TEK kaynak:** `scoring.py` → `UYGUN_MAX_NEGATIVE`, `ELIMINATE_AT`, `verdict_for()`,
  `verdict_rule()`. Sayıları başka hiçbir yere (JS, HTML metni, doküman) yazma.
- Sunucu kuralı analiz yanıtında `pre_assessment.rule` ({uygun_max_negative, eliminate_at, text})
  ve `GET /api/verdict-rule`'da gönderir. Panelin canlı yeniden hesaplaması (kâr hesaplayıcı →
  Kriter 06 → ön öneri), sade dille özet, rozet ve açıklama metinleri (panel + Ayarlar) bunu kullanır.
  `n/a` kriterler olumsuz sayılmaz.
- Geçmiş kayıtlardaki (`user_query_log.verdict`, `keyword_analysis.verdict`) ön öneriler
  kaydedildikleri andaki kurala göredir; yeniden hesaplanmaz.

## Kâr hesaplayıcısındaki ACOS → Kriter 03 → ön öneri (canlı) & karar anındaki veriler

- **Canlı:** Kâr sekmesinde ACOS alanı başlangıç değerinden (sunucunun `profit_inputs.acos` = hesaplanan ağırlıklı ACOS,
  1 ondalık) FARKLIYSA Kriter 03 o değerle (eşik/yön aynı) değerlendirilir, kartta "Kâr hesaplayıcısında girilen ACOS ·
  hesaplanan: X" yazar; aynı değere dönülünce sunucunun kriteri aynen geri gelir. Kriter 06 (net marj) zaten bu
  değerlerle. Ön öneri `verdictFor` ile yeniden (`app.js::applyLiveCriteria`). **Satış fiyatı da aynı kural:** alan
  başlangıçtan (`profit_inputs.sale` = pazar ortalaması, 2 ondalık) farklıysa Kriter 01 (Ort. Satış Fiyatı) o fiyatla
  ("Kâr hesaplayıcısında girilen satış fiyatı · pazar ortalaması: $X"); snapshot'ta `price_manual`/`market_price`.
- **Karar kaydı:** `POST /api/decision` panelden `profit_inputs {cogs, sale, fba, ref_rate, acos, ret, gen}` (kâr
  hesaplayıcısının SON değerleri) alır; `index._decision_snapshot` pazar verisini KAYITLI analizden (`db.get_latest_analysis`,
  süre sınırı yok — istemci pazar değeri göndermez), kişinin eşikleriyle, panelle AYNI kuralla (ACOS farklıysa `manual`)
  kurar → `market_decision.snapshot_json` (v9): verdict, negative_count, criteria (+ ACOS `manual`/`market_value`),
  profit_inputs, profit, acos_info, data_fetched_at, `from_panel`. Raporlar'dan verilen kararda `profit_inputs` yok →
  kayıtlı analizin başlangıç değerleri + `pre_cost`. Kayıtlı analiz yoksa snapshot None (karar yine kaydedilir).
- **Görüntüleme:** "Karar anındaki veriler" (`app.js::decisionSnapshotHtml`) — Ürün Analizi'nde "Son kararınız"
  (`GET /api/decision/latest`), Kararlar kartları, Raporlar, Ekip Aktivitesi. Raporlar'da `conflict` artık karar anındaki
  öneriyle karşılaştırılır (`decision_verdict`; yoksa son sorgunun önerisi). Eski kararlarda snapshot yok → "veri yok".
  Geçmiş/Ana Sayfa'daki sorgu ön önerisi (`user_query_log.verdict`) DEĞİŞMEZ (başlangıç değerleriyle).

## Kriter 03 — ACOS (ilgili ilk 20 keyword, ağırlıklı, hesaplanan)

- **Yalnızca SUNUCUDA:** `scoring.weighted_top_acos()` → `ACOS = Σ(bid × clicks) ÷ Σ(purchases × fiyat)`
  (20 keyword'e birlikte reklam verilse toplam harcama ÷ toplam satış; tık/satışı çok olan doğal olarak ağır basar).
  Hem `/api/analyze` hem `/api/analyze-asin`; sonuç `pre_assessment.acos_detail` (value, count, n, keywords[{keyword,
  rank, bid, clicks, purchases, price, spend, sales, acos}], total_spend, total_sales, no_sales, skipped, keyword
  modunda `bands` = yakın (ilgililik ≥75) / orta (50–75) alt ACOS'ları — BİLGİ AMAÇLI, ön öneriye girmez).
- **HAVUZ — tabloyla aynı değil:** `keyword_related_list(seedKeyword, relevancy≥50)` (v1 keyword_miner) SellerSprite'tan `order=searches desc`
  ile gelir; tablo hacme göre ilk `keyword_list_size`(20) satırı gösterir (panel bunları kendi içinde relevancy'ye
  göre dizer — bu yalnızca GÖRÜNÜM sırası). Eskiden ACOS da bu hacme göre kesilmiş 20'den seçiliyordu → ilgili ama
  hacmi düşük keyword'ler hiç girmiyordu. Artık aynı çağrı `size=ACOS_POOL_SIZE`(100) çekilir (EK MCP ÇAĞRISI YOK),
  ACOS havuzun tamamından relevancy'si en yüksek 20 ile hesaplanır. ("samsung water filter" gerçek verisi: eski ilk 5
  %43,9; hacim-20 havuzundan ilk 20 %32,6; ilgili havuzdan ilk 20 %44,3.) `minRelevancy` gerçek çağrıyla doğrulandı
  (306 → 62; v2'de aynı keyword 44). ASIN modunda `keyword_asin_list(size=100)` (v1 traffic_keyword) → `trafficShare` en yüksek 20; trafik payı 0 olan
  keyword (ürüne trafik getirmiyor) sayılmaz (genel kural: sıralama değeri ≤0/None olan satır "ilgili" değil).
- Skill'deki (amazon-kw-segmenter) anlamsal gruplama bilinçli olarak YOK: gruplar LLM/web yorumuyla kuruluyor,
  sunucuda güvenilir kuralla ayrılamaz; grup ağırlıkları (ör. 70/20/10) keyfi olurdu. İlgililik puanı veri tabanlı.
- **Fiyat:** keyword modunda her keyword'ün kendi `avgPrice`'ı, ASIN modunda ürünün kendi fiyatı.
- **Eksik veri:** bid/clicks/purchases/fiyat'tan biri yoksa keyword atlanır, sıradaki alınır. Satışı 0
  olan keyword harcamaya eklenir. <20 geçerli → olanlarla hesaplanır, kartta "N keyword". Hiç yoksa
  "Veri Yok" (n/a). Harcama var ama toplam satış 0 → değer yok, kriter OLUMSUZ.
- Kriter etiketi (`label`) iç anahtar olarak "ACOS" kaldı (eşikler, özet, eski kayıtlar); kartta ve Excel'de
  gösterilen ad "ACOS (ilgili ilk 20 keyword, ağırlıklı, hesaplanan)". Kâr hesaplayıcının ACOS ön değeri bu sayı.
- Keyword tablolarındaki satır bazlı ACOS (madde 8'deki `calc_keyword_ad_metrics`) ve **Lansman
  Raporu** (skill gereği ana keyword + kendi fiyatımız) bundan ETKİLENMEZ.
- v2'de `returnFields` yok (v1'de traffic_keyword'te de null döndürüyordu).

## Kâr analizi (Ürün Analizi → Kâr sekmesi)

- **Referral ORAN olarak tutulur** (varsayılan %15, düzenlenebilir); dolar = oran × satış fiyatı,
  fiyat değişince yeniden hesaplanır ve `/api/profit`'e DOLAR olarak gider (backend imzası aynı).
  Excel Kâr Analizi'nde "Referral Oranı (%)" girdisi + `=oran*fiyat` canlı formülü
  (`profit_analysis.inputs.ref_rate`; eski payload'larda oran $/fiyat'tan türetilir).
- **Analiz öncesi maliyet** (arama kutusu altındaki "Maliyet gir (opsiyonel)": COGS, FBA, Genel
  gider %): yalnızca DOLU alanlar Kâr bölümüne yazılır, Kriter 06 ve ön öneri ilk açılışta buna
  göre gelir, "Analiz öncesi girilen maliyetler kullanıldı" notu çıkar. Boşsa eski varsayılanlar
  (6.00 / 5.50 / %1). Değerler tarayıcıda (`localStorage: pl_pre_cost`) kalır, "Temizle" siler; analiz
  isteğinde `pre_cost {cogs, fba, gen}` olarak (yalnızca dolu alanlar) sunucuya gider.
- **Kâr hesaplayıcısının başlangıç değerleri TEK KAYNAK: SUNUCU** (`scoring.initial_profit_inputs` +
  `net_margin_from_inputs`, `PROFIT_DEFAULTS`). Sunucu Kriter 06'yı (Net Kâr Marjı) bu değerlerle hesaplar ve
  yanıtta `profit_inputs` (+ `sources`: market|pre_cost|default) döner; panel alanları bu sayılarla
  (yeniden yuvarlamadan) doldurur. **Hata geçmişi:** eskiden sunucu `net_margin=None` (n/a, sayılmaz) ile
  önerip KAYDEDİYOR, panel ise açılışta varsayılan maliyetlerle Kriter 06'yı ekliyordu → panelde "Sınırda",
  Geçmiş/Ana Sayfa'da "Uygun" (gerçek örnek: "samsung water filter"). Kâr hesaplayıcısında maliyet sonradan
  değiştirilirse paneldeki öneri değişir, kayıt DEĞİŞMEZ — panel bunu `.verdict-saved-note` ile söyler.

## Logo (`assets/hercullogo.svg`)

Dosyayı DEĞİŞTİRME/optimize etme. Kırpma `#svgView(viewBox(...))` ile yapılıyor.
**Tuzak:** "Intelligent" satırı (v3; eskiden "Inteligente") `filterUnits="userSpaceOnUse"` ve bölgesi belirtilmemiş
(varsayılan -%10/%120) bir gölge filtresi kullanıyor; viewBox ~361 birimden kısa ya da
~819 birimden darsa satır HİÇ çizilmiyor. Kenar çubuğunda viewBox bu boyutta tutulup alt
satır kapsayıcının `overflow:hidden`'ı ile gizleniyor. Favicon: `assets/hercul-icon.svg`
(yalnızca ikon şekilleri, orijinal değerlerle).

## Araştırma Kontrol Listesi (`api/checklist.py` + `/api/checklists*`)

- **Snapshot SUNUCUDA alınır:** `POST /api/checklists {analysis_key, marketplace}` →
  `keyword_analysis` log kaydındaki son payload okunur (keyword modunda anahtar =
  `req.keyword`, ASIN modunda `ASIN:{asin}`). MCP çağrısı YOK; istemci değer
  göndermez (member otomatik maddeleri sahte değerle geçiremesin diye). Liste,
  oluşturulduğu andaki snapshot + şablon + eşiklerin KOPYASINI taşır; analiz ya da
  şablon sonradan değişse de mevcut liste değişmez.
- **Liste başlatma iki yoldan:** (1) Ürün Analizi sonucundaki "Kontrol Listesi Başlat", (2) Kontrol Listesi
  sayfasındaki "Yeni Ürün Listesi" → kişinin KENDİ analiz geçmişinden (`GET /api/recent`, anahtar+pazar başına en
  son) seçim; ikisi de aynı `POST /api/checklists`. Yeniden analiz/MCP çağrısı YOK. Aynı ürün için kişinin açık
  listesi varsa panel onay ister (sunucu ikinci listeyi engellemez).
- **6 otomatik madde** (`checklist.evaluate_auto`, elle işaretlenemez — 400):
  arama > 40.000 (yalnızca ana keyword'ün exact satırı; ASIN modunda "Veri yok"),
  ilk 10 rakip ciro toplamı > $500.000, ort. yorum < 800, yeni marka ≥ 3
  (pre_assessment'taki "Güçlü Yeni Marka" değeri), ilk 3 marka payı < %65,
  ort. fiyat $25–$70 (iki uç dahil). Veri yoksa `no_data` → "Veri yok", geçti sayılmaz.
- **Onay & kilit:** owner/admin kilitler; manuel/özel maddelerin HEPSİ işaretli olmalı (409).
  Geçmeyen ya da "Veri yok" olan otomatik madde varsa `POST /lock {reason}` ile **gerekçe
  zorunlu** (boşluklar temizlendikten sonra ≥5 karakter, yoksa 422). Gerekçe, onaylayan ve
  zaman `checklists.approval_reason/locked_by/locked_at`'a, geçilen maddeler
  `overridden_json`'a yazılır; bu maddeler `auto_override=true` ("gerekçeyle geçildi") olarak
  döner, `auto_status` gerçek değerini (fail/no_data) korur. (ASIN listelerinde arama hacmi
  maddesi hep "Veri yok" — gerekçesiz onay hiç mümkün olmazdı.)
  Kilitli listede her değişiklik 423 (owner dahil); kural her UPDATE/DELETE'in içinde
  (`AND status='open'`). Görünürlük: member yalnızca kendi listeleri (başkasınınkine 404).
- **Kilit açma:** `POST /api/checklists/{id}/unlock {reason}` — YALNIZCA owner (`require_owner`,
  admin/member 403), gerekçe zorunlu (422), kilitli olmayan liste 409. Açılınca override'lar
  sıfırlanır (tekrar onayda yeniden gerekçe gerekir). Geçmiş `checklist_events` tablosunda
  (kind lock|unlock, by_email, at, reason, details_json — unlock olayı önceki onayın
  kişi/zaman/gerekçesini de saklar); kilit açılsa da kayıtlar silinmez, detayda `events` olarak döner.
  `approval_reason`/`overridden_json` sütunları `_migrate_schema`'da eklenir.
- **Şablon:** tek kayıt (`checklist_template`, yoksa `DEFAULT_TEMPLATE`), yalnızca owner
  düzenler. 5 aşama ve otomatik maddeler sabit; başlıklar, manuel maddeler ve eşikler
  değişir. "Patent, Marka & Hukuk" (`legal`) aşamasındaki açık maddeler kritik sayılır.

## Lansman Raporu (`api/launch_report.py` + `POST /api/launch-report`)

- Kaynak: kullanıcının `amazon-urun-lansman-raporu` skill'i. Hesaplama metodolojisi BİREBİR
  (formüller ve işlem sırası dahil) — skill'in orijinal Python kodu test oracle'ı olarak çalıştırılıp
  her rakam `==` ile karşılaştırıldı (1/2 varyasyon orijinalle, 4 varyasyon orijinalle doğrulanmış
  N-varyasyonlu transliterasyonla). Formülü "sadeleştirmek" ya da işlem sırasını değiştirmek
  kuruşluk farklar çıkarır — değiştirirsen oracle testini yeniden çalıştır.
- Saf modül, MCP çağrısı YOK, endpoint `require_auth`. weasyprint YOK (Vercel'de sistem
  kütüphaneleri yok): sunucu HTML döner, panel Blob URL ile yeni sekmede açar, tarayıcıdan
  "PDF olarak kaydet". Sayfa numarası `@page @bottom-center` (Chromium 131+ destekler).
  Rapor sayfası kendi CSP'sini taşır (yalnızca nonce'lu tek script: yazdır butonu); tüm form
  metinleri `esc()`, @page içeriği `css_str()` ile kaçırılır.
- Kurallar (skill): TOPLAM MALİYET yalnızca COGS; Vine ek gideri (FBA+kayıt), Reklam, CC ayrı
  gider satırları; ACOS = kampanya reklamı / Bölüm 4 brüt gelir; kampanya günü yalnızca iç hesapta
  (metinde YOK — "~60 gün sonra" cümlesi Amazon'un komisyon ödeme süresidir, kampanya günü değil);
  "optimal"/"%100" yok; bölüm sırası 1-10; reklam ve Vine TEK varyasyonda.
- Veri farkları: SellerSprite keyword verisi AYLIK → Bölüm 2 "Aylık Satış". "Önerilen ACOS" =
  Bid ÷ (purchases/clicks × reklam varyasyonunun KENDİ fiyatı) — panelin pazar-ortalama-fiyatlı
  ACOS'u kopyalanmaz. Ürün Analizi'nden açılınca exact keyword satırı (purchases, clicks, bid,
  avgPrice) ve `market_return_rate` önceden dolar.
- Şablondan bilinçli sapmalar (rakamları etkilemez): tek senaryolu CC tablosunda başlık/sütun
  sayısı düzeltildi; kullanıcının girdiği oranlar (referral, CC, iade) tam sayı değilse ondalıkla yazılır (%6.4, şablon %6 derdi) — Bölüm 7 ACOS değerleri ve hedef ACOS cümlesi şablondaki gibi TAM SAYI; Bölüm 2'ye
  "türetilmiştir" dipnotu (skill metni bunu istiyor); 1 varyasyonda sepet ağırlığı satırı yok;
  sepet ağırlığı girilmezse sevkiyat adedi payı kullanılır.

## Performans (davranış aynı, yalnızca hız)

- **Postgres bağlantı havuzu** (`db_adapter.py`): ilk kullanımda kurulur, en fazla 5 bağlantı
  (`POOL_MAX_SIZE`), `statement_cache_size=0` (Neon PgBouncer — hazırlanmış ifade önbelleği orada hata verir;
  KALDIRMA). Bırakışta asyncpg'nin sıfırlama sorgusu yok (`_reset_conn`: yalnızca yarım işlem varsa ROLLBACK) —
  bu yüzden **oturum durumu kullanma** (SET, LISTEN, advisory kilit, imleç): havuzdaki bir sonraki isteğe taşınır.
  Olay döngüsü değişirse havuz yeniden kurulur. Sunucunun kapattığı boştaki bağlantıda (sorgu gönderilmeden
  gelen hata) bir kez taze bağlantıyla denenir (`_is_dead_connection`). SQLite yolu değişmedi.
  Tek bağlantıya bağlı çalışması gereken iş için `async with db_adapter.single_connection():`.
- **Oturum:** `db.has_users()` — kullanıcı olduğu bir kez görülünce bellekte (COUNT her istekte değil; güvenli
  çünkü kendi hesabını ve son owner'ı silmek yasak). `db.get_session` TEK JOIN'le oturum + ad/soyad + rol
  (`get_user_role` ile aynı kural: OWNER_EMAILS → owner, geçersiz → member, hesap yoksa None) + `in_team`
  getirir; `require_session` bunu isteğe özel `index._AUTH_CTX`'e koyar, `require_user` ve `_forum_viewer`
  ayrı sorgu yapmaz (`_auth_state(user_id)`). Yeni bir yetki bağımlılığı yazarsan bunu kullan.
- **Uzayabilen listeler sunucudan sayfalı:** Ekip Aktivitesi (yukarıda), Raporlar ve Forum (zaten sayfa 10).
  **Raporlar** `GET /api/reports?status=all|decided|pending&q=&range=all|N&market=&page=` — eskiden panelin
  yaptığı birleştirme (kararlar + son `REPORTS_RECENT_LIMIT`=200 sorgu, (keyword küçük harf, pazar) başına tek
  kayıt, en son karar/sorgu), filtreler, KPI'lar (yalnızca aralık + pazar filtresiyle) ve sayfalama
  (`REPORTS_PAGE_SIZE`=20) sunucuda. Excel `POST /api/export/reports {filters}` satırları sunucuda üretir
  (tüm sayfalar; eski `rows` yolu duruyor). Eski panelle aynı veride sıra, alanlar, KPI ve Excel birebir doğrulandı.
  Filtre `status`: all | decided | pending | uygun | sinirda | elenmis | conflict (karar ≠ ön öneri, `item.conflict`);
  `sort`: new | old | az. KPI kartları ve Karar Dağılımı satırları tıklanınca bu filtreyi kurar (2. tık kaldırır).
  Satırdan doğrudan karar verilir/değiştirilir (`POST /api/decision`, MCP YOK; "Ön öneriyi onayla" kısayolu) ve
  kayıtlı analizden kontrol listesi açılır. `decided_by` çıktıda AD SOYAD (`_person`).
- **Karar/sorgu anahtarı tek:** `index._analysis_key()` — ASIN analizlerinde sorgu "ASIN:B0.." ile, eski panelde
  karar "B0.. — başlık" ile kaydediliyordu → Raporlar'da aynı ürün İKİ satırdı. Panel artık kararı `ckAnalysisKey`
  ile gönderir, sunucu `/api/decision`'da ve Raporlar birleştirmesinde eski biçimi "ASIN:B0.."ya çevirir.
  `runAnalysis` "ASIN:" önekini ayıklar (eskiden Raporlar'daki "Yeniden Analiz Et" ASIN'i keyword sanıyordu).
  `/api/decision` karar değerini doğrular (Uygun|Sınırda|Elenmiş, 422).
- **Geçmişten silme kararı da siler:** `POST /api/history/delete` → `db.delete_decisions_for` (kişinin KENDİ
  kararları; ASIN'de eski "B0.. — başlık" biçimi dahil); toplu silme ("Tümünü Temizle") YOK — kullanıcı isteğiyle kaldırıldı, geçmiş ve kararlar
  yalnızca TEK TEK silinir (uçları da yok, geri ekleme). Böylece ürün
  Raporlar'dan ve Ana Sayfa'nın Uygun/Sınırda/Elenmiş sayılarından da kalkar. (Kararlar sayfasından karar silmek
  geçmişe dokunmaz.)

## Tailwind — derlenmiş CSS (CDN YOK)

- `cdn.tailwindcss.com` kaldırıldı; panel repodaki küçültülmüş `tailwind.css`'i yükler (`index.html`'de
  `styles.css`'ten SONRA — eski CDN stilleri de en sona eklendiği için sıralama aynı kaldı). Yapılandırma
  `tailwind/tailwind.config.js` (renk/font token'ları), giriş `tailwind/input.css`.
- **Yeni bir Tailwind sınıfı eklediğinde (index.html ya da app.js) CSS'i yeniden üret ve commit'le:**
  `./scripts/build-css.sh` (`npx tailwindcss@3.4.17 ... --minify`). Üretmezsen sınıf CSS'te olmaz, sessizce görünmez.
- Tarama yalnızca TAM yazılmış sınıfları görür. `bg-${renk}` gibi parça birleştirmeyle sınıf kurma; gerekiyorsa
  olası tüm sonuçları `tailwind.config.js` → `safelist`'e ekle. (Şu an `${...}` ile kurulan sınıfların hepsi
  styles.css'teki özel sınıflar ya da ternary içinde tam literaller — safelist boş.)
