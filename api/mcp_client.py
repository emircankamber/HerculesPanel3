"""
SellerSprite MCP client (v2) — Claude'suz, doğrudan backend'den bağlanır.

v1 (https://mcp.sellersprite.com/mcp?secret-key=…) 2026-12-08'de kapandı. v2:
- Adres: SELLERSPRITE_MCP_URL (varsayılan https://mcp.sellersprite.com/v2/mcp), anahtar URL'de DEĞİL
  `secret-key` HTTP başlığında (SELLERSPRITE_SECRET_KEY).
- Araç adları `tools/list`'ten alındı (2026-11-28, 31 araç): ALT ÇİZGİLİ (asin_list, keyword_related_list …);
  noktalı olan yalnızca `external.call`. Göç rehberindeki "keyword.related_list" yazımı sunucudaki ad DEĞİL.
- TÜM araçlar düz parametre alır ({"request": …} sarmalı YOK). Yanıt `structuredContent` olarak gelir
  (`billing` = {chargedUnits, remainingUnits}); hata `isError=true` + `error {code, message}` (kota düşmez).
- `returnFields` yok; çıktı kırpma `includeFields` ile (yalnızca bazı araçlarda, aynı maliyet).
Alan eşleştirmeleri ve v1 biçimine çeviri: `ss_v2.py`.
"""
import os
import re
import json
from contextlib import asynccontextmanager
from urllib.parse import urlparse, parse_qs
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

DEFAULT_MCP_URL = "https://mcp.sellersprite.com/v2/mcp"


class SellerSpriteError(RuntimeError):
    """MCP aracı hata döndürdü (isError). `code` SellerSprite'ın hata kodu (ör. QUERY_ANCHOR_REQUIRED)."""
    def __init__(self, tool: str, code: str | None, message: str):
        self.tool, self.code = tool, code
        super().__init__(f"{tool}: {message}" + (f" ({code})" if code else ""))


def _get_secret_key() -> str:
    """İSTEK ANINDA okunur (import anında değil — eksikse yalnızca MCP uçları hata verir, uygulama çökmez).
    Eski kurulumda değişkene SellerSprite'ın gösterdiği TAM v1 URL'si (…/mcp?secret-key=XXX) yapıştırılmış
    olabilir → anahtar URL'den ayıklanır."""
    key = (os.environ.get("SELLERSPRITE_SECRET_KEY") or "").strip()
    if not key:
        raise RuntimeError(
            "SELLERSPRITE_SECRET_KEY ortam değişkeni tanımlı değil. "
            "Vercel > Settings > Environment Variables'a ekleyip yeniden deploy et "
            "(env var eklemek otomatik redeploy tetiklemez)."
        )
    if key.startswith(("http://", "https://")):
        qs = parse_qs(urlparse(key).query)
        vals = qs.get("secret-key") or qs.get("secret_key") or qs.get("secretKey")
        if not vals or not vals[0].strip():
            raise RuntimeError("SELLERSPRITE_SECRET_KEY bir URL ama içinde secret-key yok — yalnızca anahtarı yazın.")
        key = vals[0].strip()
    return key


def _get_mcp_url() -> str:
    url = (os.environ.get("SELLERSPRITE_MCP_URL") or "").strip() or DEFAULT_MCP_URL
    if not url.startswith("https://"):
        raise RuntimeError("SELLERSPRITE_MCP_URL https:// ile başlamalı.")
    return url


@asynccontextmanager
async def mcp_session():
    """Her istek için kısa ömürlü bir MCP oturumu açar (anahtar başlıkta)."""
    async with streamablehttp_client(_get_mcp_url(), headers={"secret-key": _get_secret_key()}) as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            yield session


def parse_tool_text(text: str):
    """MCP metin bloğunu JSON'a çevirir (structuredContent yoksa yedek yol).

    GERÇEK ÜRETİM HATASI (2026-11, v1): SellerSprite yanıtın BAŞINA bir duyuru metni ekliyordu ve yanıt kimi
    zaman bütünüyle JSON metni ("\"…\"") olarak geliyordu. JSON metniyse bir kez daha çözülür; çözülemezse
    metindeki İLK geçerli JSON nesnesi alınır (duyuru öneki atlanır). Hiç nesne yoksa {"raw": metin}.
    Dönüş HER ZAMAN dict ya da list.
    """
    value = text
    for _ in range(3):   # en fazla iki kat JSON metni
        if not isinstance(value, str):
            break
        try:
            value = json.loads(value)
            continue
        except (json.JSONDecodeError, TypeError, ValueError):
            pass
        decoder = json.JSONDecoder()
        for opener, kind in (("{", dict), ("[", list)):   # önce nesne: duyurudaki "[1]" gibi parça liste sanılmasın
            for m in re.finditer(re.escape(opener), value):
                try:
                    obj, _end = decoder.raw_decode(value, m.start())
                except json.JSONDecodeError:
                    continue
                if isinstance(obj, kind):
                    return obj
        return {"raw": value}
    return value if isinstance(value, (dict, list)) else {"raw": str(value)}


def _result_payload(result) -> dict:
    sc = getattr(result, "structuredContent", None)
    if isinstance(sc, dict):
        return sc
    for block in result.content or []:
        if hasattr(block, "text"):
            parsed = parse_tool_text(block.text)
            return parsed if isinstance(parsed, dict) else {"items": parsed}
    return {}


async def call_tool(tool_name: str, arguments: dict) -> dict:
    """Tek bir SellerSprite v2 aracını çağırır, yanıt sözlüğünü döner. Araç hata döndürürse SellerSpriteError.
    None değerli parametreler gönderilmez (v2 şemaları additionalProperties=false; boş alanı sunucu varsayar)."""
    args = {k: v for k, v in arguments.items() if v is not None}
    async with mcp_session() as session:
        result = await session.call_tool(tool_name, args)
    data = _result_payload(result)
    billing = data.get("billing") if isinstance(data, dict) else None
    if getattr(result, "isError", False) or (isinstance(data, dict) and isinstance(data.get("error"), dict)):
        err = data.get("error") if isinstance(data.get("error"), dict) else {}
        msg = err.get("message") or (data.get("raw") if isinstance(data.get("raw"), str) else None) or "bilinmeyen hata"
        print(f"[mcp] {tool_name} HATA {err.get('code')}: {msg}", flush=True)
        raise SellerSpriteError(tool_name, err.get("code"), str(msg)[:300])
    if isinstance(billing, dict):
        print(f"[mcp] {tool_name} units={billing.get('chargedUnits')} remaining={billing.get('remainingUnits')}", flush=True)
    return data
