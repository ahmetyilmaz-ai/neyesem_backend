// =============================================================================
// AI Servis Proxy'si
// =============================================================================
// Backend'in akıllı uçları (arama / öneri / karşılaştırma / sahte indirim) kendi
// keyword/placeholder mantığını kullanmak yerine semantik AI motorunu (FastAPI,
// SentenceTransformer + FAISS) çağırır. AI çıktısı backend ürün şemasına çevrilir.
// AI erişilemezse çağıran taraf kendi eski mantığına düşer (fallback) -> güvenli.
// =============================================================================

const AI_BASE = process.env.AI_BASE_URL || "http://127.0.0.1:8000";
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 60000);

async function aiFetch(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch(AI_BASE + path, { ...options, signal: controller.signal });
    if (!res.ok) throw new Error(`AI ${path} -> HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const aiGet = (path) => aiFetch(path);
const aiPost = (path, body) =>
  aiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

// AI /recommend -> oneriler[i] (urun/restoran/kategori/ai) -> backend ürün şeması
function mapRecommendItem(o) {
  const u = o.urun || {};
  const r = o.restoran || {};
  const k = o.kategori || {};
  const ai = o.ai || {};
  return {
    id: null,
    productName: u.ad ?? null,
    restaurantName: r.ad ?? null,
    platform:
      u.en_ucuz_platform ??
      (Array.isArray(u.platforms) && u.platforms[0] ? u.platforms[0].name : null),
    currentPrice: num(u.fiyat),
    originalPrice: num(u.orijinal_fiyat),
    discountPercent: num(u.indirim_yuzdesi),
    partnerUrl: u.urun_url ?? null,
    category: k.ad ?? null,
    aiScore: num(ai.skor),
    aiReason: ai.neden ?? null,
  };
}

// AI /homepage -> section.items[i] -> backend ürün şeması
function mapHomepageItem(it, sectionTitle) {
  return {
    id: null,
    productName: it.item_name ?? null,
    restaurantName: it.restaurant_name ?? null,
    platform: it.platform ?? null,
    currentPrice: num(it.price),
    originalPrice: num(it.original_price),
    discountPercent: num(it.discount_rate),
    partnerUrl: it.product_url ?? null,
    category: sectionTitle ?? null,
    aiScore: num(it.score),
  };
}

// AI /compare & /suspicious-discounts public item -> backend ürün şeması
function mapPublicItem(it) {
  return {
    id: null,
    productName: it.item_name ?? null,
    restaurantName: it.restaurant_name ?? null,
    platform: it.platform ?? null,
    currentPrice: num(it.price),
    originalPrice: num(it.original_price),
    discountPercent: num(it.discount_rate),
    partnerUrl: it.product_url ?? null,
    category: it.category ?? null,
    aiScore: num(it.ai_score ?? it.score),
    aiReason: it.reason ?? null,
  };
}

// Semantik arama (doğal dil) -> ürün listesi
async function aiSearch(query, limit) {
  const data = await aiPost("/recommend", { query, limit });
  return (data.oneriler || data.recommendations || []).map(mapRecommendItem);
}

// Cold-start öneri (kullanıcı sorgusu olmadan) -> AI ana sayfa bölümleri
async function aiRecommendations(limit) {
  const data = await aiGet(`/homepage?limit=${limit}`);
  const out = [];
  for (const section of data.sections || []) {
    for (const it of section.items || []) {
      out.push({
        ...mapHomepageItem(it, section.title),
        aiLabel: "AI Öneri",
        reason: section.description || "Semantik AI motoru tarafından önerildi.",
      });
    }
  }
  return out;
}

// Platformlar arası fiyat karşılaştırma
async function aiCompare(query, limit) {
  const data = await aiPost("/compare", { query, limit });
  const pa = data.price_analysis || {};
  return {
    query,
    engine: "ai_semantic_compare",
    count: data.candidate_count ?? 0,
    priceAnalysis:
      pa.min_price !== undefined
        ? {
            minPrice: num(pa.min_price),
            maxPrice: num(pa.max_price),
            avgPrice: num(pa.avg_price),
            savingRatePercent: num(pa.saving_rate_percent),
          }
        : null,
    bestDeal: pa.cheapest_item ? mapPublicItem(pa.cheapest_item) : null,
    results: (data.cheapest_items || []).map(mapPublicItem),
    suspicious: [],
    platformComparison: data.platform_comparison || [],
  };
}

// Sahte/şişirilmiş indirim tespiti
async function aiSuspicious(limit) {
  const data = await aiGet(`/suspicious-discounts?limit=${limit}`);
  return (data.items || []).map((it) => ({
    ...mapPublicItem(it),
    isSuspiciousDiscount: true,
    suspicionReason: Array.isArray(it.reasons) ? it.reasons.join(" ") : it.reasons ?? null,
    categoryMedianPrice: num(it.category_median_price),
    suspicionScore: num(it.suspicion_score),
  }));
}

module.exports = { AI_BASE, aiGet, aiPost, aiSearch, aiRecommendations, aiCompare, aiSuspicious };
