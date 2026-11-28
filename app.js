// SellerSprite PL Panel — frontend
// Backend'i aynı origin'den servis ediyorsan boş bırak; ayrı deploy ettiysen
// tam URL yaz (örn. "https://pl-panel-api.up.railway.app").
const API_BASE = "";

// ---------------------------------------------------------------------------
// Kimlik doğrulama & token yönetimi
// ---------------------------------------------------------------------------
const TOKEN_KEY = "pl_panel_token";
function getToken() { return localStorage.getItem(TOKEN_KEY) || ""; }
function setToken(t) { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); }

/** Her isteğe otomatik Authorization ekler; 401 alırsa giriş ekranını açar. */
async function apiFetch(url, options = {}) {
  const opts = { ...options, headers: { ...(options.headers || {}) } };
  const token = getToken();
  if (token) opts.headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(url, opts);
  if (res.status === 401) {
    setToken("");
    showLogin("Oturumunuz sona erdi — lütfen tekrar giriş yapın.");
  }
  if (res.status === 428) showNameGate();   // ad soyad girilmemiş eski hesap (kapı sunucuda)
  if (res.status === 403 && res.headers.get("X-Email-Verify")) showVerifyGate();   // e-posta doğrulanmamış (kapı sunucuda)
  return res;
}

let authRequiredGlobal = false;
let emailEnabledGlobal = false;   // e-posta servisi açık mı ("Şifremi unuttum" bağlantısı)
// Oturumdaki kullanıcı (yalnızca GÖRÜNÜM için; tüm yetki kontrolleri sunucuda yapılır)
let currentUser = { role: null, user_id: null, email: null, name: null };

// --- Ad soyad kapısı: adı/soyadı olmayan (eski) hesap girmeden panele devam edemez (sunucu 428 verir).
function showNameGate() {
  const o = document.getElementById("name-overlay");
  if (!o || o.style.display === "flex") return;
  hideLogin();
  o.style.display = "flex";
  setTimeout(() => document.getElementById("ng-first")?.focus(), 0);
}
/** "Ad Soyad" -> "AS" (avatar) */
function initials(name) {
  const p = String(name || "").trim().split(/\s+/).filter(Boolean);
  return ((p[0] || "?")[0] + (p.length > 1 ? p[p.length - 1][0] : "")).toLocaleUpperCase("tr-TR");
}

// --- Davet bağlantısı (?invite=KOD): kod yalnızca bu sekmede tutulur, adres çubuğundan hemen silinir.
const INVITE_KEY = "pl_invite";
function pendingInvite() { try { return sessionStorage.getItem(INVITE_KEY) || ""; } catch { return ""; } }
function clearInvite() { try { sessionStorage.removeItem(INVITE_KEY); } catch { /* yok say */ } }
(function captureInvite() {
  try {
    const u = new URL(location.href);
    const code = (u.searchParams.get("invite") || "").trim();
    if (!code) return;
    try { sessionStorage.setItem(INVITE_KEY, code.slice(0, 200)); } catch { /* depolama yoksa yalnızca bu sayfa */ window.__plInvite = code.slice(0, 200); }
    u.searchParams.delete("invite");
    history.replaceState(null, "", u.pathname + (u.search || "") + u.hash);
  } catch { /* yok say */ }
})();
function inviteCode() { return pendingInvite() || window.__plInvite || ""; }

// --- E-postadaki bağlantılar: ?verify=KOD (doğrulama) ve ?reset=KOD (şifre sıfırlama) — adres çubuğundan hemen silinir.
const MAIL_LINK = (() => {
  try {
    const u = new URL(location.href);
    const out = { verify: (u.searchParams.get("verify") || "").trim(), reset: (u.searchParams.get("reset") || "").trim() };
    if (out.verify || out.reset) {
      u.searchParams.delete("verify"); u.searchParams.delete("reset");
      history.replaceState(null, "", u.pathname + (u.search || "") + u.hash);
    }
    return out;
  } catch { return { verify: "", reset: "" }; }
})();

function showVerifyGate(email = currentUser.email) {
  const o = document.getElementById("verify-overlay");
  if (!o || o.style.display === "flex") return;
  document.getElementById("verify-email").textContent = email || "e-posta";
  document.getElementById("verify-msg").textContent = "";
  o.style.display = "flex";
}
async function postJson(url, body, auth = false) {
  const res = await (auth ? apiFetch : fetch)(`${API_BASE}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(apiErrorText(b, res.status)); e.status = res.status; throw e; }
  return b;
}
/** Doğrulama bağlantısı oturum durumu OKUNMADAN önce işlenir (yoksa doğrulama ekranı açık kalır). */
async function handleVerifyLink() {
  if (!MAIL_LINK.verify) return;
  try { await postJson("/api/auth/verify", { token: MAIL_LINK.verify }); showNotice("E-posta adresin doğrulandı — teşekkürler!"); }
  catch (err) { showNotice(err.message, "warn"); }
  MAIL_LINK.verify = "";
}
function handleResetLink() {
  if (MAIL_LINK.reset) {
    document.getElementById("reset-overlay").style.display = "flex";
    setTimeout(() => document.getElementById("reset-pass")?.focus(), 0);
  }
}

function showNotice(text, kind = "") {
  const el = document.getElementById("app-notice");
  if (!el) return;
  document.getElementById("app-notice-text").textContent = text;
  el.className = `app-notice ${kind}`.trim();
  el.style.display = "flex";
}
// ---------------------------------------------------------------------------
// Bildirim zili — GET /api/notifications[/count], POST /api/notifications/read. Yalnızca kendi bildirimlerin.
// Sekme açıkken ~60 sn'de bir yoklanır; ileride e-posta / web push / Slack aynı kayıtlardan beslenecek.
// ---------------------------------------------------------------------------
const NT_ICON = { reply: "forum", follow_reply: "bookmark", mention: "alternate_email", solution: "verified",
                  vote: "thumb_up", bulletin: "campaign", lesson: "school", report: "flag",
                  new_thread: "post_add", new_reply: "chat" };
const ntState = { timer: null, open: false };
function ntSetBadge(n) {
  const b = document.getElementById("nt-badge");
  if (b) { b.textContent = n > 99 ? "99+" : String(n || ""); b.style.display = n ? "" : "none"; }
  const btn = document.getElementById("nt-btn");
  if (btn) btn.setAttribute("aria-label", n ? `Bildirimler (${n} okunmamış)` : "Bildirimler");
}
async function ntPoll() {
  if (!currentUser.role || document.hidden) return;
  try {
    const r = await apiFetch(`${API_BASE}/api/notifications/count`);
    if (r.ok) ntSetBadge((await r.json()).unread);
  } catch { /* ağ hatası: bir sonraki yoklamada */ }
}
function ntStart() {
  const wrap = document.getElementById("nt-wrap");
  if (wrap) wrap.style.display = currentUser.role ? "" : "none";
  clearInterval(ntState.timer);
  if (!currentUser.role) { ntSetBadge(0); return; }
  ntPoll();
  ntState.timer = setInterval(ntPoll, 60000);
}
async function ntLoad() {
  const list = $("#nt-list");
  list.innerHTML = `<div class="px-4 py-6 text-sm text-secondary">yükleniyor…</div>`;
  try {
    const d = await pfApi("/api/notifications");
    ntSetBadge(d.unread);
    list.innerHTML = d.items.length ? d.items.map(n => `<button type="button" class="nt-item ${n.read ? "" : "unread"}" data-id="${esc(n.id)}">
        <span class="material-symbols-outlined text-primary !text-[20px] shrink-0" aria-hidden="true">${NT_ICON[n.kind] || "notifications"}</span>
        <span class="min-w-0 flex-1"><span class="block text-[13px] leading-snug break-words">${esc(n.text)}</span>
          ${n.excerpt ? `<span class="block text-[12px] text-secondary mt-0.5 line-clamp-2 break-words">${esc(fmPlain(n.excerpt))}</span>` : ""}
          <span class="block text-[11px] text-secondary mt-0.5">${esc(fmAgo(n.created_at))}</span></span>
        ${n.read ? "" : `<span class="nt-dot" aria-label="okunmamış"></span>`}</button>`).join("")
      : `<div class="px-4 py-8 text-sm text-secondary text-center">Henüz bildirim yok.</div>`;
    $$(".nt-item", list).forEach(b => b.addEventListener("click", () => ntGo(d.items.find(x => x.id === Number(b.dataset.id)))));
  } catch (err) { list.innerHTML = `<div class="px-4 py-6 text-sm text-error">${esc(err.message)}</div>`; }
}
function ntToggle(open = !ntState.open) {
  ntState.open = open;
  $("#nt-panel").style.display = open ? "" : "none";
  $("#nt-btn").setAttribute("aria-expanded", String(open));
  if (open) ntLoad();
}
async function ntGo(n) {
  ntToggle(false);
  if (!n.read) { pfApi("/api/notifications/read", { method: "POST", body: JSON.stringify({ ids: [n.id] }) }).then(ntPoll).catch(() => {}); }
  if (n.thread_id) {
    fmState.pendingOpen = { id: n.thread_id, reply: n.reply_id };   // loadForum açar (liste yüklemesiyle yarışmasın)
    showView("forum");
  } else if (n.lesson_id) {
    showView("training");
  }
}
(function initNotifications() {
  // Bu blok dosyanın başında çalışır ($ yardımcısı henüz tanımlı değil) → getElementById
  if (!document.getElementById("nt-btn")) return;
  document.getElementById("nt-btn").addEventListener("click", (e) => { e.stopPropagation(); ntToggle(); });
  document.getElementById("nt-all").addEventListener("click", async () => {
    try { await pfApi("/api/notifications/read", { method: "POST", body: JSON.stringify({ all: true }) }); ntLoad(); } catch { /* yok say */ }
  });
  document.addEventListener("click", (e) => { if (ntState.open && !e.target.closest("#nt-wrap")) ntToggle(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ntState.open) ntToggle(false); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) ntPoll(); });
})();

/** Ürün Analizi → "Forumda Tartış": analiz özeti sunucuda kayıttan alınır (istemci değer göndermez). */
async function discussAnalysisInForum(data) {
  const key = ckAnalysisKey(data), market = data.marketplace;
  const label = (data.analysis_mode === "asin" && data.asin_info?.title) || data.keyword;
  showView("forum");
  await fmLoadMeta();
  const v = data.pre_assessment?.verdict;
  fmOpenEditor(null, {
    analysis: { key, marketplace: market, label }, kind: "discussion", categoryName: "Ürün Araştırma & ASIN Doğrulama",
    title: `${data.analysis_mode === "asin" ? data.asin : data.keyword} (${market}) — bu ürüne girilir mi?`.slice(0, 160),
    body: `${v ? `Panelin ön önerisi: ${v}.\n` : ""}Görüşlerinizi bekliyorum: `,
  });
}

function setTeamBadge(n) {
  const b = document.getElementById("nav-team-badge");
  if (b) { b.textContent = n > 99 ? "99+" : String(n || ""); b.style.display = n ? "" : "none"; }
  const t = document.getElementById("tg-new-badge");
  if (t) { t.textContent = b ? b.textContent : String(n || ""); t.style.display = n ? "" : "none"; }
}

function showLogin(errorMsg = "", dismissible = false) {
  const overlay = document.getElementById("login-overlay");
  if (overlay) overlay.style.display = "flex";
  const inv = document.getElementById("login-invite-note");
  if (inv) {
    inv.textContent = inviteCode() ? "Davet bağlantısıyla geldin: \"Yeni Hesap Oluştur\" ile kaydolursan davetin ekibine katılırsın. Bağlantının süresi dolmuşsa ya da iptal edildiyse hesabın yine oluşturulur ama ekip dışı başlarsın." : "";
    inv.style.display = inviteCode() ? "block" : "none";
    if (inviteCode()) document.getElementById("reg-names").style.display = "grid";   // davetle gelen büyük ihtimalle kaydolacak
  }
  const err = document.getElementById("login-error");
  if (err) err.textContent = errorMsg;
  const dismissBtn = document.getElementById("dismiss-login-btn");
  if (dismissBtn) dismissBtn.style.display = dismissible ? "block" : "none";
}
function hideLogin() {
  const overlay = document.getElementById("login-overlay");
  if (overlay) overlay.style.display = "none";
}

async function checkAuthStatus() {
  try {
    const res = await apiFetch(`${API_BASE}/api/auth/status`);
    const s = await res.json();
    authRequiredGlobal = !!s.auth_required;
    emailEnabledGlobal = !!s.email_enabled;
    const fl = document.getElementById("forgot-link"); if (fl) fl.style.display = emailEnabledGlobal ? "" : "none";
    currentUser = { role: s.role || null, user_id: s.user_id || null, email: s.email || null, name: s.name || null };
    const profNav = document.querySelector('.nav-btn[data-view="profile"]');
    if (profNav) profNav.style.display = s.logged_in && s.role ? "" : "none";
    const forumNav = document.querySelector('.nav-btn[data-view="forum"]');
    if (forumNav) forumNav.style.display = s.logged_in && s.role ? "" : "none";
    if (s.logged_in && s.needs_name) showNameGate();
    if (s.logged_in && s.needs_verify) showVerifyGate(s.email);
    ntStart();
    // Ekip Aktivitesi menüsü yalnızca owner'a görünür (yetki yine sunucuda: diğerleri 403)
    const teamNav = document.querySelector('.nav-btn[data-view="team"]');
    if (teamNav) teamNav.style.display = currentUser.role === "owner" ? "" : "none";
    setTeamBadge(currentUser.role === "owner" ? s.new_outsiders_7d : 0);
    if (currentUser.role !== "owner" && $("#view-team")?.classList.contains("active")) showView("home");
    const perfNav = document.querySelector('.nav-btn[data-view="perf"]');
    if (perfNav) perfNav.style.display = currentUser.role === "owner" ? "" : "none";
    if (currentUser.role !== "owner" && $("#view-perf")?.classList.contains("active")) showView("home");

    // Paylaşımlı depolama uyarısı
    const warnEl = document.getElementById("storage-warning");
    if (warnEl && s.storage && s.storage.warning) {
      warnEl.textContent = "⚠ " + s.storage.warning;
      warnEl.style.display = "block";
    } else if (warnEl) {
      warnEl.style.display = "none";
    }

    const chip = document.getElementById("user-chip");
    const logoutBtn = document.getElementById("logout-btn");
    const openLoginBtn = document.getElementById("open-login-btn");
    if (s.auth_required && !s.logged_in) {
      showLogin();
    } else if (!s.logged_in && inviteCode()) {
      showLogin("", true);   // davet bağlantısı: kayıt ekranını göster (auth henüz kapalı olsa da)
    } else {
      hideLogin();
      if (chip) chip.textContent = s.name || (s.logged_in ? "" : (s.auth_required ? "" : "auth kapalı — henüz kullanıcı yok"));
      if (logoutBtn) logoutBtn.style.display = s.logged_in ? "inline-block" : "none";
    }
    // Giriş yapılmamışsa (auth zorunlu olsun olmasın) manuel giriş/kayıt butonu görünsün
    if (openLoginBtn) openLoginBtn.style.display = s.logged_in ? "none" : "inline-block";
    if (s.logged_in && inviteCode()) {
      clearInvite(); window.__plInvite = "";
      showNotice("Davet bağlantıları yeni kayıtlar içindir — zaten bir hesabın var. Bir ekibe eklenmek için panel yöneticisine (owner) başvur.");
    }
    return s;
  } catch {
    // Backend erişilemezse giriş ekranını zorla açma — kullanıcı en azından hatayı görsün
  }
}

async function doAuth(endpoint) {
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  const err = document.getElementById("login-error");
  if (!email || !password) { err.textContent = "E-posta ve şifre gerekli."; return; }
  try {
    const payload = { email, password };
    if (endpoint === "register") {
      // Kayıtta ad ve soyad zorunlu (sunucu da 422 verir)
      const box = document.getElementById("reg-names");
      if (box.style.display === "none") { box.style.display = "grid"; err.textContent = "Yeni hesap için adını ve soyadını da gir."; document.getElementById("reg-first").focus(); return; }
      payload.first_name = document.getElementById("reg-first").value.trim();
      payload.last_name = document.getElementById("reg-last").value.trim();
      if (!payload.first_name || !payload.last_name) { err.textContent = "Ad ve soyad zorunlu."; return; }
      if (inviteCode()) payload.invite = inviteCode();
    }
    const res = await fetch(`${API_BASE}/api/auth/${endpoint}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) { err.textContent = apiErrorText(body, res.status); return; }
    if (endpoint === "register" && body.invite) {
      clearInvite(); window.__plInvite = "";
      if (body.invite.status === "joined") showNotice(`Hoş geldin! "${body.invite.team}" ekibine katıldın.`);
      else showNotice("Davet bağlantısı geçersiz, süresi dolmuş ya da iptal edilmiş — hesabın oluşturuldu ama ekip dışı başladın. Bir ekibe eklenmek için panel yöneticisine başvur.", "warn");
    }
    setToken(body.token);
    hideLogin();
    err.style.color = "";
    if (endpoint === "register" && body.needs_verify && !body.verify_sent) showNotice("Doğrulama e-postası şu an gönderilemedi — açılan ekrandan tekrar gönderebilirsin.", "warn");
    await checkAuthStatus();
    if ($("#view-home")?.classList.contains("active")) loadHome();
    if ($("#view-training")?.classList.contains("active")) loadTraining();
  } catch (e) {
    err.textContent = `Bağlantı hatası: ${e.message}`;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const loginBtn = document.getElementById("login-btn");
  const regBtn = document.getElementById("register-btn");
  const logoutBtn = document.getElementById("logout-btn");
  const openLoginBtn = document.getElementById("open-login-btn");
  const dismissLoginBtn = document.getElementById("dismiss-login-btn");
  if (loginBtn) loginBtn.addEventListener("click", () => doAuth("login"));
  if (regBtn) regBtn.addEventListener("click", () => doAuth("register"));
  if (openLoginBtn) openLoginBtn.addEventListener("click", () => showLogin("", !authRequiredGlobal));
  if (dismissLoginBtn) dismissLoginBtn.addEventListener("click", () => hideLogin());
  const ngForm = document.getElementById("name-gate-form");
  if (ngForm) ngForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const first = document.getElementById("ng-first").value.trim(), last = document.getElementById("ng-last").value.trim();
    const errEl = document.getElementById("ng-error");
    if (!first || !last) { errEl.textContent = "Ad ve soyad zorunlu."; return; }
    try {
      const r = await apiFetch(`${API_BASE}/api/profile`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ first_name: first, last_name: last }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorText(b, r.status));
      location.reload();   // kapı kalktı: tüm görünümleri baştan yükle
    } catch (err) { errEl.textContent = err.message; }
  });
  document.getElementById("ng-logout")?.addEventListener("click", async () => {
    await apiFetch(`${API_BASE}/api/auth/logout`, { method: "POST" }); setToken(""); location.reload();
  });
  // --- E-posta doğrulama kapısı ---
  document.getElementById("verify-logout")?.addEventListener("click", async () => {
    await fetch(`${API_BASE}/api/auth/logout`, { method: "POST", headers: { Authorization: `Bearer ${getToken()}` } }); setToken(""); location.reload();
  });
  document.getElementById("verify-check")?.addEventListener("click", async () => {
    const r = await fetch(`${API_BASE}/api/auth/status`, { headers: { Authorization: `Bearer ${getToken()}` } });
    const s = await r.json().catch(() => ({}));
    if (s.needs_verify) { document.getElementById("verify-msg").textContent = "Henüz doğrulanmamış görünüyor — e-postadaki bağlantıya tıkladın mı?"; return; }
    location.reload();
  });
  document.getElementById("verify-resend")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget, msg = document.getElementById("verify-msg"); btn.disabled = true;
    try {
      const r = await fetch(`${API_BASE}/api/auth/resend-verification`, { method: "POST", headers: { Authorization: `Bearer ${getToken()}` } });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorText(b, r.status));
      msg.style.color = "var(--primary)"; msg.textContent = b.already ? "Adresin zaten doğrulanmış — devam edebilirsin." : "Gönderildi — gelen kutunu kontrol et.";
    } catch (err) { msg.style.color = ""; msg.textContent = err.message; }
    finally { setTimeout(() => { btn.disabled = false; }, 30000); }
  });
  // --- Şifremi unuttum / sıfırlama ---
  document.getElementById("forgot-link")?.addEventListener("click", () => {
    document.getElementById("forgot-email").value = document.getElementById("login-email").value.trim();
    document.getElementById("forgot-msg").textContent = "";
    document.getElementById("forgot-overlay").style.display = "flex";
  });
  document.getElementById("forgot-back")?.addEventListener("click", () => { document.getElementById("forgot-overlay").style.display = "none"; });
  document.getElementById("forgot-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("forgot-msg"), email = document.getElementById("forgot-email").value.trim();
    if (!email) { msg.textContent = "E-posta adresini yaz."; return; }
    const btn = e.submitter; if (btn) btn.disabled = true;
    try { const b = await postJson("/api/auth/forgot", { email }); msg.style.color = "var(--primary)"; msg.textContent = b.message; }
    catch (err) { msg.style.color = ""; msg.textContent = err.message; }
    finally { if (btn) btn.disabled = false; }
  });
  document.getElementById("reset-cancel")?.addEventListener("click", () => { document.getElementById("reset-overlay").style.display = "none"; MAIL_LINK.reset = ""; });
  document.getElementById("reset-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("reset-msg"), p1 = document.getElementById("reset-pass").value, p2 = document.getElementById("reset-pass2").value;
    if (p1.length < 6) { msg.textContent = "Şifre en az 6 karakter olmalı."; return; }
    if (p1 !== p2) { msg.textContent = "Şifreler aynı değil."; return; }
    try {
      await postJson("/api/auth/reset", { token: MAIL_LINK.reset, password: p1 });
      MAIL_LINK.reset = ""; setToken("");
      document.getElementById("reset-overlay").style.display = "none";
      showLogin("Şifren değiştirildi — yeni şifrenle giriş yap.");
      document.getElementById("login-error").style.color = "var(--primary)";
    } catch (err) { msg.textContent = err.message; }
  });
  const noticeClose = document.getElementById("app-notice-close");
  if (noticeClose) noticeClose.addEventListener("click", () => { document.getElementById("app-notice").style.display = "none"; });
  if (logoutBtn) logoutBtn.addEventListener("click", async () => {
    await apiFetch(`${API_BASE}/api/auth/logout`, { method: "POST" });
    setToken("");
    location.reload();
  });
  ["login-email", "login-password"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("keydown", e => { if (e.key === "Enter") doAuth("login"); });
  });

  // Toplu temizleme ("Tümünü Temizle") bilinçli olarak YOK — kayıtlar yalnızca tek tek silinir.

  // Ana Sayfa varsayılan görünüm: yalnızca DB okuyan uçlar (MCP çağrısı YOK).
  // Giriş zorunlu ve oturum yoksa 401 yerine önce girişi bekle.
  handleVerifyLink().then(checkAuthStatus).then(s => {
    handleResetLink();
    if (s && s.auth_required && !s.logged_in) return;
    if (s && s.logged_in && s.role && location.hash === "#training") { showView("training"); return; }
    if (s && s.logged_in && s.role && location.hash === "#bildirim-ayarlari") { pfState.tab = "notif"; showView("profile"); return; }
    if (s && s.logged_in && s.role && /^#forum\/\d+$/.test(location.hash)) { showView("forum"); return; }   // doğrudan başlık linki
    if (s && s.logged_in && s.role === "owner" && location.hash === "#perf") { showView("perf"); return; }   // Trello kartındaki bağlantı
    if ($("#view-home")?.classList.contains("active")) loadHome();
  });
});


const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------------------------------------------------------------------
// Navigasyon
// ---------------------------------------------------------------------------
function showView(view) {
  $$(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.view === view));
  $$(".view").forEach(v => v.classList.remove("active"));
  $(`#view-${view}`).classList.add("active");
  if (view === "history") loadHistory();
  if (view === "decisions") loadDecisions();
  if (view === "reports") loadReports();
  if (view === "home") loadHome();
  if (view === "settings") loadSettings();
  if (view === "training") loadTraining();
  if (view === "checklists") loadChecklists();
  if (view === "launch") lrEnsureVars();
  if (view === "team") loadTeamAdmin();
  if (view === "perf") loadPerf();
  else tpCloseDrawer();
  if (view === "profile") loadProfile();
  if (view === "forum") loadForum();
  if (view === "trends") { updateTrendsStale(); loadTrendCategories(); }
  // Chart.js gizli (display:none) kapsayıcıda 0 boyutla çizer — veri
  // görünümleri yalnızca görünür olduklarında (yeniden) render edilir.
  if (view === "keywords") renderKeywordView();
  if (view === "competitors") renderCompetitorView();
  window.scrollTo({ top: 0 });
}
$$(".nav-btn").forEach(btn => btn.addEventListener("click", () => showView(btn.dataset.view)));
$$("[data-goto]").forEach(btn => btn.addEventListener("click", () => showView(btn.dataset.goto)));

/** Üst çubuktaki veri durumu chip'i ("Veri Hazır · Son çekim …") */
function setDataState(kind, text) {
  const chip = $("#data-state-chip");
  if (!chip) return;
  chip.className = `chip chip-dot ${kind} hidden sm:inline-flex`;
  chip.textContent = text;
}

// ---------------------------------------------------------------------------
// Arama formu
// ---------------------------------------------------------------------------
// Son başarılı analiz yanıtı — Keyword Araştırma ve Rakip Analizi görünümleri
// bu payload'u OLDUĞU GİBİ okur (ek MCP çağrısı ya da yeniden hesaplama yok).
let lastAnalysis = null;
let analysisBusy = false;

/** Tüm görünümlerdeki durum satırlarını aynı anda günceller */
function setAnalysisStatus(text, cls = "") {
  $$("#status-line, .analysis-status").forEach(el => {
    el.textContent = text;
    el.className = `${el.id === "status-line" ? "" : "analysis-status "}status-line mt-3 ${cls}`.trim();
  });
}

let lastAnalysisArgs = null;
/** Analizin ilk çekildiği an (sunucunun first_fetched_at'ı; yoksa payload'daki fetched_at_iso) → "07.11.2026 14:05" */
function fmtReportDate(data) {
  const t = data?.first_fetched_at ? new Date(data.first_fetched_at * 1000)
    : data?.fetched_at_iso ? new Date(data.fetched_at_iso) : null;
  return t && !isNaN(t) ? t.toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
}
/** Önbellek süresi (sunucudan) → "30 gün" / "72 saat" */
function cacheTtlText(data) {
  const sec = Number(data?.cache_ttl_seconds) || 30 * 86400;
  return sec >= 86400 && sec % 86400 === 0 ? `${sec / 86400} gün` : `${Math.round(sec / 3600)} saat`;
}
/** Önbellek yaşı (sn) → "3 saat önce" */
function fmtCacheAge(sec) {
  sec = Number(sec) || 0;
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} dk önce`;
  if (sec < 86400) return `${Math.round(sec / 3600)} saat önce`;
  const d = Math.floor(sec / 86400), h = Math.round((sec % 86400) / 3600);
  return `${d} gün${h ? ` ${h} saat` : ""} önce`;
}

/**
 * Tek analiz giriş noktası: Ürün Analizi formu, üst arama çubuğu, Keyword
 * Araştırma formu ve "yeniden analiz" butonları hepsi bunu çağırır — backend
 * sözleşmesi (/api/analyze, /api/analyze-asin) öncekiyle birebir aynı.
 */
async function runAnalysis(keyword, marketplace, categoryOverride = "", forceRefresh = false) {
  keyword = (keyword || "").trim();
  if (!keyword || analysisBusy) return;
  // Reverse ASIN kayıtları geçmişte "B0XXXXXXXX — başlık" olarak tutuluyor; yeniden
  // analizde yalnızca ASIN'i gönder (aksi halde başlık keyword olarak aranırdı).
  const asinPrefix = keyword.match(/^(B0[A-Z0-9]{8})\s+—\s/i);
  if (asinPrefix) keyword = asinPrefix[1];
  // Kayıt anahtarı "ASIN:B0.." (Geçmiş, Raporlar, Kararlar) → yalnızca ASIN
  keyword = keyword.replace(/^ASIN:\s*/i, "");

  $("#kw-input").value = keyword;
  $("#market-input").value = marketplace;
  const kwvInput = $("#kwv-input");
  if (kwvInput) { kwvInput.value = keyword; $("#kwv-market").value = marketplace; }

  analysisBusy = true;
  $$("#search-btn, .analyze-submit").forEach(b => { b.disabled = true; });
  setDataState("warn", "Veri çekiliyor…");

  try {
    // ASIN mi keyword mü? (B0 + 8 alfanümerik = Amazon ASIN formatı)
    const isAsin = /^B0[A-Z0-9]{8}$/i.test(keyword);
    setAnalysisStatus(isAsin
      ? "Reverse ASIN yapılıyor — ürün, keyword'leri ve pazarı çekiliyor…"
      : "SellerSprite MCP'den veri çekiliyor… (9-10 çağrı, birkaç saniye sürebilir)", "loading");

    const res = isAsin
      ? await apiFetch(`${API_BASE}/api/analyze-asin`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ asin: keyword, marketplace, ...preCostBody(), ...(forceRefresh ? { force_refresh: true } : {}) }),
        })
      : await apiFetch(`${API_BASE}/api/analyze`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            keyword, marketplace, ...preCostBody(),
            ...(categoryOverride ? { category_override_node_id: categoryOverride } : {}),
            ...(forceRefresh ? { force_refresh: true } : {}),
          }),
        });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }
    const data = await res.json();
    setAnalysisStatus(data.source === "cache"
      ? `Kayıtlı veri yüklendi — ilk rapor tarihi ${fmtReportDate(data)} (${fmtCacheAge(data.cache_age_seconds)}). ${cacheTtlText(data)} içinde aynı arama MCP kotası harcamaz. Güncel veri için "Yeni veri çek".`
      : "canlı SellerSprite verisi yüklendi");
    lastAnalysisArgs = { keyword, marketplace, categoryOverride };
    lastAnalysis = data;
    kwvResetSort();  // yeni analiz: sıralama varsayılana (Relevancy / Traffic Share, azalan)
    renderPanel(data);
    renderDataViews();
    const t = data.fetched_at_iso ? new Date(data.fetched_at_iso) : new Date();
    setDataState("ok", `Veri Hazır · Son çekim: ${t.toLocaleTimeString("tr-TR")}`);
  } catch (err) {
    setAnalysisStatus(`Hata: ${err.message}`, "error");
    setDataState("bad", "Veri çekilemedi");
  } finally {
    analysisBusy = false;
    $$("#search-btn, .analyze-submit").forEach(b => { b.disabled = false; });
  }
}

$("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  runAnalysis($("#kw-input").value, $("#market-input").value, $("#category-override-input").value.trim());
});
$("#global-search-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#global-search-input");
  const kw = input.value.trim();
  if (!kw) return;
  input.value = "";
  // Veri görünümlerinden birindeysen orada kal; değilse Ürün Analizi'ne geç
  const active = $(".view.active")?.id?.replace("view-", "");
  if (!["search", "keywords", "competitors"].includes(active)) showView("search");  // Ana Sayfa dahil diğerlerinden Ürün Analizi'ne geç
  runAnalysis(kw, $("#market-input").value);
});

// ---------------------------------------------------------------------------
// Panel render
// ---------------------------------------------------------------------------
function renderPanel(data) {
  const tpl = $("#tpl-panel").content.cloneNode(true);
  const root = tpl.querySelector(".panel");
  const isAsinMode = data.analysis_mode === "asin";

  // --- Başlık kartı: chip'ler, başlık, kategori breadcrumb ---
  const chips = [];
  if (isAsinMode && data.asin) chips.push(`<span class="chip">ASIN: ${esc(data.asin)}</span>`);
  chips.push(`<span class="chip">Pazar: ${esc(data.marketplace)}</span>`);
  chips.push(data.source === "cache"
    ? `<span class="chip chip-dot warn" title="Ekipten biri bu ürünü son ${esc(cacheTtlText(data))} içinde araştırdı; kayıtlı SellerSprite verisi gösteriliyor — MCP kotası harcanmadı">Kayıtlı veri · ${esc(fmtCacheAge(data.cache_age_seconds))}</span>`
    : `<span class="chip chip-dot ok">Canlı SellerSprite MCP Verisi</span>`);
  chips.push(`<span class="chip na" title="Bu verinin SellerSprite'tan ilk çekildiği an. Kayıtlı veri ${esc(cacheTtlText(data))} boyunca ekipteki herkese aynen gelir; süre bu tarihten sayılır.">İlk rapor tarihi: ${esc(fmtReportDate(data))}</span>`);
  if (data.source === "cache") chips.push(`<button type="button" class="panel-refresh btn btn-outline btn-sm !h-[30px]" title="Kayıtlı veriyi atla, SellerSprite'tan güncel veriyi çek (MCP kotası harcar). Yeni veri ekip için yeni kayıt olur."><span class="material-symbols-outlined">refresh</span>Yeni veri çek</button>`);
  root.querySelector(".panel-chips").innerHTML = chips.join("");
  root.querySelector(".panel-refresh")?.addEventListener("click", () => {
    const a = lastAnalysisArgs || {};
    runAnalysis(a.keyword || data.asin || data.keyword, a.marketplace || data.marketplace, a.categoryOverride || "", true);
  });
  root.querySelector(".kw-title").textContent = (isAsinMode && data.asin_info?.title) || data.keyword;

  if (data.category_used) {
    // "A:B:C (gerçek rakip ürün verisinden)" -> breadcrumb + kaynak notu
    const m = String(data.category_used).match(/^(.*?)\s*(\([^()]*\))?\s*$/);
    const path = (m && m[1]) || "";
    const note = (m && m[2]) || "";
    const parts = path.split(/\s*[:›>]\s*/).filter(Boolean);
    root.querySelector(".kw-breadcrumb").innerHTML = parts.length
      ? `<span class="material-symbols-outlined" style="font-size:15px">category</span>` +
        parts.map(p => `<span>${esc(p)}</span>`).join(`<span class="material-symbols-outlined" style="font-size:14px">chevron_right</span>`)
      : "";
    root.querySelector(".kw-sub").innerHTML = note
      ? `<span class="inline-flex items-center gap-1 text-primary font-medium"><span class="material-symbols-outlined" style="font-size:15px">verified</span>Kategori kaynağı</span> ${esc(note.replace(/^\(|\)$/g, ""))}`
      : (!parts.length ? esc(data.category_used) : "");
  }

  // --- Ön öneri rozeti ---
  const pa = data.pre_assessment || {};
  const badge = root.querySelector(".verdict-badge");
  const verdictHint = root.querySelector(".verdict-hint");
  const VERDICT_CLASS = { "Uygun": "uygun", "Sınırda": "sinirda", "Elenmiş": "elenmis" };
  const VERDICT_HINT = { "Uygun": "İlk bakışta girilebilir", "Sınırda": "Yüksek dikkat gerektirir", "Elenmiş": "Zorlu pazar" };
  // Ön öneri kuralı SUNUCUDAN gelir (tek kaynak: scoring.py UYGUN_MAX_NEGATIVE / ELIMINATE_AT).
  // Kural yoksa (beklenmedik eski yanıt) panel yeniden hesaplamaz, sunucunun önerisini gösterir.
  const rule = pa.rule && Number.isFinite(pa.rule.uygun_max_negative) && Number.isFinite(pa.rule.eliminate_at) ? pa.rule : null;
  const verdictFor = (n) => !rule ? null : n <= rule.uygun_max_negative ? "Uygun" : n < rule.eliminate_at ? "Sınırda" : "Elenmiş";
  const NEG_CHIP = { "Uygun": "ok", "Sınırda": "warn", "Elenmiş": "bad" };
  function setVerdict(verdict, negCount) {
    badge.textContent = verdict || "—";
    badge.className = `verdict-badge ${VERDICT_CLASS[verdict] || "sinirda"}`;
    verdictHint.textContent = VERDICT_HINT[verdict] || "";
    root.querySelector(".neg-count").textContent = negCount ?? "—";
    root.querySelector(".neg-chip").className = `neg-chip chip ${NEG_CHIP[verdict] || "na"}`;
  }
  setVerdict(pa.verdict, pa.negative_count);
  root.querySelector(".neg-rule").textContent = rule ? ` · ${rule.eliminate_at}+ = Elenmiş` : "";
  root.querySelector(".verdict-rule-text").textContent = rule ? rule.text : "";

  // --- Sade dille özet: neden bu karar? ---
  function buildPlainSummary(criteria, verdict) {
    const negatives = criteria.filter(c => c.flag === "OLUMSUZ");
    const naCount = criteria.filter(c => c.flag === "n/a").length;
    const REASON = {
      "Ort. Satış Fiyatı": "ortalama fiyat düşük (kar marjı sıkışır)",
      "Gross Margin": "pazarın brüt kar marjı hedefin altında",
      "ACOS": "en ilgili 20 keyword'de reklam maliyeti yüksek",
      "En Büyük Marka Payı": "tek bir marka pazara hakim",
      "Güçlü Yeni Marka (1 yıl)": "son 1 yılda pazara girip tutunabilen marka çok az",
      "Net Kar Marjı (kar analizi)": "girdiğiniz maliyetlerle net kar marjı yetersiz",
    };
    let txt;
    if (!negatives.length) {
      txt = "Tüm kriterler olumlu. Bu pazar ilk bakışta girilebilir görünüyor.";
    } else {
      const reasons = negatives.map(c => REASON[c.label] || c.label).join("; ");
      const head = `${negatives.length} kriter olumsuz, genel değerlendirme ${verdict || "—"}`;
      txt = verdict === "Elenmiş" ? `${head} — bu pazar zorlu görünüyor: ${reasons}.`
        : verdict === "Uygun" ? `${head} (tek başına eleme sebebi değil): ${reasons}.`
        : `${head}: ${reasons}.`;
    }
    if (naCount) txt += ` ${naCount} kriter için veri yok.`;
    return `<div class="font-medium">${esc(txt)}</div><div class="text-xs text-secondary mt-1">Son karar sizindir — aşağıdaki kriter kartlarını ve verileri inceleyip Pazar Kararı'nı işaretleyin.</div>`;
  }
  const summaryEl = root.querySelector(".verdict-summary");

  // --- Ön değerlendirme: mevcut 6 kriter (scoring.py) — yalnızca görsel katman ---
  const critGrid = root.querySelector(".crit-grid");
  // KRİTİK DÜZELTME: eskiden büyüklüğe bakarak ("< 3 ise yüzdedir") tahmin
  // ediyordu — "Güçlü Yeni Marka" gibi düz SAYI kriterlerinde (örn. 2 marka)
  // bunu yanlışlıkla "200.0%" gösteriyordu (gerçek kullanıcı raporuyla bulundu).
  // Artık backend'in gönderdiği c.unit alanına göre kesin biçimlendiriyor.
  // Eski önbellek kayıtlarında (unit alanı eklenmeden önce kaydedilmiş) c.unit
  // boş gelir; bu durumda etiketten çıkarım yapıyoruz. Aksi halde "Ort. Satış
  // Fiyatı 35.48" -> "%3548" gibi absürt değerler çıkıyordu.
  const UNIT_BY_LABEL = {
    "Ort. Satış Fiyatı": "usd",
    "Güçlü Yeni Marka (1 yıl)": "count",
  };
  const resolveUnit = (c) => c.unit || UNIT_BY_LABEL[c.label] || "percent";
  const fmtCrit = (v, unit) => {
    if (v === null || v === undefined) return "n/a";
    if (typeof v !== "number") return v;
    if (unit === "count") return String(v);
    if (unit === "usd") return "$" + v.toFixed(2);
    return (v * 100).toFixed(1) + "%";  // "percent" (varsayılan)
  };
  const critContext = buildCriterionContext(data);
  const criteria = (pa.criteria || []).map(c => ({ ...c }));

  function renderCriterion(div, c, idx) {
    const unit = resolveUnit(c);
    const ctx = critContext[c.label] || {};
    const isNetMargin = c.label === "Net Kar Marjı (kar analizi)";
    const flagInfo = c.flag === "OK" ? ["ok", "Olumlu"]
      : c.flag === "OLUMSUZ" ? ["bad", "Olumsuz"]
      : ["na", isNetMargin ? "Veri Bekleniyor" : "Veri Yok"];
    const dirLabel = c.direction === ">=" ? "≥" : "≤";
    const hasVal = typeof c.value === "number";

    // Eşik çubuğu: yüzde kriterleri 0-100% ölçeğinde, diğerleri eşiğin 2 katına kadar
    const scaleMax = unit === "percent"
      ? Math.max(1, hasVal ? c.value : 0)
      : Math.max(c.threshold * 2, hasVal ? c.value * 1.1 : 0) || 1;
    const fillPct = hasVal ? Math.max(0, Math.min(100, (c.value / scaleMax) * 100)) : 0;
    const markerPct = Math.max(0, Math.min(100, (c.threshold / scaleMax) * 100));

    const valueHtml = hasVal
      ? `${fmtCrit(c.value, unit)}${ctx.suffix ? `<small>${ctx.suffix}</small>` : ""}`
      : `<span class="text-outline">—</span>`;
    const vizHtml = typeof ctx.viz === "function" ? ctx.viz(c) : (ctx.viz || "");
    // Kriter 01/03 kâr hesaplayıcısındaki fiyat/ACOS'la değerlendiriliyorsa bunu açıkça söyle (pazar/hesaplanan değer de görünsün)
    const MANUAL_SUB = { "ACOS": ["Kâr hesaplayıcısında girilen ACOS", "hesaplanan"],
                         "Ort. Satış Fiyatı": ["Kâr hesaplayıcısında girilen satış fiyatı", "pazar ortalaması"] };
    const subHtml = c.manual && MANUAL_SUB[c.label]
      ? `<span class="text-tertiary font-semibold">${MANUAL_SUB[c.label][0]}</span> · ${MANUAL_SUB[c.label][1]}: ${c.market_value == null ? "—" : fmtCrit(c.market_value, unit)}`
      : (ctx.sub || "");

    div.className = "crit card";
    div.dataset.label = c.label;
    div.dataset.flag = c.flag;
    div.dataset.direction = c.direction;
    div.dataset.threshold = c.threshold;
    div.dataset.unit = unit;
    div.innerHTML = `
      <div class="crit-head">
        <div class="min-w-0">
          <div class="eyebrow">Kriter ${String(idx + 1).padStart(2, "0")}</div>
          <div class="crit-name">${esc(ctx.title || c.label)}</div>
        </div>
        <span class="crit-flag chip ${flagInfo[0]}">${flagInfo[1]}</span>
      </div>
      <div class="crit-body">
        <div class="min-w-0">
          <div class="crit-val">${valueHtml}</div>
          <div class="crit-sub">${subHtml}</div>
        </div>
        <div class="crit-viz">${vizHtml}</div>
      </div>
      <div class="crit-track">
        <div class="crit-fill ${c.flag === "OK" ? "" : c.flag === "OLUMSUZ" ? "bad" : "na"}" style="width:${fillPct}%"></div>
        <div class="crit-marker" style="left:calc(${markerPct}% - 1px)" title="Eşik"></div>
      </div>
      <div class="crit-foot">
        <span>Eşik: ${dirLabel} ${fmtCrit(c.threshold, unit)}</span>
        <button type="button" class="crit-more">Detay Gör <span class="material-symbols-outlined" style="font-size:16px">expand_more</span></button>
      </div>
      <div class="crit-help">${esc(CRIT_HELP[c.label] || "")}${typeof ctx.detail === "function" ? ctx.detail(c) : ""}${isNetMargin
        ? ` <button type="button" class="crit-goto-profit crit-more">Kâr hesaplayıcıyı aç <span class="material-symbols-outlined" style="font-size:15px">arrow_forward</span></button>` : ""}</div>`;
    div.querySelector(".crit-more").addEventListener("click", () => div.classList.toggle("open"));
    const gotoProfit = div.querySelector(".crit-goto-profit");
    if (gotoProfit) gotoProfit.addEventListener("click", () => {
      activateTab("profit");
      root.querySelector('[data-pane="profit"]').scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  criteria.forEach((c, idx) => {
    const div = document.createElement("div");
    renderCriterion(div, c, idx);
    critGrid.appendChild(div);
  });
  if (summaryEl) summaryEl.innerHTML = buildPlainSummary(criteria, pa.verdict);

  // --- Ön değerlendirmeyi kâr hesaplayıcısıyla CANLI güncelle ---
  // Kriter 03 (ACOS): ACOS alanı başlangıç değerinden (hesaplanan ağırlıklı ACOS) farklıysa o değerle değerlendirilir;
  // aynıysa sunucunun hesapladığı kriter aynen kalır. Kriter 06: hesaplayıcının net marjı. Sunucu kararı kaydederken
  // AYNI kuralla (index._decision_snapshot) karar anındaki verileri saklar.
  const baseCriteria = criteria.map(c => ({ ...c }));
  function rerenderCriterion(idx) {
    const card = [...critGrid.children].find(el => el.dataset.label === criteria[idx].label);
    if (!card) return;
    const wasOpen = card.classList.contains("open");
    renderCriterion(card, criteria[idx], idx);
    if (wasOpen) card.classList.add("open");
  }
  const flagOf = (v, c) => (c.direction === ">=" ? v >= c.threshold : v <= c.threshold) ? "OK" : "OLUMSUZ";
  // value === undefined → dokunma, null → sunucunun kriterine dön, sayı → o değerle değerlendir (manual)
  function overrideCriterion(label, value) {
    const i = criteria.findIndex(c => c.label === label);
    if (i < 0 || value === undefined) return;
    const base = baseCriteria[i];
    criteria[i] = value == null ? { ...base }
      : { ...base, value, flag: flagOf(value, base), manual: true, market_value: base.value };
    rerenderCriterion(i);
  }
  function applyLiveCriteria({ margin, acosPct, salePrice }) {
    overrideCriterion("ACOS", acosPct == null ? acosPct : acosPct / 100);
    overrideCriterion("Ort. Satış Fiyatı", salePrice);
    const mi = criteria.findIndex(c => c.label === "Net Kar Marjı (kar analizi)");
    if (mi >= 0 && margin != null) {
      criteria[mi] = { ...criteria[mi], value: margin, flag: flagOf(margin, criteria[mi]) };
      rerenderCriterion(mi);
    }

    // Toplam olumsuz sayısını ve ön öneriyi SUNUCUNUN kuralıyla yeniden hesapla
    const negCount = criteria.filter(x => x.flag === "OLUMSUZ").length;
    const newVerdict = verdictFor(negCount) ?? pa.verdict;
    setVerdict(newVerdict, negCount);
    // Geçmiş / Ana Sayfa sunucunun kaydettiği öneriyi gösterir (kâr hesaplayıcısının başlangıç değerleriyle);
    // kullanıcı ACOS'u/maliyetleri burada değiştirip öneriyi değiştirirse bunu açıkça söyle.
    const savedNote = root.querySelector(".verdict-saved-note");
    if (savedNote) {
      const differs = data.profit_inputs && pa.verdict && newVerdict !== pa.verdict;
      savedNote.textContent = differs
        ? `Kâr hesaplayıcısında değiştirdiğiniz değerlerle (satış fiyatı / ACOS / maliyetler) yeniden hesaplandı. Pazar kararı kaydedilirken bu güncel değerler ve öneri saklanır. Geçmiş ve Ana Sayfa'daki ilk ön öneri: ${pa.verdict} (başlangıç değerleriyle).`
        : "";
      savedNote.style.display = differs ? "" : "none";
    }
    if (summaryEl) summaryEl.innerHTML = buildPlainSummary(criteria, newVerdict);
  }

  // --- Detay sekmeleri ---
  function activateTab(name) {
    root.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
    root.querySelectorAll(".tab-pane").forEach(p => p.classList.toggle("active", p.dataset.pane === name));
  }
  root.querySelectorAll(".tab-btn").forEach(b => b.addEventListener("click", () => activateTab(b.dataset.tab)));

  // ASIN modunda "İlgililik" sütunu aslında TRAFİK PAYI'nı gösteriyor — başlığı düzelt
  const relHeader = root.querySelector(".th-relevancy");
  if (relHeader && isAsinMode) {
    relHeader.textContent = "Traffic Share";
    relHeader.title = "Bu ürünün toplam trafiğinin yüzde kaçı bu kelimeden geliyor";
  }

  // --- ASIN bilgi bloğu (yalnızca reverse ASIN modunda) ---
  if (isAsinMode && data.asin_info) {
    const block = root.querySelector(".asin-info-block");
    const grid = root.querySelector(".asin-info-grid");
    if (block && grid) {
      block.style.display = "block";
      const a = data.asin_info;
      const cells = [
        ["ASIN", a.asin], ["Marka", a.brand], ["Fiyat", a.price != null ? "$" + Number(a.price).toFixed(2) : null],
        ["Aylık Satış", a.units != null ? fmtCompact(a.units) : null],
        ["Aylık Ciro", a.revenue != null ? "$" + fmtCompact(Math.round(a.revenue)) : null],
        ["BSR", a.bsr], ["Rating", a.rating], ["Review", a.ratings != null ? fmtCompact(a.ratings) : null],
        ["Fulfillment", a.fulfillment], ["Trafik KW Sayısı", a.total_traffic_keywords],
      ].filter(([, v]) => v !== null && v !== undefined);
      grid.innerHTML = cells.map(([l, v]) =>
        `<div class="stat-card"><div class="stat-label">${l}</div><div class="stat-value">${esc(v)}</div></div>`).join("");
    }
  }

  // --- Pazar özeti ---
  const stats = data.market_stats || {};
  const statGrid = root.querySelector(".stat-grid");
  const statEntries = [
    ["Ort. Fiyat", stats.avgPrice, "$", "Pazardaki ürünlerin ortalama satış fiyatı"],
    ["Ort. Rating", stats.avgRating, "", "Pazardaki ürünlerin ortalama yıldız puanı (5 üzerinden)"],
    ["Ort. Review", stats.avgRatings, "compact", "Ürün başına ortalama yorum sayısı. Yüksekse pazara girmek zor."],
    ["Toplam Marka", stats.brands, "", "Pazarda satış yapan toplam marka sayısı"],
    ["Ort. Satıcı", stats.avgSellers, "", "Bir listing'de ortalama kaç satıcı var. Yüksekse Buy Box rekabeti sert."],
    ["Yeni Ürün (12 ay)", stats.newProducts, "", "Son 12 ayda pazara giren ürün sayısı"],
    ["Yeni Ürün Oranı", stats.newProductProportion, "%mul100", "Yeni ürünlerin toplam içindeki payı. Yüksekse pazar hareketli."],
    ["İlk Listing", stats.firstShelfDate, "", "Bu pazardaki en eski ürünün listelenme tarihi. Eskiyse pazar oturmuş."],
  ];
  statEntries.forEach(([label, value, unit, help]) => {
    if (value === undefined || value === null) return;
    const div = document.createElement("div");
    div.className = "stat-card";
    if (help) div.title = help;
    let display = value;
    if (unit === "$") display = "$" + Number(value).toFixed(2);
    if (unit === "compact") display = fmtCompact(value);
    if (unit === "%mul100") {
      const v = Number(value);
      // GÜVENLİK: SellerSprite bazı alanları zaten yüzde (örn. 27.78) bazılarını
      // oran (0.2778) olarak dönebiliyor. Büyüklüğe göre otomatik algıla —
      // >1 ise zaten yüzdedir, tekrar 100'le çarpma (daha önce "%2778.0" hatası buradan geliyordu).
      display = (v > 1 ? v : v * 100).toFixed(1) + "%";
    }
    div.innerHTML = `<div class="stat-label">${label}</div><div class="stat-value">${esc(display)}</div>`;
    statGrid.appendChild(div);
  });

  // --- Grafikler ---
  requestAnimationFrame(() => {
    drawBrandChart(root.querySelector(".chart-brand"), data.brand_concentration || []);
    drawPriceChart(root.querySelector(".chart-price"), data.price_distribution || []);
    drawLaunchChart(root.querySelector(".chart-launch"), data.launch_distribution || []);

    // Search Volume Trend: ÖNCELİK grafik. Grafik çizilemezse (veri yok ya da
    // Chart.js hatası) en azından son 3 ayı YAZI olarak göster — kullanıcı
    // hiçbir durumda elini boş dönmesin.
    const trendCanvas = root.querySelector(".chart-trend");
    const trendFallback = root.querySelector(".chart-fallback-text");
    const svt = data.search_volume_trend || [];
    let chartOk = false;
    if (svt.length) {
      try {
        drawTrendChart(trendCanvas, svt);
        chartOk = true;
      } catch (e) {
        console.error("Search volume grafiği çizilemedi:", e);
      }
    }
    if (!chartOk) {
      trendCanvas.style.display = "none";
      if (trendFallback) {
        trendFallback.style.display = "block";
        if (svt.length) {
          const last3 = svt.slice(-3);
          trendFallback.innerHTML = "Son " + last3.length + " ay arama hacmi:<br>" +
            last3.map(m => `<b>${m.month}:</b> ${(m.search_volume ?? 0).toLocaleString("tr-TR")}`).join(" &nbsp;·&nbsp; ");
        } else {
          trendFallback.textContent = "Search volume verisi bu keyword için şu an mevcut değil.";
        }
      }
    }
  });

  // --- Relevant keywords tablosu (tarayıcıda sıralanır; her yeni analizde varsayılan: Relevancy/Traffic Share ↓) ---
  const tbody = root.querySelector(".kw-tbody");
  const kwSort = { ...KW_SORT_DEFAULT };
  const kwSortedRows = () => sortKeywordRows(data.keyword_rows || [], kwSort.key, kwSort.dir);
  const renderKwTable = () => {
    tbody.innerHTML = "";
    kwSortedRows().forEach(row => {
      const tr = document.createElement("tr");
      const acos = row.acos;
      const acosClass = acos == null ? "" : acos < 0.2 ? "acos-good" : acos < 0.5 ? "acos-mid" : "acos-bad";
      tr.innerHTML = `
      <td class="font-medium">${esc(row.keyword ?? "")}</td>
      <td title="${fmtNum(row.searches)}">${fmtCompact(row.searches)}</td>
      <td title="${fmtNum(row.clicks)}">${fmtCompact(row.clicks)}</td>
      <td title="${fmtNum(row.purchases)}">${fmtCompact(row.purchases)}</td>
      <td title="hesaplanan">${row.click_cvr != null ? (row.click_cvr * 100).toFixed(1) + "%" : "n/a"}</td>
      <td>${row.bid != null ? "$" + row.bid.toFixed(2) : "n/a"}</td>
      <td class="${acosClass}">${acos != null ? (acos * 100).toFixed(1) + "%" : "n/a"}</td>
      <td>${row.cpa != null ? "$" + row.cpa.toFixed(2) : "n/a"}</td>
      <td>${row.relevancy != null ? esc(row.relevancy) + (data.analysis_mode === "asin" ? "%" : "") : "n/a"}</td>`;
      tbody.appendChild(tr);
    });
    markSortedHeaders(root.querySelectorAll(".kw-table th[data-sort]"), kwSort);
  };
  bindSortHeaders(root.querySelectorAll(".kw-table th[data-sort]"), kwSort, renderKwTable);
  renderKwTable();

  // --- Kar analizi (canlı) ---
  const profitInputs = ["cogs", "sale", "fba", "ref", "acos", "ret", "gen"].map(k => root.querySelector(`.p-${k}`));

  // Gerçek pazar verisiyle önceden doldur (kullanıcı hâlâ istediği gibi değiştirebilir)
  const marketAvgPrice = data.market_stats?.avgPrice;
  const acosCrit = (pa.criteria || []).find(c => c.label === "ACOS");
  const weightedAcos = typeof acosCrit?.value === "number" ? acosCrit.value : null;
  const pi = data.profit_inputs;
  let preCost;
  if (pi) {
    // TEK KAYNAK: sunucunun Kriter 06'yı (ve kaydedilen ön öneriyi) hesapladığı değerler (scoring.initial_profit_inputs).
    // Yeniden yuvarlanmadan yazılır → panelin ilk marjı ve ön önerisi Geçmiş/Ana Sayfa'dakiyle birebir aynı.
    const FIELD = { cogs: ".p-cogs", sale: ".p-sale", fba: ".p-fba", ref_rate: ".p-ref", acos: ".p-acos", ret: ".p-ret", gen: ".p-gen" };
    Object.entries(FIELD).forEach(([k, sel]) => { if (typeof pi[k] === "number") root.querySelector(sel).value = String(pi[k]); });
    const src = pi.sources || {};
    preCost = Object.fromEntries(["cogs", "fba", "gen"].map(k => [k, src[k] === "pre_cost" ? pi[k] : null]));
  } else {
    // Eski yanıt (profit_inputs yok): önceki davranış
    if (marketAvgPrice) root.querySelector(".p-sale").value = marketAvgPrice.toFixed(2);
    if (weightedAcos != null) root.querySelector(".p-acos").value = (weightedAcos * 100).toFixed(1);
    if (data.market_return_rate != null) root.querySelector(".p-ret").value = (data.market_return_rate * 100).toFixed(2);
    preCost = readPreCost();
    ["cogs", "fba", "gen"].forEach(k => { if (preCost[k] != null) root.querySelector(`.p-${k}`).value = preCost[k]; });
  }
  // Analiz öncesi girilen maliyetler (opsiyonel): yalnızca DOLU alanlar Kâr bölümüne yazıldı
  const preUsed = [];
  if (preCost.cogs != null) preUsed.push(`COGS $${preCost.cogs.toFixed(2)}`);
  if (preCost.fba != null) preUsed.push(`FBA $${preCost.fba.toFixed(2)}`);
  if (preCost.gen != null) preUsed.push(`Genel gider %${preCost.gen}`);
  const preNote = root.querySelector(".profit-precost-note");
  if (preNote && preUsed.length) {
    preNote.textContent = `✓ Analiz öncesi girilen maliyetler kullanıldı — ${preUsed.join(" · ")}.`;
    preNote.style.display = "";
  }
  // Kaynağını panelde belirt (şeffaflık — hangi değerler gerçek, hangileri hâlâ manuel varsayım)
  const profitSourceNote = root.querySelector(".profit-source-note");
  if (profitSourceNote) {
    const sources = [];
    if (marketAvgPrice) sources.push("Satış Fiyatı: pazar ortalaması");
    if (weightedAcos != null) sources.push(`ACOS: ilk ${pa.acos_detail?.count ?? 5} keyword ağırlıklı (hesaplanan)`);
    if (data.market_return_rate != null) sources.push("Return Rate: pazar ortalaması");
    const manual = ["COGS", "FBA"].filter((_, i) => (i === 0 ? preCost.cogs : preCost.fba) == null);
    profitSourceNote.textContent = sources.length
      ? `✓ Gerçek veriyle dolduruldu — ${sources.join(" · ")}.${manual.length ? ` ${manual.join("/")} hâlâ manuel girilmeli.` : ""} Referral oranı kategoriye göre değiştirilebilir.`
      : "";
  }
  let lastProfitResult = null;  // Excel export'ta kullanılacak
  // ACOS alanının başlangıç değeri (= hesaplanan ağırlıklı ACOS ya da varsayılan) — değişirse Kriter 03 onunla değerlendirilir
  const acosInitial = parseFloat(root.querySelector(".p-acos").value) || 0;
  // Satış fiyatı da aynı kural: başlangıçtan (pazar ortalaması) farklıysa Kriter 01 o fiyatla değerlendirilir
  const saleInitial = parseFloat(root.querySelector(".p-sale").value) || 0;
  const differs = (v, init) => Math.abs(v - init) > 1e-9 ? v : null;
  const currentProfitInputs = () => {
    const [cogs, sale, fba, ref_rate, acos, ret, gen] = profitInputs.map(i => parseFloat(i.value) || 0);
    return { cogs, sale, fba, ref_rate, acos, ret, gen };
  };
  const refUsdEl = root.querySelector(".p-ref-usd");
  const recalcProfit = async () => {
    const [cogs, sale, fba, refRate, acos, ret, gen] = profitInputs.map(i => parseFloat(i.value) || 0);
    // Kriter 01 ve 03 hemen (sunucu yanıtını beklemeden) güncellenir
    applyLiveCriteria({ acosPct: differs(acos, acosInitial), salePrice: differs(sale, saleInitial) });
    // Referral ORAN olarak tutulur; dolar karşılığı = oran × satış fiyatı (fiyat değişince yeniden hesaplanır)
    const ref = refRate / 100 * sale;   // Excel'deki =oran×fiyat formülüyle aynı (yuvarlamasız)
    if (refUsdEl) refUsdEl.textContent = `= $${ref.toFixed(2)}`;
    try {
      const res = await apiFetch(`${API_BASE}/api/profit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cogs, sale_price: sale, fba_fee: fba, referral_fee: ref,
          acos: acos / 100, return_rate: ret / 100, overhead_rate: gen / 100,
        }),
      });
      const p = await res.json();
      lastProfitResult = { ...p, inputs: { cogs, sale, fba, ref, ref_rate: refRate, acos, ret, gen } };
      root.querySelector(".o-adv").textContent = "$" + p.ad_cost.toFixed(2);
      root.querySelector(".o-retc").textContent = "$" + p.return_cost.toFixed(2);
      root.querySelector(".o-tot").textContent = "$" + p.total_cost.toFixed(2);
      root.querySelector(".o-profit").textContent = "$" + p.unit_profit.toFixed(2);
      root.querySelector(".o-margin").textContent = (p.margin * 100).toFixed(1) + "%";
      root.querySelector(".o-roi").textContent = (p.roi * 100).toFixed(1) + "%";
      const profitEl = root.querySelector(".o-profit");
      profitEl.style.color = p.unit_profit < 0 ? "var(--red)" : "var(--text-primary)";
      if (sale > 0) applyLiveCriteria({ margin: p.margin });  // ön değerlendirmeyi canlı güncelle
    } catch { /* backend geçici erişilemezse sessiz geç */ }
  };
  profitInputs.forEach(i => i.addEventListener("input", recalcProfit));
  recalcProfit();

  // --- Top rakipler ---
  let competitorRows = [];  // signal hesaplamasında kullanılacak

  function renderCompetitorRows(rows) {
    const tbody = root.querySelector(".comp-tbody");
    tbody.innerHTML = "";
    if (!rows.length) {
      tbody.innerHTML = "<tr><td colspan='8' class='muted'>Otomatik rakip bulunamadı — ASIN'leri manuel gir.</td></tr>";
      return;
    }
    const domain = AMAZON_DOMAIN[data.marketplace] || "amazon.com";
    rows.forEach(r => {
      const tr = document.createElement("tr");
      const asinOk = /^[A-Z0-9]{10}$/i.test(String(r.asin || ""));
      const isNew = isWithinLastYear(r.availableDate);
      tr.innerHTML = `<td class="l">
          <div class="flex items-center gap-2"><span class="mono font-semibold">${esc(r.asin ?? "")}</span>${isNew ? '<span class="chip warn">Yeni Giriş</span>' : ""}</div>
          <div class="text-xs muted truncate max-w-[280px]" title="${esc(r.title ?? "")}">${esc(r.brand ?? "")}${r.title ? " · " + esc(r.title) : ""}</div>
        </td>
        <td>$${Number(r.price ?? 0).toFixed(2)}</td>
        <td title="${fmtNum(r.units)} adet">${fmtCompact(r.units)} <span class="muted text-xs">adet</span></td>
        <td class="font-semibold" title="$${fmtNum(Math.round(r.revenue || 0))}">$${fmtCompact(Math.round(r.revenue || 0))}</td>
        <td>${r.bsr != null ? '<span class="chip">#' + fmtNum(r.bsr) + "</span>" : "n/a"}</td>
        <td>${r.rating != null ? '<span class="inline-flex items-center gap-1"><span class="material-symbols-outlined text-tertiary-container" style="font-size:15px">star</span>' + r.rating + "</span>" : "n/a"}</td>
        <td title="${fmtNum(r.reviews ?? r.ratings)} yorum">${fmtCompact(r.reviews ?? r.ratings)}</td>
        <td class="!text-center">${asinOk
          ? `<a class="icon-btn" href="https://www.${domain}/dp/${encodeURIComponent(r.asin)}" target="_blank" rel="noopener noreferrer" title="Amazon'da aç" aria-label="Amazon'da aç"><span class="material-symbols-outlined">open_in_new</span></a>`
          : ""}</td>`;
      tbody.appendChild(tr);
    });
  }

  // Otomatik gelen rakipleri (backend'in asin_list çağrısından) hemen göster
  if (data.top_competitors && data.top_competitors.length) {
    competitorRows = data.top_competitors.map(i => ({
      asin: i.asin, brand: i.brand, price: i.price,
      units: i.units ?? 0, revenue: i.revenue ?? 0,
      bsr: i.bsr, rating: i.rating, reviews: i.ratings,
      title: i.title, availableDate: i.availableDate,
    }));
    renderCompetitorRows(competitorRows);
  } else {
    renderCompetitorRows([]);
  }

  root.querySelector(".competitor-fetch-btn").addEventListener("click", async () => {
    const asinsRaw = root.querySelector(".competitor-asins").value.trim();
    if (!asinsRaw) return;
    const asins = asinsRaw.split(",").map(s => s.trim()).filter(Boolean);
    const tbody = root.querySelector(".comp-tbody");
    tbody.innerHTML = "<tr><td colspan='8' class='muted'>yükleniyor…</td></tr>";
    try {
      const res = await apiFetch(`${API_BASE}/api/competitors`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asins, marketplace: data.marketplace }),
      });
      const result = await res.json();
      const items = result?.data?.items || result?.items || [];
      competitorRows = items.map(i => ({
        asin: i.asin, brand: i.brand, price: i.price ?? i.averagePrice,
        units: i.units ?? i.amzUnit ?? 0, revenue: i.revenue ?? i.amzSales ?? 0,
        bsr: i.bsr, rating: i.rating, reviews: i.ratings,
        title: i.title, availableDate: i.availableDate,
      }));
      renderCompetitorRows(competitorRows);
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan='8' class='muted'>Hata: ${esc(err.message)}</td></tr>`;
    }
  });

  // --- Hercules Signal Engine ---
  root.querySelector(".signal-compute-btn").addEventListener("click", async () => {
    const status = root.querySelector(".signal-status");
    status.textContent = "hesaplanıyor…";
    try {
      const payload = buildSignalsPayload(data, competitorRows, root);
      const res = await apiFetch(`${API_BASE}/api/signals`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.detail || `HTTP ${res.status}`); }
      const result = await res.json();
      status.textContent = competitorRows.length
        ? "rakip verisiyle hesaplandı"
        : "yaklaşık hesaplandı (rakip verisi çekilmedi — pazar ortalamaları kullanıldı)";
      renderSignalResults(root, result);
    } catch (err) {
      status.textContent = `Hata: ${err.message}`;
    }
  });

  // --- Proof Assets ---
  const refreshProofAssets = async () => {
    const res = await apiFetch(`${API_BASE}/api/proof-assets/${encodeURIComponent(data.keyword)}`);
    const result = await res.json();
    const list = root.querySelector(".proof-list");
    list.innerHTML = "";
    (result.assets || []).forEach(a => {
      const div = document.createElement("div");
      div.className = "proof-item";
      div.innerHTML = `<span>${esc(a.type)} <span class="muted">(${a.points}p)</span> ${a.note ? "· " + esc(a.note) : ""}</span>
        <span style="display:flex;align-items:center;gap:8px;">
          <span class="proof-item-status ${esc(a.status)}">${esc(a.status)}</span>
          ${a.status === "pending" ? `<button data-id="${a.id}">Onayla</button>` : ""}
        </span>`;
      const btn = div.querySelector("button");
      if (btn) btn.addEventListener("click", async () => {
        await apiFetch(`${API_BASE}/api/proof-assets/approve`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ asset_id: a.id, approved_by: "ekip" }),
        });
        refreshProofAssets();
      });
      list.appendChild(div);
    });
    root.querySelector(".proof-total-val").textContent = result.proof_score?.score ?? 0;
  };
  root.querySelector(".proof-add-btn").addEventListener("click", async () => {
    const type = root.querySelector(".proof-type-select").value;
    const note = root.querySelector(".proof-note").value;
    await apiFetch(`${API_BASE}/api/proof-assets`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword: data.keyword, type, note }),
    });
    root.querySelector(".proof-note").value = "";
    refreshProofAssets();
  });
  refreshProofAssets();

  // --- Pazar kararı kaydet ---
  // Karar, kaydedildiği andaki verilerle saklanır: kâr hesaplayıcısının SON değerleri (ACOS dahil) gönderilir,
  // sunucu kriterleri + ön öneriyi kayıtlı pazar verisiyle aynı kuralla kurar (index._decision_snapshot).
  const decisionLast = root.querySelector(".decision-last");
  const showLastDecision = (d) => {
    if (!decisionLast) return;
    if (!d) { decisionLast.style.display = "none"; return; }
    decisionLast.innerHTML = decisionRecordHtml(d, { open: false });
    bindSnapToggles(decisionLast);
    decisionLast.style.display = "";
  };
  apiFetch(`${API_BASE}/api/decision/latest?${new URLSearchParams({ keyword: ckAnalysisKey(data), marketplace: data.marketplace })}`)
    .then(r => r.ok ? r.json() : null)
    .then(b => {
      const d = b?.decision;
      if (!d) return;
      const sel = root.querySelector(".decision-select");
      if (sel && !sel.value) sel.value = d.decision;
      showLastDecision(d);
    })
    .catch(() => { /* son karar gösterilemezse panel yine çalışır */ });
  root.querySelector(".decision-save").addEventListener("click", async (e) => {
    const decision = root.querySelector(".decision-select").value;
    const note = root.querySelector(".decision-note").value;
    const msg = root.querySelector(".decision-saved-msg");
    if (!decision) { msg.textContent = "Önce bir karar seçin."; return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await apiFetch(`${API_BASE}/api/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // ASIN modunda karar da sorgu kaydıyla aynı anahtarla ("ASIN:B0..") — Raporlar'da tek satır olsun
        body: JSON.stringify({ keyword: ckAnalysisKey(data), marketplace: data.marketplace, decision, note,
                               profit_inputs: currentProfitInputs() }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(apiErrorText(b, res.status));
      msg.textContent = `✓ kaydedildi · ${new Date().toLocaleTimeString("tr-TR")}`;
      showLastDecision({ decision, note: note.trim(), decided_at: b.decided_at, snapshot: b.snapshot });
    } catch (err) {
      msg.textContent = `Kaydedilemedi: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });

  // --- Excel export: tam rapor ---
  root.querySelector(".export-report-btn").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const originalHtml = btn.innerHTML;
    btn.textContent = "hazırlanıyor…";
    try {
      const exportPayload = { ...data, profit_analysis: lastProfitResult };
      const res = await apiFetch(`${API_BASE}/api/export/report`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(exportPayload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await downloadBlob(res, `${data.keyword}_rapor.xlsx`);
    } catch (err) {
      alert(`Excel oluşturulamadı: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  });

  // --- Excel export: sadece keyword tablosu ---
  root.querySelector(".export-keywords-btn").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const originalHtml = btn.innerHTML;
    btn.textContent = "hazırlanıyor…";
    try {
      const res = await apiFetch(`${API_BASE}/api/export/keywords`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: data.keyword, keyword_rows: kwSortedRows() }),  // ekrandaki sırayla
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await downloadBlob(res, `${data.keyword}_keywords.xlsx`);
    } catch (err) {
      alert(`Excel oluşturulamadı: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  });

  // --- Kontrol listesi başlat (sunucu, kayıtlı analizin ANLIK KOPYASINI alır; MCP çağrısı yok) ---
  root.querySelector(".ck-start-btn").addEventListener("click", (e) => startChecklist(data, e.currentTarget));
  const discussBtn = root.querySelector(".fm-discuss-btn");
  discussBtn.style.display = currentUser.role ? "" : "none";
  discussBtn.addEventListener("click", () => discussAnalysisInForum(data));
  root.querySelector(".lr-start-btn").addEventListener("click", () => openLaunchReport(data));

  const container = $("#result-container");
  container.innerHTML = "";
  container.appendChild(tpl);

}

async function downloadBlob(response, filename) {
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  // Türkçe harfler korunur (sunucu da RFC 5987 filename* gönderiyor); yalnızca dosya sisteminde yasak karakterler _
  a.download = filename.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_");
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Büyük sayıları okunabilir kısaltır: 2385059 -> "2,4M", 13392 -> "13,4B" */
function fmtCompact(v) {
  if (v === null || v === undefined || isNaN(v)) return "n/a";
  const n = Number(v);
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1).replace(".", ",") + "M";
  if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1).replace(".", ",") + "B";
  return n.toLocaleString("tr-TR");
}

/** Kriterlerin ne anlama geldiğini sade dille açıklar (tooltip için) */
const CRIT_HELP = {
  "Ort. Satış Fiyatı": "Pazardaki ürünlerin ortalama satış fiyatı. Düşük fiyatlı pazarlarda kar marjı sıkışır.",
  "Gross Margin": "Pazardaki ürünlerin ortalama brüt kar marjı. Yüksek olması, fiyatlandırma alanı olduğunu gösterir.",
  "ACOS": "İlgililiği en yüksek 20 keyword'e (SellerSprite ilgililik ≥ 50 havuzundan; ASIN modunda trafik payı en yüksek 20) birlikte reklam verilse oluşacak toplam harcamanın toplam satışa oranı: Σ(bid × tık) ÷ Σ(satış × fiyat). Yüksekse reklamla satmak pahalı demek.",
  "En Büyük Marka Payı": "Pazarın en büyük markasının ciro payı. Tek marka baskınsa girmek zordur.",
  "Güçlü Yeni Marka (1 yıl)": "Son 1 yılda pazara girip üst sıralara çıkabilmiş marka sayısı. Az ise pazar yeni girenlere kapalı demek.",
  "Net Kar Marjı (kar analizi)": "Aşağıdaki kar analizi hesaplayıcısına girdiğiniz maliyetlere göre hesaplanan net kar marjınız.",
};

/** innerHTML'e giden metinler için HTML kaçışı */
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

/** availableDate (ms ya da tarih metni) son 12 ay içinde mi — backend'in "Güçlü Yeni Marka" proxy'siyle aynı pencere */
function isWithinLastYear(v) {
  if (v === null || v === undefined || v === "") return false;
  const t = typeof v === "number" ? v : Date.parse(v);
  if (!isFinite(t)) return false;
  return Date.now() - t <= 365 * 24 * 3600 * 1000;
}

/** Küçük halka gösterge (kriter kartları) */
function ringSvg(fraction, color) {
  const f = Math.max(0, Math.min(1, Number(fraction) || 0));
  const r = 20, c = 2 * Math.PI * r;
  return `<svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
    <circle cx="28" cy="28" r="${r}" fill="none" stroke="#e5eeff" stroke-width="6"/>
    <circle cx="28" cy="28" r="${r}" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round"
      stroke-dasharray="${(f * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 28 28)"/>
    <text x="28" y="31.5" text-anchor="middle" font-size="10.5" font-weight="600" fill="#0b1c30" font-family="Inter,sans-serif">${Math.round(f * 100)}%</text>
  </svg>`;
}
const flagColor = (c) => c.flag === "OK" ? "#005c55" : c.flag === "OLUMSUZ" ? "#ba1a1a" : "#bdc9c6";

/**
 * Mevcut 6 kriterin (scoring.py) kartlarında gösterilecek bağlam + mini görsel.
 * YALNIZCA görsel katman: değer/eşik/flag backend'den gelir, burada yeniden
 * hesaplanmaz — yalnızca payload'daki mevcut alanlar (market_stats, dağılımlar,
 * keyword_rows, top_competitors) açıklama/mini grafik için okunur.
 */
function buildCriterionContext(data) {
  const stats = data.market_stats || {};
  const priceDist = data.price_distribution || [];
  const brands = data.brand_concentration || [];
  const comps = data.top_competitors || [];

  const topBrand = brands.reduce((best, b) =>
    (b.totalRevenueRatio ?? 0) > (best?.totalRevenueRatio ?? -1) ? b : best, null);

  return {
    "Ort. Satış Fiyatı": {
      title: "Ort. Satış Fiyatı",
      suffix: "/ ort.",
      sub: `Kategori ortalama fiyatı${stats.brands != null ? ` · ${fmtNum(stats.brands)} marka` : ""}`,
      viz: () => {
        const vals = priceDist.slice(0, 8).map(i => Number(i.unitsRatio ?? i.ratio ?? i.percentage ?? 0));
        if (!vals.length) return "";
        const max = Math.max(...vals) || 1;
        return `<div class="mini-bars" title="Fiyat dağılımı (satış adedi payı)">${vals.map(v =>
          `<span class="${v === max ? "hl" : ""}" style="height:${Math.max(8, (v / max) * 100)}%"></span>`).join("")}</div>`;
      },
    },
    "Gross Margin": {
      title: "Gross Margin",
      suffix: "brüt marj",
      sub: "Kategori ortalaması (avgProfit)",
      viz: (c) => typeof c.value === "number" ? ringSvg(c.value, flagColor(c)) : "",
    },
    // Kriter 03 — sunucu hesaplar (scoring.weighted_top_acos): Σ(bid×clicks) ÷ Σ(purchases×fiyat), ilgili ilk 20 keyword
    "ACOS": {
      title: `ACOS (ilgili ilk ${data.pre_assessment?.acos_detail?.n ?? 20} keyword, ağırlıklı, hesaplanan)`,
      sub: (() => {
        const d = data.pre_assessment?.acos_detail;
        if (!d || !d.count) return "";
        const base = `${d.count} keyword · toplam harcama ÷ toplam satış`;
        return d.no_sales ? `${base} · satış yok (harcama ${fmtUsd(d.total_spend)})` : base;
      })(),
      viz: (c) => typeof c.value === "number" && c.value <= 1 ? ringSvg(c.value, flagColor(c)) : "",   // %100 üstünde halka yanıltır
      detail: () => {
        const d = data.pre_assessment?.acos_detail;
        if (!d || !d.count) return "";
        const rankLbl = d.rank_field === "trafficPercentage" ? "Trafik payı" : "Relevancy";
        const rankFmt = (v) => v == null ? "—" : d.rank_field === "trafficPercentage" ? `%${(v * 100).toFixed(1)}` : esc(v);
        const rows = d.keywords.map(k => `<tr><td class="l"><span class="block min-w-[90px] max-w-[160px] whitespace-normal [overflow-wrap:anywhere]">${esc(k.keyword ?? "")}</span></td>
          <td class="font-semibold ${k.acos == null ? "text-error" : ""}">${k.acos == null ? "satış yok" : fmtPct(k.acos)}</td>
          <td>${fmtUsd(k.bid)}</td><td>${fmtNum(k.clicks)}</td><td>${fmtNum(k.purchases)}</td><td>${fmtUsd(k.price)}</td><td>${rankFmt(k.rank)}</td></tr>`).join("");
        return `<div class="acos-detail mt-2 overflow-x-auto">
          <div class="text-[11px] font-semibold text-on-surface">Kullanılan ${d.count} keyword${d.count < d.n ? ` (geçerli verisi olan ${d.count} keyword bulundu)` : ""}</div>
          <table class="data-table text-[11.5px] mt-1"><thead><tr><th class="l">Keyword</th><th>ACOS</th><th>Bid</th><th>Tık</th><th>Satış</th><th>Fiyat</th><th>${rankLbl}</th></tr></thead>
          <tbody>${rows}<tr class="font-semibold"><td class="l">Toplam</td><td>${d.value == null ? "—" : fmtPct(d.value)}</td>
          <td></td><td></td><td></td><td></td><td></td></tr></tbody></table>
          <div class="text-[11px] text-secondary mt-1">Harcama ${fmtUsd(d.total_spend)} ÷ satış ${fmtUsd(d.total_sales)}. Eksik verili keyword'ler atlanır.</div>
          ${(d.bands || []).length ? `<div class="text-[11px] mt-2"><span class="font-semibold">Kırılım (bilgi amaçlı, ön öneriye girmez):</span> ${d.bands.map(b =>
            `${esc(b.label)}: <b>${b.value == null ? (b.count ? "satış yok" : "—") : fmtPct(b.value)}</b> <span class="text-secondary">(${b.count} kw)</span>`).join(" · ")}</div>` : ""}</div>`;
      },
    },
    "En Büyük Marka Payı": {
      title: "En Büyük Marka Payı",
      suffix: "tek marka",
      sub: topBrand?.brand ? `Lider: ${esc(topBrand.brand)}` : "Kategori ciro payı",
      viz: (c) => {
        if (typeof c.value !== "number") return "";
        const lead = Math.max(0, Math.min(100, c.value * 100));
        const col = flagColor(c);
        return `<div class="split-bar">
          <div class="labels"><span style="color:${col}">%${lead.toFixed(0)}<br><span class="font-normal">Lider</span></span>
          <span class="text-secondary text-right">%${(100 - lead).toFixed(0)}<br><span class="font-normal">Diğer</span></span></div>
          <div class="bar"><span style="width:${lead}%;background:${col}"></span></div>
        </div>`;
      },
    },
    "Güçlü Yeni Marka (1 yıl)": {
      title: "Güçlü Yeni Marka (1 yıl)",
      suffix: "marka",
      sub: comps.length
        ? `En çok satan ${comps.length} ürün içinde son 1 yılda listelenen farklı marka`
        : "Rakip verisi yok",
      viz: () => {
        if (!comps.length) return "";
        return `<div class="dot-grid" title="Dolu nokta = son 12 ayda listelenen ürün">${comps.slice(0, 20).map(it =>
          `<span class="${isWithinLastYear(it.availableDate) ? "on" : ""}"></span>`).join("")}</div>`;
      },
    },
    "Net Kar Marjı (kar analizi)": {
      title: "Net Kâr Marjı",
      sub: "Birim Maliyet & Kâr hesaplayıcısından (canlı)",
      viz: (c) => typeof c.value === "number" ? ringSvg(c.value, flagColor(c)) : "",
    },
  };
}

function fmtNum(v) {
  if (v == null) return "n/a";
  return Number(v).toLocaleString("tr-TR");
}

// ---------------------------------------------------------------------------
// Grafikler (Chart.js) — SellerSprite alan adları netleşince burada eşleştir
// ---------------------------------------------------------------------------
// Açık tema paleti (Editorial Intelligence token'ları)
const CHART_COLORS = ["#005c55", "#3f6fb0", "#a15600", "#0f9488", "#7a86a8", "#c98a4b", "#80d5cb", "#bec6e0", "#ba1a1a", "#6e7977"];
const CHART_GRID = "#e5eeff";
const CHART_TICK = "#565e74";
if (window.Chart) {
  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.color = CHART_TICK;
}

function baseOptions(extra = {}) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { y: { grid: { color: CHART_GRID }, border: { display: false }, ticks: { color: CHART_TICK } },
              x: { grid: { display: false }, ticks: { color: CHART_TICK } } },
    ...extra,
  };
}
const pctScales = () => ({
  y: { ticks: { callback: v => v + "%", color: CHART_TICK }, grid: { color: CHART_GRID }, border: { display: false } },
  x: { grid: { display: false }, ticks: { color: CHART_TICK } },
});

function drawBrandChart(canvas, items) {
  if (!items || !items.length) return;
  const labels = items.map(b => b.brand ?? b.name ?? "?");
  // GERÇEK ALAN ADI: totalRevenueRatio (gerçek MCP çağrısıyla doğrulandı) — share/percentage yok
  const values = items.map(b => {
    const raw = b.totalRevenueRatio ?? b.share ?? b.percentage ?? 0;
    return raw > 1 ? raw : raw * 100;
  });
  new Chart(canvas, {
    type: "doughnut",
    data: { labels, datasets: [{ data: values, backgroundColor: CHART_COLORS, borderColor: "#ffffff", borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: "62%",
      plugins: { legend: { position: "right", labels: { color: CHART_TICK, boxWidth: 8, boxHeight: 8, usePointStyle: true, font: { size: 11 } } } } },
  });
}

function drawPriceChart(canvas, items) {
  // Backend artık düz liste gönderiyor (data.data?.items sarmalı YOK — gerçek yanıt "data" doğrudan liste)
  if (!items || !items.length) return;
  new Chart(canvas, {
    type: "bar",
    data: { labels: items.map(i => i.label ?? i.range), datasets: [{ data: items.map(i => (i.unitsRatio ?? i.ratio ?? i.percentage ?? 0) * 100), backgroundColor: "#0f766e", borderRadius: 4, maxBarThickness: 36 }] },
    options: baseOptions({ scales: pctScales() }),
  });
}

const LAUNCH_LABEL_TR = {
  "1个月": "≤1 ay", "半年": "~6 ay", "1年半": "~1.5 yıl",
  "2年半": "~2.5 yıl", "3年以上": "3+ yıl",
  "1个月以内": "≤1 ay", "3个月": "~3 ay", "6个月": "~6 ay",
  "1年": "~1 yıl", "2年": "~2 yıl", "3年": "~3 yıl",
};
function translateLaunchLabel(label) {
  return LAUNCH_LABEL_TR[label] || label;
}

function drawLaunchChart(canvas, items) {
  if (!items || !items.length) return;
  new Chart(canvas, {
    type: "bar",
    data: { labels: items.map(i => translateLaunchLabel(i.label ?? i.range)), datasets: [{ data: items.map(i => (i.unitsRatio ?? i.ratio ?? i.percentage ?? 0) * 100), backgroundColor: "#a15600", borderRadius: 4, maxBarThickness: 36 }] },
    options: baseOptions({ scales: pctScales() }),
  });
}

// KRİTİK DÜZELTME: eskiden demand_trend'in glanceViews'ı (KATEGORİ genelinde
// milyonlarca sayfa görüntülenmesi) gösteriliyordu — kullanıcı gerçek ekran
// görüntüsüyle "milyonluk trafik yok, bu keyword'ün search volume'u olmalı"
// diye işaret etti, haklıydı. Artık backend'in ayrıca gönderdiği
// search_volume_trend (keyword_research_trends'ten, keyword'ün KENDİ aylık
// arama hacmi) kullanılıyor — gerçek MCP çağrısıyla doğrulandı.
function drawTrendChart(canvas, items) {
  if (!items || !items.length) return;
  new Chart(canvas, {
    type: "line",
    data: { labels: items.map(i => i.month ?? ""), datasets: [{ data: items.map(i => i.search_volume ?? 0), borderColor: "#005c55", backgroundColor: "rgba(15,118,110,0.10)", fill: true, tension: 0.35, pointRadius: 2, borderWidth: 2 }] },
    options: baseOptions(),
  });
}

// ---------------------------------------------------------------------------
// Geçmiş görünümü
// ---------------------------------------------------------------------------
async function loadHistory() {
  const list = $("#history-list");
  list.innerHTML = "<p class='p-6 text-sm text-secondary'>yükleniyor…</p>";
  try {
    const res = await apiFetch(`${API_BASE}/api/recent`);
    const rows = await res.json();
    list.innerHTML = "";
    if (!rows.length) { list.innerHTML = "<p class='p-6 text-sm text-secondary'>Henüz hiç keyword analiz edilmemiş.</p>"; return; }
    rows.forEach(r => {
      const div = document.createElement("div");
      div.className = "hist-row";
      const date = new Date(r.fetched_at * 1000).toLocaleString("tr-TR");
      const vClass = { "Uygun": "ok", "Sınırda": "warn", "Elenmiş": "bad" }[r.verdict] || "na";
      div.innerHTML = `<span class="hist-kw">${esc(r.keyword)} <span class="hist-meta">(${esc(r.marketplace)})</span></span>
        <span style="display:flex;align-items:center;gap:10px;">
          <span class="chip ${vClass}">${esc(r.verdict ?? "—")}</span>
          <span class="hist-meta">${date}</span>
          <button class="card-delete-btn" title="Bu kaydı sil">&times;</button>
        </span>`;
      div.querySelector(".card-delete-btn").addEventListener("click", async (ev) => {
        ev.stopPropagation();
        if (!confirm(`"${r.keyword}" geçmiş kaydı silinsin mi? Bu ürün için verdiğin pazar kararı da silinir (Raporlar ve Ana Sayfa'dan kalkar).`)) return;
        await apiFetch(`${API_BASE}/api/history/delete`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keyword: r.keyword, marketplace: r.marketplace }),
        });
        loadHistory();
      });
      div.addEventListener("click", () => {
        $("#kw-input").value = r.keyword;
        $("#market-input").value = r.marketplace;
        showView("search");
      });
      list.appendChild(div);
    });
  } catch {
    list.innerHTML = "<p class='p-6 text-sm text-error'>Geçmiş yüklenemedi (backend erişilebilir mi kontrol et).</p>";
  }
}

// ---------------------------------------------------------------------------
// Hercules Signal Engine — payload oluşturma ve sonuç render
// ---------------------------------------------------------------------------
function buildSignalsPayload(data, competitorRows, root) {
  const stats = data.market_stats || {};
  const mainRow = (data.keyword_rows || []).find(
    r => (r.keyword || "").toLowerCase() === data.keyword.toLowerCase()
  ) || (data.keyword_rows || [])[0] || {};

  // 3 aylık arama trendi — demand_trend'den yaklaşık türet (gerçek veri yoksa 0)
  const trendItems = data.demand_trend?.data?.items || data.demand_trend?.items || [];
  let svTrend = 0;
  if (trendItems.length >= 4) {
    const last = trendItems[trendItems.length - 1].glanceViews || 0;
    const prev3 = trendItems[trendItems.length - 4].glanceViews || 1;
    svTrend = (last - prev3) / prev3;
  }

  const brandItems = data.brand_concentration || [];
  const brandShares = brandItems.map(b => {
    const s = b.share ?? b.percentage ?? 0;
    return s > 1 ? s / 100 : s;
  });

  let asinRevenueShares, top10RatingsWeighted, top10ReviewCounts, reportedRevenue, units;
  if (competitorRows.length) {
    const totalRev = competitorRows.reduce((s, r) => s + (r.revenue || 0), 0) || 1;
    asinRevenueShares = competitorRows.map(r => (r.revenue || 0) / totalRev);
    top10RatingsWeighted = competitorRows.map(r => [r.rating || 4.0, (r.revenue || 0) / totalRev]);
    top10ReviewCounts = competitorRows.map(r => r.reviews || 0);
    reportedRevenue = competitorRows[0]?.revenue || stats.avgRevenue || 0;
    units = competitorRows[0]?.units || stats.avgUnits || 0;
  } else {
    // YAKLAŞIK: rakip verisi çekilmedi, pazar ortalamalarıyla kaba tahmin
    asinRevenueShares = brandShares.length ? brandShares : [1];
    top10RatingsWeighted = (brandShares.length ? brandShares : [1]).map(s => [stats.avgRating || 4.0, s]);
    top10ReviewCounts = [stats.avgRatings || 0];
    reportedRevenue = stats.avgRevenue || 0;
    units = stats.avgUnits || 0;
  }

  const certs = root.querySelector(".s-certs").value.split(",").map(s => s.trim()).filter(Boolean);

  return {
    keyword: data.keyword, marketplace: data.marketplace, stage: 1,
    brand_shares: brandShares.length ? brandShares : [1],
    asin_revenue_shares: asinRevenueShares,
    top10_ratings_weighted: top10RatingsWeighted,
    top10_review_counts: top10ReviewCounts,
    new_product_revenue_share: stats.newProductProportion ?? 0,
    search_volume: mainRow.searches || 0,
    sv_trend_pct_3m: svTrend,
    click_cvr: mainRow.click_cvr || 0,
    acos: mainRow.acos || 0,
    avg_price: stats.avgPrice || mainRow.avgPrice || 0,
    reported_revenue: reportedRevenue,
    units: units,
    regulation_risk: +root.querySelector(".s-reg").value,
    ip_trademark_risk: +root.querySelector(".s-ip").value,
    supplier_concentration_risk: +root.querySelector(".s-supc").value,
    return_risk: +root.querySelector(".s-ret").value,
    seasonality_cashflow_risk: +root.querySelector(".s-seas").value,
    review_manipulation_risk: +root.querySelector(".s-revm").value,
    category_key: root.querySelector(".s-category").value.trim() || null,
    provided_certs: certs,
    team_verdict: data.pre_assessment?.verdict || "Sınırda",
  };
}

function renderSignalResults(root, result) {
  root.querySelector(".signal-results").style.display = "block";
  const barsEl = root.querySelector(".signal-bars");
  barsEl.innerHTML = "";
  const signals = [
    ["Market", result.market.score, "#0f766e"],
    ["Demand", result.demand.score, "#3f6fb0"],
    ["Truth", result.truth.score, "#565e74"],
    ["Risk", result.risk.score, "#ba1a1a"],
  ];
  signals.forEach(([label, score, color]) => {
    const row = document.createElement("div");
    row.className = "sig-bar-row";
    row.innerHTML = `<div class="sig-bar-label">${label}</div>
      <div class="sig-bar-track"><div class="sig-bar-fill" style="width:${score}%;background:${color}"></div></div>
      <div class="sig-bar-val">${score.toFixed(1)}</div>`;
    barsEl.appendChild(row);
  });

  root.querySelector(".opp-score-val").textContent = result.opportunity_score.toFixed(1);

  const boBadge = root.querySelector(".blue-ocean-badge");
  boBadge.textContent = result.blue_ocean ? "Blue Ocean" : "Blue Ocean değil";
  boBadge.className = "blue-ocean-badge " + (result.blue_ocean ? "yes" : "no");

  const gateBadge = root.querySelector(".stage-gate-badge");
  gateBadge.textContent = result.stage1_gate.passed ? "Kapı: Geçti" : "Kapı: Bloklu";
  gateBadge.className = "stage-gate-badge " + (result.stage1_gate.passed ? "pass" : "fail");

  root.querySelector(".gate-reasons").textContent = result.stage1_gate.reasons.length
    ? "Sebep: " + result.stage1_gate.reasons.join(" · ")
    : result.stage1_gate.note || "";

  const compBanner = root.querySelector(".compliance-banner");
  if (result.compliance && result.compliance.compliance_review_required) {
    compBanner.style.display = "block";
    compBanner.textContent = `⚠ Uygunluk vetosu aktif — eksik belge: ${result.compliance.missing_certs.join(", ")}. Danışman onayı gerekli (CEO override yok).`;
  } else {
    compBanner.style.display = "none";
  }
}

// ---------------------------------------------------------------------------
// Pazar Kararları (Kanban görünümü)
// ---------------------------------------------------------------------------
const DECISION_COLS = { "Uygun": "uygun", "Sınırda": "sinirda", "Elenmiş": "elenmis" };

async function loadDecisions() {
  const summary = $("#decisions-summary");
  summary.textContent = "yükleniyor…";
  try {
    const res = await apiFetch(`${API_BASE}/api/decisions`);
    const grouped = await res.json();

    let total = 0;
    for (const [decision, slug] of Object.entries(DECISION_COLS)) {
      const items = grouped[decision] || [];
      total += items.length;
      $(`#count-${slug}`).textContent = items.length;
      const container = $(`#cards-${slug}`);
      container.innerHTML = "";
      if (!items.length) {
        container.innerHTML = `<div class="decision-empty">Henüz karar yok</div>`;
        continue;
      }
      // en yeni önce (backend zaten decided_at DESC döndürüyor)
      items.forEach(item => {
        const card = document.createElement("div");
        card.className = "decision-card";
        const date = new Date(item.decided_at * 1000).toLocaleDateString("tr-TR");
        card.innerHTML = `
          <div class="decision-card-top">
            <div class="decision-card-kw">${esc(item.keyword)}</div>
            <button class="card-delete-btn" title="Bu kararı sil">&times;</button>
          </div>
          <div class="decision-card-meta"><span>${esc(item.marketplace)}</span><span>${date}</span></div>
          ${item.note ? `<div class="decision-card-note">"${esc(item.note)}"</div>` : ""}
          <div class="snap-host mt-2">
            <button type="button" class="snap-toggle crit-more !text-xs" aria-expanded="false">Karar anındaki veriler${item.snapshot?.verdict ? ` · öneri ${esc(item.snapshot.verdict)}` : ""} <span class="material-symbols-outlined" style="font-size:15px">expand_more</span></button>
            <div class="snap-panel mt-2" hidden>${decisionSnapshotHtml(item.snapshot)}</div>
          </div>
        `;
        bindSnapToggles(card);
        card.querySelector(".card-delete-btn").addEventListener("click", async (ev) => {
          ev.stopPropagation();  // karta tıklama (analiz açma) tetiklenmesin
          if (!confirm(`"${item.keyword}" kararı silinsin mi?`)) return;
          await apiFetch(`${API_BASE}/api/decisions/delete`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keyword: item.keyword, marketplace: item.marketplace }),
          });
          loadDecisions();
        });
        card.addEventListener("click", () => {
          // Sorgu sayfasına dön, keyword'ü doldur, otomatik tekrar analiz et
          showView("search");
          runAnalysis(item.keyword, item.marketplace);
        });
        container.appendChild(card);
      });
    }
    summary.textContent = `toplam ${total} kararlandırılmış keyword`;
  } catch (err) {
    summary.textContent = `Hata: ${err.message}`;
  }
}

// ===========================================================================
// Veri görünümleri: Keyword Araştırma · Rakip Analizi · Raporlar
// YALNIZCA görsel katman — son analiz payload'unu (lastAnalysis) ve mevcut
// /api/decisions + /api/recent uçlarını okur. Hiçbir metrik yeniden
// hesaplanmaz; sıralama/filtreleme/sayfalama tamamen istemci tarafında.
// ===========================================================================

/** Aynı canvas'a tekrar çizmeden önce eski Chart örneğini yok et */
function makeChart(canvas, config) {
  if (!canvas || !window.Chart) return null;
  const old = Chart.getChart(canvas);
  if (old) old.destroy();
  return new Chart(canvas, config);
}

/** Basit sayfalama çubuğu */
function renderPager(el, page, pages, onChange) {
  if (!el) return;
  el.innerHTML = "";
  if (pages <= 1) return;
  const mk = (label, target, { active = false, disabled = false, icon = false } = {}) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `pager-btn${active ? " active" : ""}`;
    b.disabled = disabled;
    b.innerHTML = icon ? `<span class="material-symbols-outlined" style="font-size:16px">${label}</span>` : String(label);
    b.setAttribute("aria-label", icon ? (label === "chevron_left" ? "Önceki sayfa" : "Sonraki sayfa") : `Sayfa ${label}`);
    if (!disabled && !active) b.addEventListener("click", () => onChange(target));
    el.appendChild(b);
  };
  mk("chevron_left", page - 1, { disabled: page <= 1, icon: true });
  const nums = new Set([1, pages, page - 1, page, page + 1].filter(n => n >= 1 && n <= pages));
  let prev = 0;
  [...nums].sort((a, b) => a - b).forEach(n => {
    if (n - prev > 1) { const gap = document.createElement("span"); gap.className = "pager-gap"; gap.textContent = "…"; el.appendChild(gap); }
    mk(n, n, { active: n === page });
    prev = n;
  });
  mk("chevron_right", page + 1, { disabled: page >= pages, icon: true });
}

/** Segment (sekme benzeri) buton grubunu tek seçimli yap */
function bindSegment(container, attr, onChange) {
  if (!container) return;
  container.querySelectorAll(`[data-${attr}]`).forEach(btn => btn.addEventListener("click", () => {
    container.querySelectorAll(`[data-${attr}]`).forEach(b => b.classList.toggle("active", b === btn));
    onChange(btn.dataset[attr]);
  }));
}

const ACOS_CLASS = (acos) => acos == null ? "" : acos < 0.2 ? "acos-good" : acos < 0.5 ? "acos-mid" : "acos-bad";
const fmtPct = (v, d = 1) => v == null || isNaN(v) ? "n/a" : (Number(v) * 100).toFixed(d) + "%";
const fmtUsd = (v, d = 2) => v == null || isNaN(v) ? "n/a" : "$" + Number(v).toFixed(d);

// ---------------------------------------------------------------------------
// KARAR ANINDAKİ VERİLER (market_decision.snapshot_json — sunucu index._decision_snapshot kurar):
// hangi kriter değerleri, ACOS ve maliyetlerle, hangi ön öneriyle karar verildi. Kararlar, Raporlar,
// Ekip Aktivitesi ve Ürün Analizi'ndeki "Son kararınız" aynı görünümü kullanır.
// ---------------------------------------------------------------------------
const SNAP_CHIP = { "Uygun": "ok", "Sınırda": "warn", "Elenmiş": "bad" };
const SNAP_LABEL = { "ACOS": "ACOS (ağırlıklı)", "Net Kar Marjı (kar analizi)": "Net Kâr Marjı" };
function snapCritVal(v, unit) {
  if (v == null || typeof v !== "number") return "—";
  if (unit === "count") return String(v);
  if (unit === "usd") return "$" + v.toFixed(2);
  return (v * 100).toFixed(1) + "%";
}
const snapDate = (ts) => ts ? new Date(ts * 1000).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

function decisionSnapshotHtml(snap) {
  if (!snap || !Array.isArray(snap.criteria)) {
    return `<div class="snap-body text-xs text-secondary">Bu karar, karar anındaki verilerin saklanmasından önce kaydedilmiş — veri yok.</div>`;
  }
  const rows = snap.criteria.map(c => {
    const flag = c.flag === "OK" ? ["ok", "Olumlu"] : c.flag === "OLUMSUZ" ? ["bad", "Olumsuz"] : ["na", "Veri yok"];
    const unit = c.unit || "percent";
    let extra = "";
    const marketLbl = { "ACOS": "Hesaplanan", "Ort. Satış Fiyatı": "Pazar ortalaması" }[c.label];
    if (marketLbl && c.manual) extra = ` <span class="chip warn !text-[10px]" title="${marketLbl}: ${esc(snapCritVal(c.market_value, unit))}">elle</span>`;
    else if (c.label === "ACOS") extra = ` <span class="text-secondary">(hesaplanan)</span>`;
    return `<tr><td class="l">${esc(SNAP_LABEL[c.label] || c.label)}${extra}</td><td class="font-semibold">${esc(snapCritVal(c.value, unit))}</td>
      <td class="text-secondary">${c.direction === ">=" ? "≥" : "≤"} ${esc(snapCritVal(c.threshold, unit))}</td><td><span class="chip ${flag[0]}">${flag[1]}</span></td></tr>`;
  }).join("");
  const pi = snap.profit_inputs || {};
  const pr = snap.profit;
  const acosCrit = snap.criteria.find(c => c.label === "ACOS");
  const priceCrit = snap.criteria.find(c => c.label === "Ort. Satış Fiyatı");
  const inputs = [
    ["Satış fiyatı", `${fmtUsd(pi.sale)}${snap.price_manual ? ` (elle; pazar ort. ${priceCrit && priceCrit.market_value != null ? fmtUsd(priceCrit.market_value) : "—"})` : ""}`],
    ["COGS", fmtUsd(pi.cogs)], ["FBA", fmtUsd(pi.fba)],
    ["Referral", pi.ref_rate == null ? "—" : `%${pi.ref_rate}`],
    ["ACOS", pi.acos == null ? "—" : `%${pi.acos}${snap.acos_manual ? ` (elle; hesaplanan ${acosCrit && acosCrit.market_value != null ? fmtPct(acosCrit.market_value) : "—"})` : ""}`],
    ["İade", pi.ret == null ? "—" : `%${pi.ret}`], ["Genel gider", pi.gen == null ? "—" : `%${pi.gen}`],
  ].map(([k, v]) => `<span><span class="text-secondary">${k}:</span> <b>${esc(v)}</b></span>`).join("");
  const outputs = pr ? `<div class="mt-1"><span class="text-secondary">Sonuç:</span> net marj <b>${fmtPct(pr.margin)}</b> · birim kâr <b>${fmtUsd(pr.unit_profit)}</b> · ROI <b>${fmtPct(pr.roi)}</b></div>` : "";
  return `<div class="snap-body text-xs">
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-secondary">Karar anındaki ön öneri:</span><span class="chip ${SNAP_CHIP[snap.verdict] || "na"}">${esc(snap.verdict || "—")}</span>
      <span class="text-secondary">${snap.negative_count ?? "—"} olumsuz kriter · pazar verisi ${esc(snapDate(snap.data_fetched_at))}</span>
    </div>
    <div class="table-wrap mt-2"><table class="data-table text-[12px]"><thead><tr><th class="l">Kriter</th><th>Değer</th><th>Eşik</th><th>Durum</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1">${inputs}</div>${outputs}
    ${snap.from_panel ? "" : `<div class="mt-1 text-secondary">Karar Raporlar'dan verildi: kâr değerleri kayıtlı analizin başlangıç değerleri (+ analiz öncesi maliyet).</div>`}
  </div>`;
}

/** Kayıtlı bir karar + "Karar anındaki veriler" aç/kapa düğmesi (bindSnapToggles ile bağlanır). */
function decisionRecordHtml(d, { open = false } = {}) {
  const snapVerdict = d.snapshot?.verdict;
  return `<div class="snap-record rounded-xl bg-surface-container-low p-3 text-xs">
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-secondary">Son kararınız:</span><span class="chip ${SNAP_CHIP[d.decision] || "na"}">${esc(d.decision)}</span>
      <span class="text-secondary">${esc(snapDate(d.decided_at))}</span>
      ${snapVerdict && snapVerdict !== d.decision ? `<span class="chip warn" title="Karar anındaki ön öneri: ${esc(snapVerdict)}">Öneriyle farklı</span>` : ""}
      <button type="button" class="snap-toggle crit-more !text-xs" aria-expanded="${open}">Karar anındaki veriler <span class="material-symbols-outlined" style="font-size:15px">expand_more</span></button>
    </div>
    ${d.note ? `<div class="italic text-on-surface-variant mt-1 break-words">"${esc(d.note)}"</div>` : ""}
    <div class="snap-panel mt-2" ${open ? "" : "hidden"}>${decisionSnapshotHtml(d.snapshot)}</div>
  </div>`;
}

function bindSnapToggles(scope) {
  scope.querySelectorAll(".snap-toggle").forEach(btn => btn.addEventListener("click", (e) => {
    e.stopPropagation();   // karta/satıra tıklama (analizi açma) tetiklenmesin
    const panel = btn.closest(".snap-record, .snap-host")?.querySelector(".snap-panel");
    if (!panel) return;
    panel.hidden = !panel.hidden;
    btn.setAttribute("aria-expanded", String(!panel.hidden));
  }));  // Açık paneldeki tıklamalar da karta/satıra geçmesin
  scope.querySelectorAll(".snap-panel").forEach(p => p.addEventListener("click", (e) => e.stopPropagation()));
}
/** Puanı görüntü için 1 haneye yuvarla (değer değişmez, yalnızca biçim) */
const fmtRating = (v) => v == null || v === "" || isNaN(v) ? "n/a" : Number(v).toFixed(1);

function renderDataViews() {
  const active = $(".view.active")?.id;
  if (active === "view-keywords") renderKeywordView();
  if (active === "view-competitors") renderCompetitorView();
}

// ---------------------------------------------------------------------------
// Keyword Araştırma
// ---------------------------------------------------------------------------
// --- Keyword tablosu sıralaması (Ürün Analizi + Keyword Araştırma ortak; tamamen tarayıcıda, MCP yok) ---
// Varsayılan: Relevancy azalan (ASIN modunda aynı alan "Traffic Share" adıyla gösterilir).
const KW_SORT_DEFAULT = { key: "relevancy", dir: -1 };
const KW_TEXT_COLS = new Set(["keyword"]);
const KW_COLLATOR = new Intl.Collator("tr", { sensitivity: "base", numeric: true });

/** Sıralama değeri: Keyword -> metin; diğerleri SAYI ("1,234", "12%" gibi metinler de sayıya çevrilir). Boş/n/a -> null. */
function kwSortValue(row, key) {
  const v = row[key];
  if (KW_TEXT_COLS.has(key)) {
    const t = v == null ? "" : String(v).trim();
    return t === "" ? null : t;
  }
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const t = String(v).replace(/[%,\s$]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Kararlı sıralama; null değerler yön ne olursa olsun en altta, eşitlikte orijinal sıra korunur. */
function sortKeywordRows(rows, key, dir) {
  if (!key) return [...rows];
  return rows.map((r, i) => ({ r, i, v: kwSortValue(r, key) }))
    .sort((a, b) => {
      if (a.v == null || b.v == null) return a.v == null && b.v == null ? a.i - b.i : a.v == null ? 1 : -1;
      const c = KW_TEXT_COLS.has(key) ? KW_COLLATOR.compare(a.v, b.v) : a.v - b.v;
      return c ? c * dir : a.i - b.i;
    })
    .map(x => x.r);
}

/** Başlık tıklaması: yeni sütun -> sayısal azalan / Keyword A→Z; aynı sütun -> yön tersine. */
function bindSortHeaders(ths, state, rerender) {
  ths.forEach(th => {
    th.classList.add("sortable");
    th.setAttribute("role", "button");
    th.tabIndex = 0;
    const go = () => {
      const k = th.dataset.sort;
      if (state.key === k) state.dir *= -1;
      else { state.key = k; state.dir = KW_TEXT_COLS.has(k) ? 1 : -1; }
      rerender();
    };
    th.addEventListener("click", go);
    th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}

function markSortedHeaders(ths, state) {
  ths.forEach(th => {
    const on = th.dataset.sort === state.key;
    th.classList.toggle("sorted", on);
    th.dataset.dir = on ? (state.dir > 0 ? "asc" : "desc") : "";
    th.setAttribute("aria-sort", on ? (state.dir > 0 ? "ascending" : "descending") : "none");
  });
}

const kwvState = { filter: "all", query: "", sortKey: KW_SORT_DEFAULT.key, sortDir: KW_SORT_DEFAULT.dir, page: 1, perPage: 10 };
function kwvResetSort() { kwvState.sortKey = KW_SORT_DEFAULT.key; kwvState.sortDir = KW_SORT_DEFAULT.dir; kwvState.page = 1; }
const kwvSortState = { get key() { return kwvState.sortKey; }, set key(v) { kwvState.sortKey = v; },
                       get dir() { return kwvState.sortDir; }, set dir(v) { kwvState.sortDir = v; } };

function kwvMainRow(data) {
  const rows = data.keyword_rows || [];
  return rows.find(r => (r.keyword || "").toLowerCase() === String(data.keyword || "").toLowerCase())
    // ASIN modunda ana satır = trafik payı en yüksek keyword (sunucudaki ana satır kuralı)
    || (data.analysis_mode === "asin" ? rows.reduce((best, r) => (r.trafficPercentage ?? -1) > (best?.trafficPercentage ?? -1) ? r : best, null) : null)
    || null;
}

/** Keyword Araştırma: filtrelere uyan TÜM satırlar, ekrandaki sırayla (sayfalamadan bağımsız). */
function kwvVisibleRows(data) {
  const minVol = parseFloat($("#kwv-minvol").value) || 0;
  const q = kwvState.query.toLowerCase();
  const rows = (data.keyword_rows || []).filter(r => {
    if (minVol && (r.searches ?? 0) < minVol) return false;
    if (q && !(r.keyword || "").toLowerCase().includes(q)) return false;
    if (kwvState.filter === "highvol" && (r.searches ?? 0) < 10000) return false;
    if (kwvState.filter === "lowacos" && !(r.acos != null && r.acos < 0.2)) return false;
    return true;
  });
  return sortKeywordRows(rows, kwvState.sortKey, kwvState.sortDir);
}

/** Aktif filtreler: Excel başlığı için Türkçe not ve dosya adı eki ({ title, file }); filtre yoksa null. */
function kwvFilterNote(shown, total) {
  const title = [], file = [];
  if (kwvState.filter === "highvol") { title.push("Yüksek Hacim"); file.push("yüksek-hacim"); }
  if (kwvState.filter === "lowacos") { title.push("Düşük ACOS"); file.push("düşük-acos"); }
  const minVol = parseFloat($("#kwv-minvol").value) || 0;
  if (minVol) { title.push(`min. hacim ${fmtNum(minVol)}`); file.push(`min-hacim-${Math.round(minVol)}`); }
  if (kwvState.query) {
    title.push(`arama: ${kwvState.query}`);
    file.push(`arama-${kwvState.query.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "x"}`);
  }
  if (!title.length) return null;
  return { title: `filtreli: ${title.join(" · ")} (${shown}/${total} satır)`, file: `filtreli_${file.join("_")}` };
}

function renderKeywordView() {
  const data = lastAnalysis;
  $("#kwv-empty").classList.toggle("hidden", !!data);
  $("#kwv-content").classList.toggle("hidden", !data);
  $("#kwv-export").disabled = !data;
  if (!data) return;

  const rows = data.keyword_rows || [];
  const main = kwvMainRow(data);
  const isAsin = data.analysis_mode === "asin";

  $("#kwv-k-count").textContent = fmtNum(rows.length);
  $("#kwv-k-vol").textContent = main ? fmtCompact(main.searches) : "n/a";
  $("#kwv-k-vol-sub").textContent = main ? main.keyword : "Ana keyword satırı bulunamadı";
  $("#kwv-k-bid").textContent = main ? fmtUsd(main.bid) : "n/a";
  $("#kwv-k-cpa").textContent = main && main.cpa != null ? `CPA ${fmtUsd(main.cpa)} / satış` : "";
  $("#kwv-k-acos").textContent = main ? fmtPct(main.acos) : "n/a";
  const acosCls = ACOS_CLASS(main?.acos);
  $("#kwv-k-acos-chip").innerHTML = main?.acos == null ? ""
    : `<span class="chip ${acosCls === "acos-good" ? "ok" : acosCls === "acos-mid" ? "warn" : "bad"}">hesaplanan</span>`;
  $("#kwv-k-cvr").textContent = main && main.click_cvr != null ? `Click CVR ${fmtPct(main.click_cvr)} (hesaplanan)` : "";

  const relTh = $(".kwv-th-rel");
  relTh.textContent = isAsin ? "Traffic Share" : "Relevancy";
  relTh.title = isAsin ? "Bu ürünün toplam trafiğinin yüzde kaçı bu kelimeden geliyor" : "Aranan ürünle ilgililik (0-100)";

  renderKeywordTable();

  // Search volume trend (payload'daki search_volume_trend — keyword'ün kendi hacmi)
  const svt = data.search_volume_trend || [];
  const trendCanvas = $("#kwv-trend");
  const trendEmpty = $("#kwv-trend-empty");
  trendCanvas.style.display = svt.length ? "block" : "none";
  trendEmpty.style.display = svt.length ? "none" : "block";
  trendEmpty.textContent = "Search volume verisi bu keyword için şu an mevcut değil.";
  if (svt.length) {
    makeChart(trendCanvas, {
      type: "line",
      data: { labels: svt.map(i => i.month ?? ""), datasets: [{ data: svt.map(i => i.search_volume ?? 0), borderColor: "#005c55", backgroundColor: "rgba(15,118,110,0.10)", fill: true, tension: 0.35, pointRadius: 0, borderWidth: 2 }] },
      options: baseOptions({ scales: {
        y: { grid: { color: CHART_GRID }, border: { display: false }, ticks: { color: CHART_TICK, callback: v => fmtCompact(v) } },
        x: { grid: { display: false }, ticks: { color: CHART_TICK, maxTicksLimit: 6 } } } }),
    });
  } else {
    const old = window.Chart && Chart.getChart(trendCanvas); if (old) old.destroy();
  }

  // En çok satış getiren 5 keyword (purchases'a göre ham sıralama)
  const top = rows.filter(r => r.purchases != null).sort((a, b) => b.purchases - a.purchases).slice(0, 5);
  const maxP = top[0]?.purchases || 1;
  $("#kwv-top-purchases").innerHTML = top.length ? top.map(r => `
    <div>
      <div class="flex justify-between gap-3 text-[13px]"><span class="truncate font-medium" title="${esc(r.keyword)}">${esc(r.keyword)}</span><span class="tabular text-secondary shrink-0">${fmtCompact(r.purchases)}</span></div>
      <div class="h-1.5 rounded-full bg-surface-container mt-1.5"><div class="h-full rounded-full bg-primary-container" style="width:${(r.purchases / maxP) * 100}%"></div></div>
    </div>`).join("") : `<div class="text-xs text-secondary">Satış verisi yok.</div>`;
}

function renderKeywordTable() {
  const data = lastAnalysis;
  if (!data) return;
  const isAsin = data.analysis_mode === "asin";
  const main = kwvMainRow(data);
  const rows = kwvVisibleRows(data);
  markSortedHeaders($$("#kwv-table th[data-sort]"), kwvSortState);

  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / kwvState.perPage));
  kwvState.page = Math.min(kwvState.page, pages);
  const start = (kwvState.page - 1) * kwvState.perPage;
  const pageRows = rows.slice(start, start + kwvState.perPage);
  const maxVol = Math.max(1, ...(data.keyword_rows || []).map(r => r.searches || 0));

  $("#kwv-result-chip").textContent = `${fmtNum(total)} sonuç`;
  $("#kwv-range").textContent = total ? `${start + 1}–${start + pageRows.length} arası gösteriliyor (toplam ${fmtNum(total)})` : "";
  const tbody = $("#kwv-tbody");
  tbody.innerHTML = pageRows.length ? "" : `<tr><td colspan="10" class="muted !text-center !py-8">Filtreye uyan keyword yok.</td></tr>`;
  pageRows.forEach(row => {
    const isMain = main && row === main;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="l">
        <div class="flex items-center gap-2 min-w-0">
          <span class="material-symbols-outlined ${isMain ? "text-primary" : "text-outline"}" style="font-size:16px" title="${isMain ? "Ana keyword" : "İlişkili keyword"}">${isMain ? "verified" : "tag"}</span>
          <span class="font-medium whitespace-normal break-words min-w-[140px]">${esc(row.keyword ?? "")}</span>
        </div>
      </td>
      <td title="${fmtNum(row.searches)}">
        <div class="flex items-center justify-end gap-2"><span>${fmtCompact(row.searches)}</span>
          <span class="vol-bar"><span style="width:${((row.searches || 0) / maxVol) * 100}%"></span></span></div>
      </td>
      <td title="${fmtNum(row.clicks)}">${fmtCompact(row.clicks)}</td>
      <td title="${fmtNum(row.purchases)}">${fmtCompact(row.purchases)}</td>
      <td>${row.click_cvr != null ? fmtPct(row.click_cvr) : "n/a"}</td>
      <td>${row.bid != null ? fmtUsd(row.bid) : "n/a"}</td>
      <td class="${ACOS_CLASS(row.acos)}">${row.acos != null ? fmtPct(row.acos) : "n/a"}</td>
      <td>${row.cpa != null ? fmtUsd(row.cpa) : "n/a"}</td>
      <td>${row.relevancy != null ? esc(row.relevancy) + (isAsin ? "%" : "") : "n/a"}</td>
      <td class="!text-center"><button type="button" class="icon-btn" title="Bu keyword'ü analiz et (canlı MCP çağrısı)" aria-label="Bu keyword'ü analiz et"><span class="material-symbols-outlined">arrow_forward</span></button></td>`;
    tr.querySelector(".icon-btn").addEventListener("click", () => {
      runAnalysis(row.keyword, data.marketplace);
    });
    tbody.appendChild(tr);
  });
  renderPager($("#kwv-pager"), kwvState.page, pages, (p) => { kwvState.page = p; renderKeywordTable(); });
}

(function bindKeywordView() {
  $("#kwv-form").addEventListener("submit", (e) => {
    e.preventDefault();
    kwvState.page = 1;
    runAnalysis($("#kwv-input").value, $("#kwv-market").value);
  });
  $("#kwv-minvol").addEventListener("input", () => { kwvState.page = 1; renderKeywordTable(); });
  $("#kwv-search").addEventListener("input", (e) => { kwvState.query = e.target.value.trim(); kwvState.page = 1; renderKeywordTable(); });
  bindSegment($("#kwv-filters"), "filter", (f) => { kwvState.filter = f; kwvState.page = 1; renderKeywordTable(); });
  bindSortHeaders($$("#kwv-table th[data-sort]"), kwvSortState, () => { kwvState.page = 1; renderKeywordTable(); });
  // Excel: mevcut /api/export/keywords ucu (payload değişmedi)
  $("#kwv-export").addEventListener("click", async (e) => {
    const data = lastAnalysis;
    if (!data) return;
    const rows = kwvVisibleRows(data);
    if (!rows.length) { alert("Filtreye uyan keyword yok — indirilecek satır bulunmuyor."); return; }
    const note = kwvFilterNote(rows.length, (data.keyword_rows || []).length);
    const btn = e.currentTarget;
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "hazırlanıyor…";
    try {
      const res = await apiFetch(`${API_BASE}/api/export/keywords`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        // yalnızca filtreye uyan satırlar, ekrandaki sırayla (sayfalamadan bağımsız)
        body: JSON.stringify({ keyword: data.keyword, keyword_rows: rows, note: note ? note.title : null }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await downloadBlob(res, `${data.keyword}_keywords${note ? `_${note.file}` : ""}.xlsx`);
    } catch (err) {
      alert(`Excel oluşturulamadı: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  });
})();

// ---------------------------------------------------------------------------
// Rakip Analizi
// ---------------------------------------------------------------------------
const cvState = { scope: "all", bsr: false, fba: false, page: 1, perPage: 10 };
const AMAZON_DOMAIN = { US: "amazon.com", UK: "amazon.co.uk", CA: "amazon.ca" };

function fmtLaunch(v) {
  if (v === null || v === undefined || v === "") return "n/a";
  const t = typeof v === "number" ? v : Date.parse(v);
  if (!isFinite(t)) return esc(v);
  return new Date(t).toLocaleDateString("tr-TR", { month: "short", year: "numeric" });
}
function brandInitials(brand) {
  const words = String(brand || "?").trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] || "?") + (words[1]?.[0] || words[0]?.[1] || "")).toUpperCase();
}
function isFba(f) { return /FBA|AMZ/i.test(String(f || "")); }

function renderCompetitorView() {
  const data = lastAnalysis;
  $("#cv-empty").classList.toggle("hidden", !!data);
  const content = $("#cv-content");
  content.classList.toggle("hidden", !data);
  content.classList.toggle("flex", !!data);
  if (!data) return;

  const comps = data.top_competitors || [];
  const stats = data.market_stats || {};
  const title = data.analysis_mode === "asin" ? (data.asin || data.keyword) : data.keyword;
  $("#cv-market-name").textContent = `${title} (${data.marketplace})`;
  $("#cv-asin-count").textContent = `${comps.length} rakip ASIN`;

  const lead = comps[0];
  $("#cv-top-revenue").textContent = lead?.revenue != null ? "$" + fmtNum(Math.round(lead.revenue)) : "n/a";
  $("#cv-top-revenue-sub").textContent = lead ? `${lead.brand || "?"} · ${fmtCompact(lead.units)} adet/ay` : "Rakip verisi yok";

  // --- Marka ciro payı (brand_concentration — totalRevenueRatio) ---
  const brands = data.brand_concentration || [];
  const brandCanvas = $("#cv-brand-chart");
  if (brands.length) {
    makeChart(brandCanvas, {
      type: "doughnut",
      data: { labels: brands.map(b => b.brand ?? b.name ?? "?"),
        datasets: [{ data: brands.map(b => { const raw = b.totalRevenueRatio ?? 0; return raw > 1 ? raw : raw * 100; }),
          backgroundColor: CHART_COLORS, borderColor: "#ffffff", borderWidth: 2 }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: "64%",
        plugins: { legend: { position: "right", labels: { color: CHART_TICK, boxWidth: 8, boxHeight: 8, usePointStyle: true, font: { size: 11 } } },
          tooltip: { callbacks: { label: (ctx) => ` ${ctx.label}: %${Number(ctx.raw).toFixed(1)}` } } } },
    });
  } else {
    const old = window.Chart && Chart.getChart(brandCanvas); if (old) old.destroy();
  }
  const brandCrit = (data.pre_assessment?.criteria || []).find(c => c.label === "En Büyük Marka Payı");
  $("#cv-brand-foot").innerHTML = brandCrit && brandCrit.value != null
    ? `<div class="flex items-center justify-between gap-2"><span>En büyük marka payı <b class="text-on-surface">${fmtPct(brandCrit.value)}</b> · eşik ≤ ${fmtPct(brandCrit.threshold, 0)}</span>
        <span class="chip ${brandCrit.flag === "OK" ? "ok" : brandCrit.flag === "OLUMSUZ" ? "bad" : "na"}">${brandCrit.flag === "OK" ? "Olumlu" : brandCrit.flag === "OLUMSUZ" ? "Olumsuz" : "Veri Yok"}</span></div>`
    : (brands.length ? "" : "Marka konsantrasyonu verisi yok.");

  // --- Fiyat vs. Puan (ham rakip verisi; nokta boyutu yalnızca görsel ölçek) ---
  const pts = comps.filter(c => c.price != null && c.rating != null);
  const maxUnits = Math.max(1, ...pts.map(c => c.units || 0));
  makeChart($("#cv-scatter-chart"), {
    type: "bubble",
    data: { datasets: [{
      data: pts.map(c => ({ x: Number(c.price), y: Number(c.rating), r: 4 + Math.sqrt((c.units || 0) / maxUnits) * 10, _c: c })),
      backgroundColor: "rgba(15,118,110,0.35)", borderColor: "#005c55", borderWidth: 1 }] },
    options: { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => {
        const c = ctx.raw._c; return ` ${c.brand || c.asin}: $${Number(c.price).toFixed(2)} · ★${c.rating} · ${fmtCompact(c.units)} adet/ay`; } } } },
      scales: {
        x: { title: { display: true, text: "Fiyat ($)", color: CHART_TICK }, grid: { color: CHART_GRID }, ticks: { color: CHART_TICK, callback: v => "$" + v } },
        y: { title: { display: true, text: "Puan", color: CHART_TICK }, grid: { color: CHART_GRID }, border: { display: false }, ticks: { color: CHART_TICK } } } },
  });
  $("#cv-scatter-foot").innerHTML = `
    <div>Kategori ort. fiyat<br><b class="text-on-surface text-sm">${stats.avgPrice != null ? fmtUsd(stats.avgPrice) : "n/a"}</b></div>
    <div>Kategori ort. puan<br><b class="text-on-surface text-sm">${stats.avgRating != null ? fmtRating(stats.avgRating) : "n/a"}</b></div>`;

  // --- Rakip yorum sayıları ---
  const withReviews = comps.filter(c => c.ratings != null);
  makeChart($("#cv-review-chart"), {
    type: "bar",
    data: { labels: withReviews.map((c, i) => `#${i + 1}`),
      datasets: [{ data: withReviews.map(c => c.ratings), backgroundColor: "#a15600", borderRadius: 3, maxBarThickness: 18 }] },
    options: baseOptions({
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        title: (items) => { const c = withReviews[items[0].dataIndex]; return `${c.brand || ""} · ${c.asin || ""}`; },
        label: (ctx) => ` ${fmtNum(ctx.raw)} yorum` } } },
      scales: { y: { grid: { color: CHART_GRID }, border: { display: false }, ticks: { color: CHART_TICK, callback: v => fmtCompact(v) } },
                x: { grid: { display: false }, ticks: { color: CHART_TICK, maxTicksLimit: 10 } } } }),
  });
  $("#cv-review-foot").innerHTML = `
    <div>Kategori ort. yorum<br><b class="text-on-surface text-sm">${stats.avgRatings != null ? fmtCompact(stats.avgRatings) : "n/a"}</b></div>
    <div>Yeni ürün oranı (12 ay)<br><b class="text-on-surface text-sm">${stats.newProductProportion != null
      ? (Number(stats.newProductProportion) > 1 ? Number(stats.newProductProportion) : Number(stats.newProductProportion) * 100).toFixed(1) + "%" : "n/a"}</b></div>`;

  // --- Pazar liderleri (backend sırası: total_units desc) ---
  const LEADER_TAG = ["Satış lideri #1", "Satış #2", "Satış #3"];
  $("#cv-leaders").innerHTML = comps.slice(0, 3).map((c, i) => `
    <div class="card p-4 flex gap-3 min-w-0">
      <div class="w-12 h-12 shrink-0 rounded-lg bg-surface-container grid place-items-center font-display font-semibold text-primary">${esc(brandInitials(c.brand))}</div>
      <div class="min-w-0">
        <div class="eyebrow text-primary">${LEADER_TAG[i]}</div>
        <div class="font-semibold text-sm truncate mt-0.5">${esc(c.brand || "?")}</div>
        <div class="text-xs text-secondary line-clamp-2 mt-0.5" title="${esc(c.title || "")}">${esc(c.title || c.asin || "")}</div>
        <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs mt-2 tabular">
          <span>${c.price != null ? fmtUsd(c.price) : "n/a"}</span>
          <span>${fmtCompact(c.units)} adet/ay</span>
          <span>★ ${fmtRating(c.rating)}</span>
          ${c.bsr != null ? `<span class="text-secondary">BSR #${fmtNum(c.bsr)}</span>` : ""}
        </div>
      </div>
    </div>`).join("") || `<div class="text-sm text-secondary">Rakip verisi yok.</div>`;

  renderCompetitorTable();
}

function renderCompetitorTable() {
  const data = lastAnalysis;
  if (!data) return;
  let rows = (data.top_competitors || []).map((c, i) => ({ ...c, _rank: i + 1 }));
  if (cvState.scope !== "all") rows = rows.slice(0, Number(cvState.scope));
  if (cvState.bsr) rows = rows.filter(c => c.bsr != null && c.bsr < 5000);
  if (cvState.fba) rows = rows.filter(c => isFba(c.fulfillment));

  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / cvState.perPage));
  cvState.page = Math.min(cvState.page, pages);
  const start = (cvState.page - 1) * cvState.perPage;
  const pageRows = rows.slice(start, start + cvState.perPage);
  const domain = AMAZON_DOMAIN[data.marketplace] || "amazon.com";

  $("#cv-range").textContent = total ? `${start + 1}–${start + pageRows.length} arası · toplam ${total} rakip gösteriliyor` : "";
  const tbody = $("#cv-tbody");
  tbody.innerHTML = pageRows.length ? "" : `<tr><td colspan="9" class="muted !text-center !py-8">Filtreye uyan rakip yok.</td></tr>`;
  pageRows.forEach(c => {
    const asinOk = /^[A-Z0-9]{10}$/i.test(String(c.asin || ""));
    const isNew = isWithinLastYear(c.availableDate);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="l">
        <div class="flex items-center gap-3 min-w-0">
          <span class="avatar">${esc(brandInitials(c.brand))}</span>
          <div class="min-w-0">
            <div class="font-semibold truncate max-w-[220px]" title="${esc(c.title || "")}">${esc(c.brand || "?")} <span class="muted font-normal text-xs">#${c._rank}</span></div>
            <div class="mono muted">${esc(c.asin || "")}</div>
          </div>
        </div>
      </td>
      <td class="l">${fmtLaunch(c.availableDate)}${isNew ? ' <span class="chip warn ml-1">Yeni</span>' : ""}</td>
      <td class="font-medium">${c.price != null ? fmtUsd(c.price) : "n/a"}</td>
      <td title="${fmtNum(c.units)} adet">${fmtCompact(c.units)} <span class="muted text-xs">ad</span></td>
      <td class="font-semibold text-primary" title="$${fmtNum(Math.round(c.revenue || 0))}">$${fmtCompact(Math.round(c.revenue || 0))}</td>
      <td><span class="inline-flex items-center gap-1"><span class="material-symbols-outlined text-tertiary-container" style="font-size:15px">star</span>${fmtRating(c.rating)}</span> <span class="muted text-xs">(${fmtCompact(c.ratings)})</span></td>
      <td>${c.bsr != null ? "#" + fmtNum(c.bsr) : "n/a"}</td>
      <td class="!text-center">${c.fulfillment ? `<span class="chip ${isFba(c.fulfillment) ? "ok" : "na"}">${esc(c.fulfillment)}</span>` : "n/a"}</td>
      <td class="!text-center">${asinOk
        ? `<a class="icon-btn" href="https://www.${domain}/dp/${encodeURIComponent(c.asin)}" target="_blank" rel="noopener noreferrer" title="Amazon'da aç" aria-label="Amazon'da aç"><span class="material-symbols-outlined">open_in_new</span></a>`
        : ""}</td>`;
    tbody.appendChild(tr);
  });
  renderPager($("#cv-pager"), cvState.page, pages, (p) => { cvState.page = p; renderCompetitorTable(); });
}

(function bindCompetitorView() {
  bindSegment($("#cv-scope"), "scope", (s) => { cvState.scope = s; cvState.page = 1; renderCompetitorTable(); });
  [["#cv-f-bsr", "bsr"], ["#cv-f-fba", "fba"]].forEach(([sel, key]) => {
    const btn = $(sel);
    btn.addEventListener("click", () => {
      cvState[key] = !cvState[key];
      btn.setAttribute("aria-pressed", String(cvState[key]));
      cvState.page = 1;
      renderCompetitorTable();
    });
  });
  // Tam rapor: Ürün Analizi panelindeki mevcut export butonunu kullan
  // (kar analizi sonucu da aynı şekilde eklensin diye aynı kod yolu).
  $("#cv-export").addEventListener("click", () => {
    const btn = $("#result-container .export-report-btn");
    if (btn) btn.click();
  });
})();

// ---------------------------------------------------------------------------
// Raporlar — GET /api/reports (kullanıcıya özel). Kararlar + son 200 sorgunun (keyword, pazar) başına
// birleştirilmesi, filtreler, KPI'lar ve SAYFALAMA sunucuda; panel yalnızca bir sayfayı çizer.
// ---------------------------------------------------------------------------
const repState = { status: "all", query: "", range: "all", market: "all", sort: "new", page: 1, data: null, timer: null, seq: 0, editing: null };
const DECISION_CHIP = { "Uygun": "ok", "Sınırda": "warn", "Elenmiş": "bad" };
const REP_STATUS_OF = { "Uygun": "uygun", "Sınırda": "sinirda", "Elenmiş": "elenmis" };
const repKey = (it) => `${it.keyword}|${it.marketplace}`;

function repParams() {
  return { status: repState.status, q: repState.query, range: repState.range, market: repState.market, sort: repState.sort };
}

/** Filtre değişince 1. sayfaya döner; sayfa düğmeleri loadReports(true) ile sayfayı korur. */
async function loadReports(keepPage) {
  if (keepPage !== true) repState.page = 1;
  const list = $("#rep-list");
  if (!repState.data) list.innerHTML = `<p class="p-6 text-sm text-secondary">yükleniyor…</p>`;
  const seq = ++repState.seq;
  try {
    const params = new URLSearchParams({ ...repParams(), page: repState.page });
    const res = await apiFetch(`${API_BASE}/api/reports?${params}`);
    const b = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(apiErrorText(b, res.status));
    if (seq !== repState.seq) return;   // daha yeni bir istek var
    repState.data = b; repState.page = b.page;
    renderReports();
  } catch (err) {
    if (seq !== repState.seq) return;
    list.innerHTML = `<p class="p-6 text-sm text-error">Raporlar yüklenemedi: ${esc(err.message)}</p>`;
  }
}

/** Durum filtresini değiştir (sekmeler, KPI kartları ve dağılım listesi aynı filtreyi kullanır). */
function setReportStatus(status) {
  repState.status = repState.status === status && status !== "all" ? "all" : status;   // aynı karta 2. tık = kaldır
  repState.editing = null;
  loadReports();
}

function renderReports() {
  const b = repState.data; if (!b) return;
  const items = b.items;
  const k = b.kpi;
  const cU = k.uygun, cS = k.sinirda, cE = k.elenmis;
  const undecided = k.undecided;
  const decidedTotal = cU + cS + cE;
  const total = k.total;
  const week = k.week;
  const pct = (n, d) => d ? Math.round((n / d) * 1000) / 10 : 0;

  $("#rep-k-total").textContent = fmtNum(total);
  $("#rep-k-week").textContent = week ? `+${week} bu hafta` : "";
  $("#rep-k-uygun").textContent = fmtNum(cU);
  $("#rep-k-uygun-pct").textContent = `%${pct(cU, decidedTotal)} kararların`;
  $("#rep-k-elenmis").textContent = fmtNum(cE);
  $("#rep-k-elenmis-pct").textContent = `%${pct(cE, decidedTotal)} kararların`;
  $("#rep-k-sinirda").textContent = fmtNum(cS);
  $("#rep-k-sinirda-sub").textContent = undecided ? `+${undecided} kararsız` : "";
  $("#rep-b-uygun").style.width = pct(cU, decidedTotal) + "%";
  $("#rep-b-elenmis").style.width = pct(cE, decidedTotal) + "%";
  $("#rep-b-sinirda").style.width = pct(cS, decidedTotal) + "%";
  // Aktif filtre görünürlüğü: sekmeler + kartlar
  $$("#rep-status .tab-btn").forEach(t => t.classList.toggle("active", t.dataset.status === repState.status));
  $$(".rep-kpi").forEach(c => c.classList.toggle("active", c.dataset.filter === repState.status && repState.status !== "all"));
  $("#rep-c-pending").textContent = undecided ? `(${undecided})` : "";
  $("#rep-c-conflict").textContent = k.conflict ? `(${k.conflict})` : "";

  // --- Karar dağılımı ---
  $("#rep-dist-total").textContent = fmtNum(decidedTotal);
  $("#rep-dist-range").textContent = repState.range === "all" ? "Tüm zamanlar" : `Son ${repState.range} gün`;
  const dist = [["Uygun", cU, "#005c55"], ["Sınırda", cS, "#a15600"], ["Elenmiş", cE, "#ba1a1a"]];
  makeChart($("#rep-dist-chart"), {
    type: "doughnut",
    data: { labels: dist.map(d => d[0]), datasets: [{ data: decidedTotal ? dist.map(d => d[1]) : [1],
      backgroundColor: decidedTotal ? dist.map(d => d[2]) : ["#e5eeff"], borderColor: "#ffffff", borderWidth: 3 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: "74%",
      plugins: { legend: { display: false }, tooltip: { enabled: !!decidedTotal } } },
  });
  $("#rep-dist-legend").innerHTML = dist.map(([l, n, col]) => `
    <div class="rep-legend-row flex items-center justify-between gap-2 ${repState.status === REP_STATUS_OF[l] ? "active" : ""}" data-filter="${REP_STATUS_OF[l]}" role="button" tabindex="0" title="Yalnızca ${l} kararlarını göster">
      <span class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full" style="background:${col}"></span>${l}</span>
      <span class="tabular font-medium">%${pct(n, decidedTotal)} (${n})</span>
    </div>`).join("");
  $$("#rep-dist-legend .rep-legend-row").forEach(r => {
    r.addEventListener("click", () => setReportStatus(r.dataset.filter));
    r.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setReportStatus(r.dataset.filter); } });
  });

  // --- Liste (yalnızca bu sayfa) ---
  const filterLabel = { uygun: "Uygun kararlar", sinirda: "Sınırda kararlar", elenmis: "Elenmiş kararlar", conflict: "Ön öneriyle çelişen kararlar",
                        decided: "Karar verilenler", pending: "Karar bekleyenler" }[repState.status];
  $("#rep-count").innerHTML = `${b.total} dosya listeleniyor${filterLabel ? ` · <b>${esc(filterLabel)}</b> <button type="button" id="rep-clear-filter" class="crit-more !text-xs">filtreyi kaldır ✕</button>` : ""}`;
  $("#rep-clear-filter")?.addEventListener("click", () => setReportStatus("all"));
  $("#rep-pager-row").style.display = b.total > b.page_size ? "" : "none";
  $("#rep-range-text").textContent = b.total ? `${fmtNum((b.page - 1) * b.page_size + 1)}–${fmtNum(Math.min(b.total, b.page * b.page_size))} / ${fmtNum(b.total)} kayıt` : "";
  renderPager($("#rep-pager"), b.page, b.pages, (p) => { repState.page = p; repState.editing = null; loadReports(true).then(() => $("#rep-list").scrollIntoView({ block: "nearest" })); });
  const list = $("#rep-list");
  if (!items.length) {
    list.innerHTML = `<p class="p-6 text-sm text-secondary">${b.all_count ? "Filtreye uyan kayıt yok." : "Henüz analiz ya da karar kaydı yok."}</p>`;
    return;
  }
  list.innerHTML = "";
  const fmtDate = (s) => s ? new Date(s * 1000).toLocaleString("tr-TR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
  items.forEach(it => {
    const div = document.createElement("div");
    div.className = "rep-item";
    const isAsin = /^ASIN:/i.test(it.keyword);
    const label = isAsin ? it.keyword.replace(/^ASIN:\s*/i, "") : it.keyword;
    const statusChip = it.decision
      ? `<span class="chip ${DECISION_CHIP[it.decision] || "na"}">${esc(it.decision)} · ekip kararı</span>`
      : `<span class="chip na">İnceleniyor · karar yok</span>`;
    const verdictHtml = it.verdict
      ? `<span class="chip ${DECISION_CHIP[it.verdict] || "na"}">${esc(it.verdict)}</span>` : `<span class="text-secondary">—</span>`;
    const editing = repState.editing === repKey(it);
    const pick = editing ? repState.pick : it.decision;
    const decBtns = ["Uygun", "Sınırda", "Elenmiş"].map(d =>
      `<button type="button" class="rep-dec-btn ${DECISION_CHIP[d]} ${pick === d ? "on" : ""}" data-dec="${d}" aria-pressed="${pick === d}">${d}</button>`).join("");
    div.innerHTML = `
      <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div class="flex gap-3 min-w-0">
          <span class="w-10 h-10 shrink-0 rounded-lg bg-surface-container-low grid place-items-center text-primary"><span class="material-symbols-outlined">${isAsin ? "inventory_2" : "manage_search"}</span></span>
          <div class="min-w-0">
            <div class="font-display font-semibold text-[16px] leading-snug break-words">${esc(label)}</div>
            <div class="flex flex-wrap items-center gap-2 text-xs text-secondary mt-1">
              ${isAsin ? '<span class="chip na">ASIN</span>' : ""}
              <span class="chip chip-dot na">${esc(it.marketplace)} Pazarı</span>
              <span>${fmtDate(Math.max(it.decided_at || 0, it.queried_at || 0))}</span>
            </div>
          </div>
        </div>
        <div class="shrink-0 flex flex-wrap gap-1.5 sm:justify-end">${statusChip}${it.conflict ? `<span class="chip warn" title="Ekip kararı (${esc(it.decision)}) ${it.decision_verdict ? "karar anındaki" : "algoritmik"} ön öneriden (${esc(it.decision_verdict || it.verdict)}) farklı">Öneriyle farklı</span>` : ""}</div>
      </div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 rounded-xl bg-surface-container-low p-3 mt-4 text-xs">
        <div><div class="text-secondary">Pazar kararı</div><div class="font-semibold text-sm mt-0.5">${esc(it.decision || "—")}</div></div>
        <div><div class="text-secondary">Ön öneri (algoritmik)</div><div class="mt-0.5">${verdictHtml}</div></div>
        <div><div class="text-secondary">Karar tarihi</div><div class="font-medium text-sm mt-0.5">${it.decided_at ? fmtDate(it.decided_at) : "—"}</div>${it.decision_verdict ? `<div class="text-secondary mt-0.5">karar anındaki öneri: <b>${esc(it.decision_verdict)}</b></div>` : ""}</div>
        <div><div class="text-secondary">Son sorgu</div><div class="font-medium text-sm mt-0.5">${it.queried_at ? fmtDate(it.queried_at) : "—"}</div></div>
      </div>
      ${it.note && !editing ? `<div class="text-[13px] text-on-surface-variant italic mt-3 break-words">"${esc(it.note)}"</div>` : ""}
      ${it.decision ? `<div class="snap-host mt-2">
        <button type="button" class="snap-toggle crit-more !text-xs" aria-expanded="false">Karar anındaki veriler <span class="material-symbols-outlined" style="font-size:15px">expand_more</span></button>
        <div class="snap-panel mt-2" hidden>${decisionSnapshotHtml(it.snapshot)}</div></div>` : ""}
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <span class="text-xs text-secondary">${it.decision ? "Kararı değiştir:" : "Karar ver:"}</span>
        <div class="rep-dec">${decBtns}</div>
        ${!it.decision && it.verdict && !editing ? `<button type="button" class="rep-accept crit-more !text-xs" title="Algoritmik ön öneriyi ekip kararı olarak kaydet">Ön öneriyi onayla (${esc(it.verdict)})</button>` : ""}
      </div>
      ${editing ? `<div class="rep-edit mt-2 flex flex-col gap-2">
        <textarea class="field rep-note w-full !h-auto min-h-[64px] py-2" maxlength="2000" rows="2" placeholder="Not (opsiyonel) — neden bu karar?">${esc(repState.note ?? it.note ?? "")}</textarea>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" class="rep-save btn btn-primary btn-sm"><span class="material-symbols-outlined">save</span>${esc(pick)} olarak kaydet</button>
          <button type="button" class="rep-cancel btn btn-outline btn-sm">Vazgeç</button>
          <span class="rep-msg text-xs text-error"></span>
        </div></div>` : ""}
      <div class="flex flex-wrap items-center justify-between gap-2 mt-3">
        <span class="text-xs text-secondary">${it.decided_by ? "Karar: " + esc(it.decided_by) : ""}</span>
        <div class="flex flex-wrap gap-3">
          <button type="button" class="rep-ck crit-more !text-[13px]" title="Kayıtlı analizden kontrol listesi oluştur (SellerSprite çağrısı yok)">Kontrol Listesi <span class="material-symbols-outlined" style="font-size:16px">checklist</span></button>
          <button type="button" class="rep-open crit-more !text-[13px]">Yeniden Analiz Et <span class="material-symbols-outlined" style="font-size:16px">arrow_forward</span></button>
        </div>
      </div>`;
    bindSnapToggles(div);
    const startEdit = (dec) => { repState.editing = repKey(it); repState.pick = dec; repState.note = undefined; renderReports(); };
    div.querySelectorAll(".rep-dec-btn").forEach(btn => btn.addEventListener("click", () => {
      if (editing) { repState.note = div.querySelector(".rep-note").value; repState.pick = btn.dataset.dec; renderReports(); }
      else startEdit(btn.dataset.dec);
    }));
    div.querySelector(".rep-accept")?.addEventListener("click", () => startEdit(it.verdict));
    div.querySelector(".rep-cancel")?.addEventListener("click", () => { repState.editing = null; renderReports(); });
    div.querySelector(".rep-save")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget, msg = div.querySelector(".rep-msg");
      btn.disabled = true;
      try {
        const res = await apiFetch(`${API_BASE}/api/decision`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          // Kâr hesaplayıcısı burada yok: karar anındaki veriler kayıtlı analizin başlangıç değerleriyle (+ analiz öncesi maliyet)
          body: JSON.stringify({ keyword: it.keyword, marketplace: it.marketplace, decision: repState.pick,
                                 note: div.querySelector(".rep-note").value.trim(), ...preCostBody() }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(apiErrorText(body, res.status));
        repState.editing = null;
        await loadReports(true);
      } catch (err) { msg.textContent = `Kaydedilemedi: ${err.message}`; btn.disabled = false; }
    });
    div.querySelector(".rep-ck").addEventListener("click", (e) => createChecklist(it.keyword, it.marketplace, e.currentTarget));
    div.querySelector(".rep-open").addEventListener("click", () => {
      showView("search");
      runAnalysis(it.keyword, it.marketplace);
    });
    list.appendChild(div);
  });
  const ed = list.querySelector(".rep-note");
  if (ed && repState.note === undefined) ed.focus();
}

(function bindReportsView() {
  $("#rep-search").addEventListener("input", (e) => {
    repState.query = e.target.value.trim(); clearTimeout(repState.timer); repState.timer = setTimeout(loadReports, 250);
  });
  bindSegment($("#rep-status"), "status", (s) => { repState.status = s; repState.editing = null; loadReports(); });
  $("#rep-sort").addEventListener("change", (e) => { repState.sort = e.target.value; loadReports(); });
  $$(".rep-kpi").forEach(card => {
    card.addEventListener("click", () => setReportStatus(card.dataset.filter));
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setReportStatus(card.dataset.filter); } });
  });
  $("#rep-range").addEventListener("change", (e) => { repState.range = e.target.value; loadReports(); });
  $("#rep-market").addEventListener("change", (e) => { repState.market = e.target.value; loadReports(); });
  // Excel (.xlsx), eski CSV ile aynı sütunlar. Sunucu metinleri formül değil METİN yazar (formül enjeksiyonu koruması).
  $("#rep-xlsx").addEventListener("click", async (e) => {
    const btn = e.currentTarget, original = btn.innerHTML;
    const name = `pl_pazar_raporlari_${new Date().toISOString().slice(0, 10)}`;
    btn.disabled = true; btn.textContent = "hazırlanıyor…";
    try {
      const res = await apiFetch(`${API_BASE}/api/export/reports`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Satırlar sunucuda aynı filtrelerle (TÜM sayfalar) üretilir — panelde yalnızca bir sayfa var.
          filename: name, tz_offset_min: new Date().getTimezoneOffset(), filters: repParams(),
        }),
      });
      if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(apiErrorText(b, res.status)); }
      await downloadBlob(res, `${name}.xlsx`);
    } catch (err) {
      alert(`Excel oluşturulamadı: ${err.message}`);
    } finally { btn.disabled = false; btn.innerHTML = original; }
  });
})();


// ---------------------------------------------------------------------------
// Ayarlar — /api/thresholds
// Kullanıcıya özel eşikler (api/index.py + api/database.py::user_thresholds):
//   GET   /api/thresholds        → DEFAULT_THRESHOLDS + kullanıcının override'ları
//   PUT   /api/thresholds        → kısmi güncelleme; yanıt birleşik eşik nesnesi
//   POST  /api/thresholds/reset  → override'ları siler; yanıt DEFAULT_THRESHOLDS
// Birim DEFAULT_THRESHOLDS ile aynı (oranlar 0-1). Backend aralık doğrulaması
// yapmıyor — aralık/tam sayı kontrolü burada, göndermeden önce yapılır.
// Kaydedilen eşikler SONRAKİ /api/analyze(-asin) çağrılarında pre_assessment'a
// geçer; açık analiz ekranı frontend'de yeniden puanlanmaz.
// ---------------------------------------------------------------------------
const THRESHOLD_FIELDS = [
  { key: "min_avg_price", label: "Ort. Satış Fiyatı", dir: "≥", unit: "usd", min: 0, max: 100, step: 0.5,
    help: "Pazar ortalama fiyatı bu değerin altındaysa kriter olumsuz." },
  { key: "min_gross_margin", label: "Gross Margin", dir: "≥", unit: "pct", min: 0, max: 100, step: 1,
    help: "Kategori ortalama brüt marjı (avgProfit) için alt sınır." },
  { key: "max_acos", label: "ACOS (hesaplanan)", dir: "≤", unit: "pct", min: 0, max: 150, step: 1,
    help: "Ana keyword'ün hesaplanan ACOS'u bu değeri aşarsa olumsuz." },
  { key: "max_brand_share", label: "En Büyük Marka Payı", dir: "≤", unit: "pct", min: 0, max: 100, step: 1,
    help: "Lider markanın ciro payı bu değeri aşarsa olumsuz." },
  { key: "min_strong_new_brands", label: "Güçlü Yeni Marka (1 yıl)", dir: "≥", unit: "count", min: 0, max: 20, step: 1,
    help: "Son 12 ayda en çok satanlara giren farklı marka sayısı için alt sınır." },
  { key: "min_net_margin", label: "Net Kâr Marjı", dir: "≥", unit: "pct", min: 0, max: 100, step: 1,
    help: "Kâr hesaplayıcısındaki net marj için alt sınır." },
];
const setState = { loaded: null, busy: false };

// Birim dönüşümü yalnızca gösterim içindir: oranlar formda yüzde olarak düzenlenir
const toDisplay = (f, v) => v == null || isNaN(v) ? "" : f.unit === "pct" ? +(Number(v) * 100).toFixed(2) : +Number(v).toFixed(2);
const fromDisplay = (f, v) => f.unit === "pct" ? +(v / 100).toFixed(4) : f.unit === "count" ? Math.round(v) : +v;
const fmtThreshold = (f, v) => v == null || isNaN(v) ? "—"
  : f.unit === "usd" ? "$" + Number(v).toFixed(2) : f.unit === "pct" ? "%" + toDisplay(f, v) : String(v);

function setBanner(kind, html) {
  const el = $("#set-banner");
  if (!kind) { el.style.display = "none"; el.innerHTML = ""; return; }
  const icon = { ok: "check_circle", warn: "info", bad: "error" }[kind];
  el.className = `set-banner ${kind} mt-6`;
  el.innerHTML = `<span class="material-symbols-outlined">${icon}</span><div>${html}</div>`;
  el.style.display = "flex";
}

function buildSettingsForm() {
  const form = $("#set-form");
  form.innerHTML = "";
  THRESHOLD_FIELDS.forEach((f, i) => {
    const wrap = document.createElement("div");
    wrap.className = "set-field";
    wrap.dataset.key = f.key;
    const prefix = f.unit === "usd" ? "$" : f.unit === "pct" ? "%" : "";
    const suffix = f.unit === "count" ? "marka" : "";
    const scale = (v) => f.unit === "usd" ? "$" + v : f.unit === "pct" ? "%" + v : String(v);
    wrap.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <label for="set-in-${f.key}" class="flex items-start gap-2 min-w-0">
          <span class="chip na shrink-0">${String(i + 1).padStart(2, "0")}</span>
          <span class="min-w-0"><span class="block font-semibold text-sm">${esc(f.label)} <span class="text-secondary font-normal">${f.dir}</span></span>
          <span class="block text-xs text-secondary mt-0.5">${esc(f.help)}</span></span>
        </label>
        <span class="set-num shrink-0">${prefix}<input type="number" id="set-in-${f.key}" class="field" min="${f.min}" max="${f.max}" step="${f.step}" inputmode="decimal">${suffix ? `<span class="text-xs font-normal text-secondary">${suffix}</span>` : ""}</span>
      </div>
      <input type="range" class="set-range" min="${f.min}" max="${f.max}" step="${f.step}" aria-label="${esc(f.label)} eşiği">
      <div class="set-scale"><span>${scale(f.min)}</span><span class="set-loaded"></span><span>${scale(f.max)}</span></div>
      <div class="set-err"></div>`;
    const num = wrap.querySelector('input[type="number"]');
    const range = wrap.querySelector('input[type="range"]');
    num.addEventListener("input", () => { if (num.value !== "") range.value = num.value; updateSettingsState(); });
    range.addEventListener("input", () => { num.value = range.value; updateSettingsState(); });
    form.appendChild(wrap);
  });
}

function fillSettingsForm(values) {
  THRESHOLD_FIELDS.forEach(f => {
    const wrap = $(`#set-form [data-key="${f.key}"]`);
    const v = toDisplay(f, values?.[f.key]);
    wrap.querySelector('input[type="number"]').value = v;
    wrap.querySelector('input[type="range"]').value = v === "" ? f.min : v;
    wrap.querySelector(".set-loaded").textContent = `Kayıtlı: ${fmtThreshold(f, values?.[f.key])}`;
  });
  updateSettingsState();
}

/** Formu doğrula; geçerliyse backend birimiyle 6 anahtarlı nesneyi döndür */
function readSettingsForm() {
  const out = {};
  let valid = true, dirty = 0;
  THRESHOLD_FIELDS.forEach(f => {
    const wrap = $(`#set-form [data-key="${f.key}"]`);
    const raw = wrap.querySelector('input[type="number"]').value.trim();
    const v = Number(raw);
    let err = "";
    if (raw === "" || !isFinite(v)) err = "Sayı girin.";
    else if (v < f.min || v > f.max) err = `${f.min}–${f.max} aralığında olmalı.`;
    else if (f.unit === "count" && !Number.isInteger(v)) err = "Tam sayı olmalı.";
    wrap.querySelector(".set-err").textContent = err;
    wrap.classList.toggle("invalid", !!err);
    if (err) { valid = false; wrap.classList.remove("dirty"); return; }
    out[f.key] = fromDisplay(f, v);
    const isDirty = setState.loaded && Math.abs(out[f.key] - Number(setState.loaded[f.key])) > 1e-9;
    wrap.classList.toggle("dirty", !!isDirty);
    if (isDirty) dirty++;
  });
  return { values: out, valid, dirty };
}

function updateSettingsState() {
  const { valid, dirty } = readSettingsForm();
  const ready = !!setState.loaded && !setState.busy;
  $("#set-save").disabled = !ready || !valid || !dirty;
  $("#set-revert").disabled = !ready || !dirty;
  $("#set-reset").disabled = !ready;
  const chip = $("#set-dirty-chip");
  if (!setState.loaded) { chip.className = "chip bad"; chip.textContent = "Yüklenemedi"; }
  else if (!valid) { chip.className = "chip bad"; chip.textContent = "Geçersiz değer var"; }
  else if (dirty) { chip.className = "chip warn"; chip.textContent = `${dirty} kaydedilmemiş değişiklik`; }
  else { chip.className = "chip ok"; chip.textContent = "Kayıtlı değerlerle aynı"; }
  $("#set-status").textContent = !setState.loaded ? "Eşikler okunamadı."
    : dirty ? `${dirty} eşik değişti — henüz kaydedilmedi.` : "Tüm eşikler kayıtlı değerlerle aynı.";
}

/** 6 anahtarın hepsi sayı mı? (backend yanıtını olduğu gibi kabul etmeden önce) */
function isThresholdObject(o) {
  return o && typeof o === "object" && THRESHOLD_FIELDS.every(f => typeof o[f.key] === "number" && isFinite(o[f.key]));
}

async function loadSettings() {
  if (!$("#set-form").children.length) buildSettingsForm();
  setBanner(null);
  $("#set-dirty-chip").className = "chip na";
  $("#set-dirty-chip").textContent = "Yükleniyor…";
  try {
    apiFetch(`${API_BASE}/api/verdict-rule`).then(r => r.ok ? r.json() : null).then(rule => {
      if (!rule) return;
      $("#set-rule-text").textContent = `${rule.text}. Bu kural backend'de sabittir, buradan değiştirilemez.`;
      $("#set-rule-chip").textContent = `${rule.eliminate_at}+ olumsuz → Elenmiş`;
    }).catch(() => {});
    const res = await apiFetch(`${API_BASE}/api/thresholds`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (!isThresholdObject(body)) throw new Error("beklenmeyen yanıt biçimi");
    setState.loaded = body;
    fillSettingsForm(body);
  } catch (err) {
    setState.loaded = null;
    updateSettingsState();
    setBanner("bad", `Eşikler yüklenemedi: ${esc(err.message)}`);
  }
}

/** FastAPI hata gövdesini okunur metne çevir (400: string, 422: doğrulama listesi) */
function apiErrorText(data, status) {
  const d = data && data.detail;
  if (Array.isArray(d)) return d.map(x => `${(x.loc || []).slice(-1)[0] || "alan"}: ${x.msg || "geçersiz"}`).join(" · ");
  if (typeof d === "string" && d) return d;
  return `HTTP ${status}`;
}

/** PUT /api/thresholds ve POST /api/thresholds/reset — yanıt 6 anahtarlı eşik nesnesi */
async function thresholdWrite(method, url, body) {
  const res = await apiFetch(url, {
    method, headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error("Oturum gerekli — giriş yapıp tekrar deneyin.");
  if (!res.ok) throw new Error(apiErrorText(data, res.status));
  if (!isThresholdObject(data)) throw new Error("Backend beklenmeyen bir yanıt döndürdü.");
  return data;
}

async function runSettingsAction(btn, fn) {
  setState.busy = true;
  updateSettingsState();
  const originalHtml = btn.innerHTML;
  btn.textContent = "gönderiliyor…";
  try {
    await fn();
  } catch (err) {
    setBanner("bad", `İşlem başarısız: ${esc(err.message)}<br><span class='text-xs'>Değerleriniz formda korundu.</span>`);
  } finally {
    btn.innerHTML = originalHtml;
    setState.busy = false;
    updateSettingsState();
  }
}

(function bindSettingsView() {
  $("#set-save").addEventListener("click", (e) => {
    const { values, valid, dirty } = readSettingsForm();
    if (!valid || !dirty) return;
    runSettingsAction(e.currentTarget, async () => {
      setState.loaded = await thresholdWrite("PUT", `${API_BASE}/api/thresholds`, values);
      fillSettingsForm(setState.loaded);
      setBanner("ok", "Eşikler kaydedildi. Bir sonraki analizde ön değerlendirme bu eşiklerle yapılır; açık analiz ekranı yeniden puanlanmaz.");
    });
  });
  $("#set-reset").addEventListener("click", (e) => {
    if (!confirm("6 eşik de varsayılan değerlere döndürülecek. Emin misiniz?")) return;
    runSettingsAction(e.currentTarget, async () => {
      setState.loaded = await thresholdWrite("POST", `${API_BASE}/api/thresholds/reset`);
      fillSettingsForm(setState.loaded);
      setBanner("ok", "Eşikler varsayılan değerlere sıfırlandı. Bir sonraki analizde varsayılanlar kullanılır.");
    });
  });
  $("#set-revert").addEventListener("click", () => {
    if (setState.loaded) fillSettingsForm(setState.loaded);
    setBanner(null);
  });
})();


// ---------------------------------------------------------------------------
// Trendler & Fırsatlar — POST /api/discovery/trending (SellerSprite v2 keyword_aba_list — kelime ZORUNLU)
// ALAN ANLAMI: growth_rate / growth_4w / growth_12w = searchRankGrowthRate,
// yani arama SIRALAMASININ yükselme oranı (0.909 ≈ 11. sıradan 1. sıraya).
// Arama hacmi büyümesi DEĞİLDİR → panelde "Sıralama İvmesi". Hacim = searches.
// Her tarama 1–5 MCP çağrısı (yasak/filtre sonrası sonuç azalırsa sonraki sayfa — SUNUCUDA):
// filtre değişince otomatik çekme YOK, yalnızca "Tara".
// KATEGORİ YASAĞI: owner'ın yasakladığı kategoriler sunucuda atılır (yetki de sunucuda); burada
// yalnızca liste/yönetim arayüzü var. Sayısal filtreler oran ise % girilir, API'ye 0-1 gider.
// ---------------------------------------------------------------------------
const SEARCH_MODEL_LABELS = { 1: "Popüler Pazar", 2: "Anormal Hareketli", 3: "Sürekli Büyüyen", 4: "Hızlı Yükselen", 5: "Potansiyel", 6: "Uzun Kuyruk" };
const trdState = { data: null, lastParams: null, busy: false, sort: "backend", cats: null, seen: {}, charts: [] };
const TRD_PERIOD_LABEL = { weekly: "haftalık", monthly: "aylık", "3m": "3 aylık", "6m": "6 aylık", "9m": "9 aylık", "12m": "12 aylık", "36m": "3 yıllık" };
const TR_MONTHS = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
/** "202609" → "Eyl 26" */
const fmtYm = (ym, long = false) => {
  const y = String(ym || "").slice(0, 4), m = Number(String(ym || "").slice(4, 6));
  return m >= 1 && m <= 12 ? `${TR_MONTHS[m - 1]} ${long ? y : y.slice(2)}` : String(ym || "");
};
function fmtChange(v) {
  if (v == null || isNaN(v)) return "n/a";
  const pct = Number(v) * 100;
  return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}%${Math.abs(pct).toFixed(Math.abs(pct) >= 100 ? 0 : 1)}`;
}
const changeClass = v => v == null ? "text-secondary" : v > 0 ? "text-primary" : v < 0 ? "text-error" : "text-secondary";

/** Kart içi aylık arama hacmi grafiği (keyword_aba_trend). 3 yıllık periyotta 36 ay, diğerlerinde son 12 ay. */
function drawTrendVolumeChart(canvas, history, months, pc) {
  const rows = (history || []).slice(-months);
  if (!rows.length || !window.Chart) return null;
  const hl = pc ? new Set([pc.from, pc.to]) : new Set();
  return new Chart(canvas, {
    type: "line",
    data: {
      labels: rows.map(h => fmtYm(h.month)),
      datasets: [{
        data: rows.map(h => h.searches), borderColor: "#005c55", backgroundColor: "rgba(15,118,110,0.10)",
        fill: true, tension: 0.3, borderWidth: 2,
        pointRadius: rows.map(h => hl.has(h.month) ? 3.5 : 0), pointHoverRadius: 4,
        pointBackgroundColor: "#005c55",
      }],
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false },
        tooltip: { callbacks: { title: items => fmtYm(rows[items[0].dataIndex].month, true), label: c => ` ${fmtNum(c.parsed.y)} arama` } } },
      scales: {
        y: { grid: { color: CHART_GRID }, border: { display: false }, ticks: { color: CHART_TICK, maxTicksLimit: 4, font: { size: 10 }, callback: v => fmtCompact(v) } },
        x: { grid: { display: false }, ticks: { color: CHART_TICK, maxTicksLimit: months > 12 ? 9 : 6, maxRotation: 0, font: { size: 10 } } },
      },
    },
  });
}

/** Görsel URL'ine yalnızca https ise izin ver; aksi halde null */
function safeHttpsUrl(v) {
  if (typeof v !== "string" || !v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.href : null;
  } catch { return null; }
}

/** Sıralama ivmesi: 0-1 oran → "+%90.9" (negatifse sıralama düşmüş) */
function fmtRankAccel(v) {
  if (v == null || v === "" || isNaN(v)) return "n/a";
  const n = Number(v) * 100;
  return (n > 0 ? "+" : n < 0 ? "−" : "") + "%" + Math.abs(n).toFixed(1);
}
const rankAccelClass = (v) => v == null || isNaN(v) ? "text-secondary" : Number(v) > 0 ? "text-primary" : Number(v) < 0 ? "text-error" : "text-secondary";

/**
 * purchase_rate / click_rate / conversion_rate — gerçek MCP verisiyle doğrulandı:
 * HER ZAMAN 0-1 oran (ör. purchase_rate = purchases/searches = 17881/2518485 = 0.0071).
 * Büyüklüğe bakıp tahmin yapma; daima ×100 göster.
 */
function fmtRate(v) {
  if (v == null || v === "" || isNaN(v)) return "n/a";
  return "%" + (Number(v) * 100).toFixed(2);
}

// [input id, API alanı, ölçek (oran alanlarında % → 0-1), tam sayı mı]
const TRD_NUM_FILTERS = [
  ["#trd-minsearch", "min_searches", 1, true], ["#trd-maxsearch", "max_searches", 1, true],
  ["#trd-minpurch", "min_purchases", 1, true], ["#trd-minprate", "min_purchase_rate", 0.01, false],
  ["#trd-mingrowth", "min_growth", 0.01, false], ["#trd-maxclick", "max_click_share", 0.01, false],
  ["#trd-maxbid", "max_bid", 1, false], ["#trd-maxwords", "max_words", 1, true],
];
const TRD_TEXT_FILTERS = [["#trd-include", "include_keywords"], ["#trd-exclude", "exclude_keywords"]];

/** Geçersiz sayı varsa { error } döner. */
function readTrendParams() {
  const out = {
    marketplace: $("#trd-market").value,
    search_model: Number($("#trd-model").value),
    granularity: $("#trd-gran").value,
    size: Number($("#trd-size").value),
  };
  const cat = $("#trd-category").value;
  if (cat) out.category = cat;
  TRD_TEXT_FILTERS.forEach(([sel, key]) => { const v = $(sel).value.trim(); if (v) out[key] = v; });
  if (!out.include_keywords) {
    // SellerSprite v2: ABA listesi çapa ister (keyword) — kelimesiz tarama sunucuda 422
    $("#trd-filters").open = true;
    $("#trd-include").focus();
    return { error: "SellerSprite v2'de Trend taraması için en az bir kelime gerekiyor: \"İçermeli (kelime)\" alanına yazın (ör. lamp)." };
  }
  for (const [sel, key, scale, int] of TRD_NUM_FILTERS) {
    const el = $(sel), raw = el.value.trim();
    if (raw === "") continue;
    const n = Number(raw);
    const min = el.min === "" ? -Infinity : Number(el.min), max = el.max === "" ? Infinity : Number(el.max);
    if (!isFinite(n) || n < min || n > max) {
      const label = el.closest("label")?.querySelector("span")?.textContent || key;
      return { error: `"${label}" ${isFinite(min) ? min : ""}${isFinite(max) ? "–" + max : " veya daha büyük"} aralığında bir sayı olmalı.` };
    }
    out[key] = int ? Math.round(n) : Math.round(n * scale * 1e6) / 1e6;
  }
  if (out.min_searches != null && out.max_searches != null && out.min_searches > out.max_searches)
    return { error: "Min. arama hacmi, maks. arama hacminden büyük olamaz." };
  return out;
}

function updateTrendFilterCount() {
  const n = TRD_TEXT_FILTERS.filter(([sel]) => $(sel).value.trim()).length
          + TRD_NUM_FILTERS.filter(([sel]) => $(sel).value.trim() !== "").length;
  const chip = $("#trd-filter-count");
  chip.textContent = n ? `${n} filtre` : "kapalı";
  chip.className = `chip ${n ? "ok" : "na"} !text-[10px]`;
}

function updateTrendsStale() {
  updateTrendFilterCount();
  const stale = !!trdState.lastParams && JSON.stringify(readTrendParams()) !== JSON.stringify(trdState.lastParams);
  $("#trd-stale").style.display = stale ? "block" : "none";
}

// ---- Kategoriler & yasak listesi (GET /api/trends/categories) ----
const trdBannedKeys = () => new Set((trdState.cats?.banned || []).map(b => b.name.toLowerCase()));
const trdBannedWords = () => (trdState.cats?.banned_words || []).map(b => b.name.toLowerCase());
const _reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Sunucudaki trends.word_ban_hit ile aynı kural: tam kelime/ifade, harf duyarsız, sondaki -s/-es dahil. */
function trdWordBanned(keyword, words) {
  const text = String(keyword || "");
  return words.some(w => {
    const body = w.split(/\s+/).filter(Boolean).map(_reEsc).join("\\s+");
    return body && new RegExp(`(?<![\\p{L}\\p{N}])${body}(?:e?s)?(?![\\p{L}\\p{N}])`, "iu").test(text);
  });
}

function renderTrendCategoryOptions() {
  const market = $("#trd-market").value;
  const sel = $("#trd-category");
  const prev = sel.value;
  const banned = trdBannedKeys();
  const known = (trdState.cats?.marketplace === market ? trdState.cats.known : []).map(k => k.name);
  const knownKeys = new Set(known.map(n => n.toLowerCase()));
  const seen = (trdState.seen[market] || []).filter(n => !knownKeys.has(n.toLowerCase()) && !banned.has(n.toLowerCase()));
  let html = `<option value="">Tüm kategoriler</option>`;
  if (known.length) html += `<optgroup label="SellerSprite kategorileri">${known.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}</optgroup>`;
  if (seen.length) html += `<optgroup label="Son taramada görülen">${seen.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}</optgroup>`;
  sel.innerHTML = html;
  sel.value = [...sel.options].some(o => o.value === prev) ? prev : "";
  const note = $("#trd-cat-note");
  if (!known.length) {
    note.textContent = seen.length
      ? `${market} için kategori kodları doğrulanmadı: liste son taramadan gelir ve filtre taranan sayfalarda panelde uygulanır.`
      : `${market} için kategori listesi ilk taramadan sonra dolar (kategori kodları yalnızca US için doğrulandı).`;
    note.style.display = "block";
  } else {
    note.style.display = "none";
  }
}

function renderTrendBans() {
  const c = trdState.cats;
  const card = $("#trd-ban-card");
  if (!c) { card.style.display = "none"; return; }
  const manage = !!c.can_manage;
  // Owner olmayan: yalnızca yasak varsa (salt okunur) göster
  const words = c.banned_words || [];
  card.style.display = manage || c.banned.length || words.length ? "" : "none";
  $("#trd-ban-form").style.display = manage ? "" : "none";
  $("#trd-ban-count").textContent = `${c.banned.length + words.length}`;
  $("#trd-ban-hint").textContent = manage
    ? "Yasaklı kategorideki (kategorilerinden biri bile) ya da metninde yasaklı kelime geçen keyword'ler kimsenin taramasında görünmez. Kartlardaki kategori etiketinden de yasaklayabilirsiniz."
    : "Bu kategorilerdeki ve bu kelimeleri içeren keyword'ler owner kararıyla trendlerde gösterilmez.";
  const fill = (list, items, kind, emptyText) => {
    list.innerHTML = items.length ? "" : `<span class="text-xs text-secondary">${emptyText}</span>`;
    items.forEach(b => {
      const chip = document.createElement("span");
      chip.className = "chip bad inline-flex items-center gap-1";
      chip.title = `Yasaklayan: ${b.banned_by_name || "—"} · ${fmtStamp(b.banned_at)}`;
      chip.innerHTML = `${esc(b.name)}${manage ? `<button type="button" class="trd-unban inline-flex" aria-label="Yasağı kaldır"><span class="material-symbols-outlined" style="font-size:14px">close</span></button>` : ""}`;
      chip.querySelector(".trd-unban")?.addEventListener("click", () => unbanTrendCategory(b.name, kind));
      list.appendChild(chip);
    });
  };
  fill($("#trd-ban-list"), c.banned, "category", "Yasaklı kategori yok.");
  fill($("#trd-ban-word-list"), words, "word", "Yasaklı kelime yok.");
  const banned = trdBannedKeys();
  const market = $("#trd-market").value;
  const opts = new Set([...(c.marketplace === market ? c.known.map(k => k.name) : []), ...(trdState.seen[market] || [])]);
  $("#trd-ban-options").innerHTML = [...opts].filter(n => !banned.has(n.toLowerCase()))
    .map(n => `<option value="${esc(n)}"></option>`).join("");
}

async function loadTrendCategories() {
  const market = $("#trd-market").value;
  try {
    const res = await apiFetch(`${API_BASE}/api/trends/categories?marketplace=${encodeURIComponent(market)}`);
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(apiErrorText(data, res.status));
    trdState.cats = data;
  } catch (err) {
    $("#trd-cat-note").textContent = `Kategori listesi yüklenemedi: ${err.message}`;
    $("#trd-cat-note").style.display = "block";
    return;
  }
  renderTrendCategoryOptions();
  renderTrendBans();
  updateTrendsStale();
}

function setBanStatus(text, error = false) {
  const el = $("#trd-ban-status");
  el.textContent = text;
  el.className = `status-line self-center${error ? " error" : ""}`;
}

/** Yasak sonrası ekrandaki sonuçlardan o kategoridekileri hemen çıkar (sunucu da sonraki taramada atar). */
function dropBannedFromResults() {
  const d = trdState.data;
  if (!d) return;
  const banned = trdBannedKeys();
  const words = trdBannedWords();
  const before = d.results.length;
  d.results = d.results.filter(r => !(r.departments || []).some(x => banned.has(String(x).toLowerCase()))
                                    && !trdWordBanned(r.keyword, words));
  if (d.scan) d.scan.hidden_banned += before - d.results.length;
  renderTrends();
}

async function banTrendCategory(name, kind = "category") {
  name = (name || "").trim();
  const isWord = kind === "word";
  if (!name) { setBanStatus(isWord ? "Kelime girin." : "Kategori adı girin.", true); return; }
  if (!confirm(isWord
    ? `"${name}" kelimesi yasaklansın mı? Metninde bu kelime geçen keyword'ler (kategorisi ne olursa olsun) herkesin trend taramasından çıkarılır.`
    : `"${name}" kategorisi yasaklansın mı? Bu kategorideki keyword'ler herkesin trend taramasından çıkarılır.`)) return;
  setBanStatus("kaydediliyor…");
  try {
    const res = await apiFetch(`${API_BASE}/api/trends/${isWord ? "banned-words" : "banned-categories"}?marketplace=${encodeURIComponent($("#trd-market").value)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(apiErrorText(data, res.status));
    trdState.cats = data;
    $("#trd-ban-input").value = "";
    setBanStatus(data.added ? `"${name}" yasaklandı.` : `"${name}" zaten yasaklıydı.`);
    renderTrendCategoryOptions();
    renderTrendBans();
    dropBannedFromResults();
    updateTrendsStale();
  } catch (err) {
    setBanStatus(`Hata: ${err.message}`, true);
  }
}

async function unbanTrendCategory(name, kind = "category") {
  const isWord = kind === "word";
  if (!confirm(`"${name}" yasağı kaldırılsın mı? Sonraki taramalarda bu ${isWord ? "kelimeyi içeren keyword'ler" : "kategori"} yeniden görünür.`)) return;
  setBanStatus("kaydediliyor…");
  try {
    const qs = `name=${encodeURIComponent(name)}&marketplace=${encodeURIComponent($("#trd-market").value)}`;
    const res = await apiFetch(`${API_BASE}/api/trends/${isWord ? "banned-words" : "banned-categories"}?${qs}`, { method: "DELETE" });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(apiErrorText(data, res.status));
    trdState.cats = data;
    setBanStatus(`"${name}" yasağı kaldırıldı — görmek için yeniden tarayın.`);
    renderTrendCategoryOptions();
    renderTrendBans();
    updateTrendsStale();
  } catch (err) {
    setBanStatus(`Hata: ${err.message}`, true);
  }
}

async function scanTrends(force = false) {
  if (trdState.busy) return;
  const status = $("#trd-status");
  const params = readTrendParams();
  if (params.error) {
    status.textContent = params.error;
    status.className = "status-line error";
    return;
  }
  trdState.busy = true;
  $("#trd-scan").disabled = true;
  status.textContent = `${SEARCH_MODEL_LABELS[params.search_model]} keyword'ler taranıyor… (1–5 MCP çağrısı + keyword başına hacim geçmişi)`;
  status.className = "status-line loading";
  try {
    const res = await apiFetch(`${API_BASE}/api/discovery/trending`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(force ? { ...params, force_refresh: true } : params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(apiErrorText(data, res.status));
    if (!data || !Array.isArray(data.results)) throw new Error("Backend beklenmeyen bir yanıt döndürdü.");
    trdState.data = { ...data, _params: params, _at: new Date() };
    trdState.lastParams = params;
    const sc = data.scan || {};
    status.textContent = `Tarama tamamlandı · ${data.results.length} keyword`
      + (sc.scanned != null ? ` · ${fmtNum(sc.scanned)} keyword tarandı` : "")
      + (sc.mcp_calls != null ? ` · ${fmtNum(sc.mcp_calls)} MCP çağrısı` + (sc.cached_calls ? `, ${fmtNum(sc.cached_calls)} yanıt kayıtlı veriden (${fmtCacheAge(data.cache_age_seconds)} çekilmiş; 72 saat dolmadan kota harcanmaz)` : "") : "")
      + (sc.hidden_banned ? ` · ${fmtNum(sc.hidden_banned)} yasaklı kategoriden gizlendi` : "")
      + (sc.filtered_out ? ` · ${fmtNum(sc.filtered_out)} filtreye takıldı` : "");
    status.className = "status-line";
    if (Array.isArray(data.departments_seen)) trdState.seen[params.marketplace] = data.departments_seen;
    renderTrendCategoryOptions();
    renderTrendBans();
    renderTrends();
  } catch (err) {
    status.textContent = `Hata: ${err.message}`;
    status.className = "status-line error";
  } finally {
    trdState.busy = false;
    $("#trd-scan").disabled = false;
    updateTrendsStale();
  }
}

function renderTrends() {
  const d = trdState.data;
  $("#trd-empty").classList.toggle("hidden", !!d);
  $("#trd-content").classList.toggle("hidden", !d);
  if (!d) return;
  const p = d._params;
  $("#trd-summary-chip").textContent = `${d.search_model_label || SEARCH_MODEL_LABELS[p.search_model]} · ${d.results.length} aday`;
  $("#trd-refresh").style.display = d.source && d.source !== "live" ? "" : "none";
  $("#trd-meta").textContent = `${p.marketplace} · ${TRD_PERIOD_LABEL[p.granularity] || p.granularity}`
    + (d.period_months ? ` (son ayın arama hacmi ÷ ${d.period_months} ay önceki − 1'e göre sıralı)` : "")
    + (d.category ? ` · ${d.category}${d.category_mode === "panel" ? " (panelde süzüldü)" : ""}` : "")
    + (d.total != null ? ` · SellerSprite'ta ${fmtNum(d.total)} eşleşme` : "")
    + (d.scan?.hidden_banned ? ` · ${fmtNum(d.scan.hidden_banned)} yasaklı gizlendi` : "")
    + (d.source && d.source !== "live" ? ` · kayıtlı veri (${fmtCacheAge(d.cache_age_seconds)})` : "")
    + ` · ${d._at.toLocaleTimeString("tr-TR")}`;

  let rows = d.results.map((r, i) => ({ ...r, _rank: i + 1 }));
  if (trdState.sort !== "backend") {
    const k = trdState.sort;
    // Düşük olanın iyi olduğu metrikler artan, diğerleri azalan; değeri olmayan her zaman sonda
    const asc = k === "click_share" || k === "bid";
    const val = r => k === "period_change" ? r.period_change?.change : r[k];
    rows.sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null || y == null) return (x == null) - (y == null);
      return asc ? x - y : y - x;
    });
  }
  trdState.charts.forEach(c => c.destroy());
  trdState.charts = [];
  // Dönem karşılaştırmasının başlangıç ayı da grafikte görünsün (12 ay → 13 nokta, 3 yıl → 37)
  const chartMonths = d.period_months >= 12 ? d.period_months + 1 : 12;
  const manage = !!trdState.cats?.can_manage;
  const list = $("#trd-list");
  list.innerHTML = rows.length ? "" : `<div class="card card-pad text-sm text-secondary lg:col-span-2">Bu filtrelerle sonuç bulunamadı${d.scan?.pages ? ` (${fmtNum(d.scan.scanned)} keyword tarandı)` : ""}. Filtreleri gevşetmeyi, başka bir kategori ya da pazar tipini deneyin.</div>`;
  rows.forEach(r => {
    const card = document.createElement("div");
    card.className = "card p-5 flex flex-col gap-4 min-w-0";
    const depts = (r.departments || []).slice(0, 3).map(x => manage
      ? `<span class="chip na inline-flex items-center gap-1">${esc(x)}<button type="button" class="trd-ban-chip inline-flex text-error" data-cat="${esc(x)}" title="Bu kategoriyi yasakla" aria-label="${esc(x)} kategorisini yasakla"><span class="material-symbols-outlined" style="font-size:14px">block</span></button></span>`
      : `<span class="chip na">${esc(x)}</span>`).join("");
    const brands = (r.top3_brands || []).map(b => `<span class="chip">${esc(b)}</span>`).join("") || `<span class="text-xs text-secondary">—</span>`;
    const asins = (r.top3_asins || []).map(a => {
      const img = safeHttpsUrl(a.image_url);
      const tip = `${a.asin || ""} · CTR ${fmtRate(a.click_rate)} · CVR ${fmtRate(a.conversion_rate)}`;
      return `<div class="flex items-center gap-2 min-w-0" title="${esc(tip)}">
        ${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" class="w-10 h-10 rounded-lg object-contain bg-surface-container-low border border-hairline shrink-0">`
              : `<span class="w-10 h-10 rounded-lg bg-surface-container-low grid place-items-center text-outline shrink-0"><span class="material-symbols-outlined">image</span></span>`}
        <div class="min-w-0 text-[11px] leading-4"><div class="mono font-semibold truncate">${esc(a.asin || "—")}</div><div class="text-secondary">CTR ${fmtRate(a.click_rate)} · CVR ${fmtRate(a.conversion_rate)}</div></div>
      </div>`;
    }).join("");
    const hasHist = (r.volume_history || []).length > 1;
    const pc = r.period_change;
    const periodHtml = d.period_months
      ? (pc ? `<div class="text-xs tabular" title="${esc(fmtYm(pc.from, true))}: ${fmtNum(pc.from_searches)} → ${esc(fmtYm(pc.to, true))}: ${fmtNum(pc.to_searches)} arama">
                 <span class="text-secondary">${d.period_months === 36 ? "3 yıl" : d.period_months + " ay"}:</span>
                 <span class="font-semibold ${changeClass(pc.change)}">${fmtChange(pc.change)}</span>
                 <span class="text-secondary">(${esc(fmtYm(pc.from))} → ${esc(fmtYm(pc.to))})</span></div>`
            : `<span class="text-xs text-secondary">Dönem değişimi hesaplanamadı (geçmiş eksik)</span>`)
      : "";
    const bidRange = r.bid_min != null && r.bid_max != null ? ` <span class="text-secondary font-normal text-xs">(${fmtUsd(r.bid_min)}–${fmtUsd(r.bid_max)})</span>` : "";
    card.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-1.5"><span class="chip ok">#${r._rank}</span>${depts}</div>
          <div class="font-display font-semibold text-[17px] leading-snug mt-2 break-words">${esc(r.keyword || "—")}</div>
        </div>
        <div class="text-right shrink-0" title="Arama sıralamasının yükselme oranı (searchRankGrowthRate). Arama hacmi büyümesi DEĞİLDİR.">
          <div class="eyebrow">Sıralama İvmesi</div>
          <div class="font-display text-[26px] font-medium tracking-tight tabular ${rankAccelClass(r.growth_rate)}">${fmtRankAccel(r.growth_rate)}</div>
          <div class="text-[11px] text-secondary tabular">4H <span class="${rankAccelClass(r.growth_4w)}">${fmtRankAccel(r.growth_4w)}</span> · 12H <span class="${rankAccelClass(r.growth_12w)}">${fmtRankAccel(r.growth_12w)}</span></div>
        </div>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl bg-surface-container-low p-3 text-xs">
        <div><div class="text-secondary">Arama hacmi</div><div class="font-semibold text-sm tabular mt-0.5" title="${fmtNum(r.searches)}">${fmtCompact(r.searches)}</div></div>
        <div><div class="text-secondary">Arama sırası</div><div class="font-semibold text-sm tabular mt-0.5">${r.search_rank != null ? "#" + fmtNum(r.search_rank) : "n/a"}</div></div>
        <div><div class="text-secondary">Satış</div><div class="font-semibold text-sm tabular mt-0.5" title="${fmtNum(r.purchases)}">${fmtCompact(r.purchases)} <span class="font-normal text-secondary">(${fmtRate(r.purchase_rate)})</span></div></div>
        <div><div class="text-secondary">Bid</div><div class="font-semibold text-sm tabular mt-0.5">${r.bid != null ? fmtUsd(r.bid) : "n/a"}${bidRange}</div></div>
        <div title="İlk 3 ASIN'in tıklama payı toplamı (clickShareRate). Yüksekse tıklamalar birkaç üründe toplanıyor."><div class="text-secondary">İlk 3 tıklama payı</div><div class="font-semibold text-sm tabular mt-0.5">${fmtRate(r.click_share)}</div></div>
        <div title="İlk 3 ASIN'in dönüşüm payı toplamı (cvsShareRate)."><div class="text-secondary">İlk 3 dönüşüm payı</div><div class="font-semibold text-sm tabular mt-0.5">${fmtRate(r.conversion_share)}</div></div>
        <div><div class="text-secondary">Tıklama</div><div class="font-semibold text-sm tabular mt-0.5" title="${fmtNum(r.clicks)}">${fmtCompact(r.clicks)}</div></div>
        <div><div class="text-secondary">Kelime sayısı</div><div class="font-semibold text-sm tabular mt-0.5">${(r.keyword || "").trim().split(/\s+/).filter(Boolean).length || "n/a"}</div></div>
      </div>
      <div>
        <div class="flex flex-wrap items-baseline justify-between gap-2 mb-1.5">
          <div class="eyebrow">Arama hacmi · son ${chartMonths > 13 ? "3 yıl" : "1 yıl"} (aylık)</div>
          ${periodHtml}
        </div>
        ${hasHist ? `<div class="relative h-[120px]"><canvas class="trd-vol-chart" aria-label="${esc(r.keyword || "")} aylık arama hacmi grafiği"></canvas></div>`
                  : `<div class="text-xs text-secondary">Hacim geçmişi alınamadı.</div>`}
      </div>
      <div><div class="eyebrow mb-1.5">Tıklama payı en yüksek 3 marka</div><div class="flex flex-wrap gap-1.5">${brands}</div></div>
      ${asins ? `<div><div class="eyebrow mb-2">İlk 3 ASIN</div><div class="grid grid-cols-1 sm:grid-cols-3 gap-2">${asins}</div></div>` : ""}
      <div class="flex justify-end mt-auto"><button type="button" class="trd-analyze btn btn-outline btn-sm"><span class="material-symbols-outlined">monitoring</span>Analiz Et</button></div>`;
    const cv = card.querySelector(".trd-vol-chart");
    list.appendChild(card);
    if (cv) { const ch = drawTrendVolumeChart(cv, r.volume_history, chartMonths, d.period_months ? pc : null); if (ch) trdState.charts.push(ch); }
    card.querySelectorAll(".trd-ban-chip").forEach(b => b.addEventListener("click", () => banTrendCategory(b.dataset.cat)));
    card.querySelector(".trd-analyze").addEventListener("click", () => {
      showView("search");
      runAnalysis(r.keyword, p.marketplace);
    });
  });
}

(function bindTrendsView() {
  $("#trd-form").addEventListener("submit", (e) => { e.preventDefault(); scanTrends(); });
  $("#trd-refresh").addEventListener("click", () => scanTrends(true));
  // Filtre değişikliği yalnızca "güncel değil" uyarısını açar — MCP çağrısı yapmaz
  ["#trd-model", "#trd-gran", "#trd-market", "#trd-category", "#trd-size",
   ...TRD_TEXT_FILTERS.map(f => f[0]), ...TRD_NUM_FILTERS.map(f => f[0])].forEach(sel => {
    $(sel).addEventListener("input", updateTrendsStale);
    $(sel).addEventListener("change", updateTrendsStale);
  });
  // Pazar yeri değişince kategori listesi o pazara göre yenilenir (MCP çağrısı yok)
  $("#trd-market").addEventListener("change", loadTrendCategories);
  $("#trd-clear").addEventListener("click", () => {
    [...TRD_TEXT_FILTERS, ...TRD_NUM_FILTERS].forEach(([sel]) => { $(sel).value = ""; });
    updateTrendsStale();
  });
  $("#trd-ban-form").addEventListener("submit", (e) => { e.preventDefault(); banTrendCategory($("#trd-ban-input").value, $("#trd-ban-kind").value); });
  $("#trd-ban-kind").addEventListener("change", () => {
    const word = $("#trd-ban-kind").value === "word";
    const inp = $("#trd-ban-input");
    inp.placeholder = word ? "Kelime ya da ifade, ör. halloween" : "Kategori adı, ör. Kindle Store";
    if (word) inp.removeAttribute("list"); else inp.setAttribute("list", "trd-ban-options");
  });
  $("#trd-sort").addEventListener("change", (e) => { trdState.sort = e.target.value; renderTrends(); });
})();


// ---------------------------------------------------------------------------
// Ana Sayfa — YALNIZCA veritabanından okur: GET /api/recent + GET /api/decisions.
// Açılışta hiçbir MCP çağrısı yapılmaz; trend taraması bile otomatik değildir
// (yalnızca Trendler sayfasına link). Tüm sayılar kayıtların sayımıdır.
// ---------------------------------------------------------------------------
const HOME_RECENT_LIMIT = 200;

function fmtAgo(tsSec) {
  if (!tsSec) return "—";
  const diff = Math.max(0, Date.now() / 1000 - tsSec);
  if (diff < 60) return "az önce";
  if (diff < 3600) return `${Math.floor(diff / 60)} dk önce`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} sa önce`;
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)} gün önce`;
  return new Date(tsSec * 1000).toLocaleDateString("tr-TR", { day: "2-digit", month: "short", year: "numeric" });
}
const fmtStamp = (tsSec) => tsSec ? new Date(tsSec * 1000).toLocaleString("tr-TR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

async function loadHome() {
  const status = $("#home-status");
  status.textContent = "yükleniyor…";
  status.className = "text-xs text-secondary";
  try {
    const [recRes, decRes] = await Promise.all([
      apiFetch(`${API_BASE}/api/recent?limit=${HOME_RECENT_LIMIT}`),
      apiFetch(`${API_BASE}/api/decisions`),
    ]);
    if (recRes.status === 401 || decRes.status === 401) throw new Error("Giriş gerekli.");
    const recBody = await recRes.json().catch(() => null);
    const decBody = await decRes.json().catch(() => null);
    if (!recRes.ok) throw new Error(apiErrorText(recBody, recRes.status));
    if (!decRes.ok) throw new Error(apiErrorText(decBody, decRes.status));
    renderHome(Array.isArray(recBody) ? recBody : [], decBody && typeof decBody === "object" ? decBody : {});
    status.textContent = `Güncellendi · ${new Date().toLocaleTimeString("tr-TR")}`;
  } catch (err) {
    status.textContent = `Veriler yüklenemedi: ${err.message}`;
    status.className = "text-xs text-error";
  }
}

function renderHome(recent, grouped) {
  const nowS = Date.now() / 1000;
  const keyOf = (kw, m) => `${String(kw).toLowerCase()}|${m}`;

  // --- Kararlar (backend: her keyword+pazar için EN SON karar) ---
  const decisions = [];
  ["Uygun", "Sınırda", "Elenmiş"].forEach(d => (grouped[d] || []).forEach(it => decisions.push({ ...it, decision: d })));
  const decMap = new Map(decisions.map(d => [keyOf(d.keyword, d.marketplace), d]));
  const cnt = (d) => (grouped[d] || []).length;
  const cU = cnt("Uygun"), cS = cnt("Sınırda"), cE = cnt("Elenmiş");
  const decTotal = cU + cS + cE;
  const pct = (n) => decTotal ? (n / decTotal) * 100 : 0;

  // --- Özet kartlar ---
  const capped = recent.length >= HOME_RECENT_LIMIT;
  $("#home-k-analyses").textContent = capped ? `${HOME_RECENT_LIMIT}+` : fmtNum(recent.length);
  const week = recent.filter(r => nowS - (r.fetched_at || 0) <= 7 * 86400).length;
  $("#home-k-week").textContent = week ? `+${week} bu hafta` : "bu hafta yok";
  const markets = new Set(recent.map(r => keyOf(r.keyword, r.marketplace)));
  $("#home-k-markets").textContent = `${fmtNum(markets.size)} farklı pazar${capped ? " (son " + HOME_RECENT_LIMIT + " sorgu)" : ""}`;
  [["uygun", cU], ["sinirda", cS], ["elenmis", cE]].forEach(([k, n]) => {
    $(`#home-k-${k}`).textContent = fmtNum(n);
    $(`#home-b-${k}`).style.width = pct(n) + "%";
    $(`#home-p-${k}`).textContent = decTotal ? `%${pct(n).toFixed(0)} kararların` : "henüz karar yok";
  });

  // --- Son incelenen pazarlar (recent zaten en yeni önce; keyword+pazar başına ilk kayıt) ---
  const seen = new Set();
  const latest = [];
  recent.forEach(r => {
    const k = keyOf(r.keyword, r.marketplace);
    if (seen.has(k)) return;
    seen.add(k);
    latest.push(r);
  });
  $("#home-markets-count").textContent = latest.length ? `${latest.length} pazar` : "";
  const list = $("#home-markets");
  list.innerHTML = latest.length ? "" : `<div class="p-6 text-sm text-secondary">Henüz analiz yok. <button type="button" class="crit-more" data-goto-inline="search">İlk analizi başlat →</button></div>`;
  latest.slice(0, 6).forEach(r => {
    const dec = decMap.get(keyOf(r.keyword, r.marketplace));
    const vChip = r.verdict ? `<span class="chip ${DECISION_CHIP[r.verdict] || "na"}">Ön öneri: ${esc(r.verdict)}</span>` : "";
    const dChip = dec ? `<span class="chip ${DECISION_CHIP[dec.decision] || "na"} chip-dot">Karar: ${esc(dec.decision)}</span>`
                      : `<span class="chip na">Karar yok</span>`;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "home-market";
    row.title = "Yeniden analiz et (canlı MCP çağrısı)";
    row.innerHTML = `
      <span class="w-10 h-10 shrink-0 rounded-lg bg-surface-container-low grid place-items-center text-primary"><span class="material-symbols-outlined">${/^B0[A-Z0-9]{8}/i.test(r.keyword) ? "inventory_2" : "manage_search"}</span></span>
      <span class="min-w-0 flex-1 text-left">
        <span class="block font-semibold text-[14px] leading-snug break-words">${esc(r.keyword)}</span>
        <span class="block text-xs text-secondary mt-0.5">${esc(r.marketplace)} · ${fmtAgo(r.fetched_at)}</span>
        ${dec?.note ? `<span class="block text-xs text-on-surface-variant italic mt-1 truncate">"${esc(dec.note)}"</span>` : ""}
      </span>
      <span class="flex flex-col items-end gap-1 shrink-0">${dChip}${vChip}</span>`;
    row.addEventListener("click", () => { showView("search"); runAnalysis(r.keyword, r.marketplace); });
    list.appendChild(row);
  });
  list.querySelectorAll("[data-goto-inline]").forEach(b => b.addEventListener("click", () => showView(b.dataset.gotoInline)));

  // --- Son aktiviteler: yalnızca gerçek kayıt zaman damgaları ---
  const events = [
    ...recent.map(r => ({ ts: r.fetched_at, type: "analysis", keyword: r.keyword, marketplace: r.marketplace, verdict: r.verdict })),
    ...decisions.map(d => ({ ts: d.decided_at, type: "decision", keyword: d.keyword, marketplace: d.marketplace, decision: d.decision, note: d.note, by: d.decided_by })),
  ].filter(e => e.ts).sort((a, b) => b.ts - a.ts).slice(0, 12);
  const feed = $("#home-feed");
  feed.innerHTML = events.length ? events.map(e => e.type === "analysis" ? `
    <li class="home-event">
      <span class="home-event-dot bg-primary"></span>
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-x-2 text-[11px] text-secondary"><span class="font-semibold tracking-wide uppercase text-primary">Analiz</span><span title="${esc(fmtStamp(e.ts))}">${fmtStamp(e.ts)}</span></div>
        <div class="text-[13px] mt-0.5 break-words"><b>${esc(e.keyword)}</b> <span class="text-secondary">(${esc(e.marketplace)})</span> analiz edildi${e.verdict ? ` · ön öneri <span class="chip ${DECISION_CHIP[e.verdict] || "na"}">${esc(e.verdict)}</span>` : ""}</div>
      </div>
    </li>` : `
    <li class="home-event">
      <span class="home-event-dot" style="background:${e.decision === "Uygun" ? "var(--primary)" : e.decision === "Elenmiş" ? "var(--error)" : "var(--tertiary-container)"}"></span>
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-x-2 text-[11px] text-secondary"><span class="font-semibold tracking-wide uppercase text-tertiary">Karar</span><span>${fmtStamp(e.ts)}</span>${e.by ? `<span>· ${esc(e.by)}</span>` : ""}</div>
        <div class="text-[13px] mt-0.5 break-words"><b>${esc(e.keyword)}</b> <span class="text-secondary">(${esc(e.marketplace)})</span> → <span class="chip ${DECISION_CHIP[e.decision] || "na"}">${esc(e.decision)}</span></div>
        ${e.note ? `<div class="text-xs text-on-surface-variant italic mt-0.5 break-words">"${esc(e.note)}"</div>` : ""}
      </div>
    </li>`).join("") : `<li class="text-sm text-secondary p-2">Henüz aktivite yok.</li>`;
}

(function bindHomeView() {
  $("#home-refresh").addEventListener("click", loadHome);
})();


// ---------------------------------------------------------------------------
// Eğitim & Görevler
// Sunucu uçları: GET /api/training/lessons (herkes, kendi atamaları),
// POST/PUT/DELETE /api/training/lessons[/id] (owner/admin),
// POST /api/training/lessons/{id}/complete (yalnızca kendi kaydı),
// GET /api/training/progress + GET /api/users (owner/admin),
// POST /api/users/{id}/role (yalnızca owner). Arayüzdeki gizleme yalnızca kolaylık.
// ---------------------------------------------------------------------------
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const ROLE_LABEL = { owner: "Owner", admin: "Admin", member: "Üye" };
const trnState = { data: null, users: [], progress: null, editing: null, qDraft: [] };

const isStaff = () => currentUser.role === "owner" || currentUser.role === "admin";
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fmtDue = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("tr-TR", { day: "2-digit", month: "short", year: "numeric" }); };

function dueChip(lesson) {
  if (!lesson.due_date) return "";
  const t = todayISO();
  if (!lesson.completed && lesson.due_date < t) return `<span class="chip bad">Gecikti · ${esc(fmtDue(lesson.due_date))}</span>`;
  return `<span class="chip ${lesson.completed ? "na" : "warn"}">Son tarih · ${esc(fmtDue(lesson.due_date))}</span>`;
}

/** Video alanı: YouTube (ID tekrar doğrulanır) -> nocookie gömme butonu; diğer https -> yeni sekme */
function lessonVideoHtml(l) {
  if (l.youtube_id && YT_ID_RE.test(l.youtube_id)) {
    return `<div class="trn-video-slot"><button type="button" class="trn-play btn btn-outline btn-sm" data-yt="${esc(l.youtube_id)}"><span class="material-symbols-outlined">play_circle</span>Videoyu oynat</button></div>`;
  }
  const url = safeHttpsUrl(l.video_url);
  if (url) {
    let host = ""; try { host = new URL(url).hostname.replace(/^www\./, ""); } catch {}
    return `<a class="btn btn-outline btn-sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span class="material-symbols-outlined">open_in_new</span>Videoyu aç${host ? ` <span class="text-secondary font-normal">(${esc(host)})</span>` : ""}</a>`;
  }
  return "";
}

// ---------------------------------------------------------------------------
// VİDEO İZLEME TAKİBİ (YouTube IFrame API) — sunucu kuralı api/watch.py, koşullar TRAINING_REQUIREMENTS.
// Oynatıcı OYNARKEN ve sekme görünürken her saniye konum okunur; ardışık iki okuma arasındaki ilerleme
// (en fazla 2× hız + pay) "izlendi" sayılır, ileri sarma sayılmaz. Aralıklar ~10 sn'de bir sunucuya gider;
// sunucu birleştirir ve zaman kuralıyla (2×) sınırlar. Oran ≥ %80 → "Tamamladım" açılır (sunucu da denetler).
// ---------------------------------------------------------------------------
let ytApiPromise = null;
function loadYtApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { try { prev && prev(); } catch {} resolve(window.YT); };
      const sc = document.createElement("script");
      sc.src = "https://www.youtube.com/iframe_api";
      sc.onerror = () => { ytApiPromise = null; reject(new Error("YouTube oynatıcısı yüklenemedi")); };
      document.head.appendChild(sc);
      setTimeout(() => reject(new Error("YouTube oynatıcısı yüklenemedi")), 15000);
    });
  }
  return ytApiPromise;
}
function mergeSegs(segs) {
  const out = [];
  segs.filter(x => x[1] > x[0]).map(x => [x[0], x[1]]).sort((a, b) => a[0] - b[0]).forEach(([a, b]) => {
    if (out.length && a <= out[out.length - 1][1] + 0.5) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  });
  return out;
}
const segsTotal = (segs) => segs.reduce((t, [a, b]) => t + (b - a), 0);
const trnTrackers = new Set();
function trnStopTrackers() { trnTrackers.forEach(t => t.stop()); trnTrackers.clear(); }

/** Oynatıcıyı kurar ve izlemeyi takip eder; onChange(oran) her ilerlemede çağrılır.
 *  Video içi sorular (l.questions): çözülmemiş bir sorunun anına gelince (ileri sarılsa da) video durur, soru kartı
 *  açılır; kişi doğruyu bulana kadar dener (sunucu doğru/yanlış döner), "Devam et" ile video sürer. onQuiz() her
 *  çözümde çağrılır. */
function embedYouTube(slot, l, onChange, onQuiz = () => {}) {
  const id = l.youtube_id;
  if (!YT_ID_RE.test(id)) return;
  const req = trnState.data?.requirements || {};
  const maxSpeed = req.max_speed || 2;
  const w = l.watch || (l.watch = { segments: [], duration: null, watched: 0, ratio: 0 });
  const wrap = document.createElement("div");
  wrap.className = "trn-video";
  const host = document.createElement("div");
  wrap.appendChild(host);
  const questions = l.questions || [];
  // Soru açıkken videonun üstünü örter (tıklayıp oynatmayı engeller); soru kartı videonun hemen altında
  const shade = document.createElement("div");
  shade.className = "qz-shade"; shade.hidden = true;
  shade.innerHTML = `<span><span class="material-symbols-outlined">quiz</span>Devam etmek için aşağıdaki soruyu cevapla</span>`;
  wrap.appendChild(shade);
  const quizBox = document.createElement("div");
  quizBox.className = "qz-box"; quizBox.hidden = true;
  quizBox.setAttribute("role", "dialog"); quizBox.setAttribute("aria-live", "polite");
  slot.replaceChildren(wrap, quizBox);
  let quizOpen = null, qTimer = null;
  let player = null, lastT = null, lastWall = 0, pending = [], tickTimer = null, beatTimer = null, busy = false, started = false;
  const ratioNow = () => {
    const d = w.duration || (player && player.getDuration ? player.getDuration() : 0) || 0;
    return d ? Math.min(1, segsTotal(mergeSegs([...(w.segments || []), ...pending])) / d) : 0;
  };
  const emit = () => onChange(ratioNow());
  const playing = () => player && player.getPlayerState && player.getPlayerState() === window.YT.PlayerState.PLAYING;
  // force: duraklatma/bitiş anında son konumu da say (oynatıcı artık PLAYING değil)
  const tick = (force = false) => {
    if (!(force || playing()) || document.visibilityState !== "visible" || !wrap.isConnected || wrap.offsetParent === null) { lastT = null; return; }
    const t = player.getCurrentTime(), now = performance.now();
    if (lastT != null) {
      const dt = t - lastT, dw = (now - lastWall) / 1000;
      if (dt > 0 && dt <= maxSpeed * dw + 0.5) { pending = mergeSegs([...pending, [lastT, t]]); emit(); }
    }
    lastT = t; lastWall = now;
  };
  const beat = async () => {
    if (busy) return;
    busy = true;
    const send = pending; pending = [];
    try {
      const r = await apiFetch(`${API_BASE}/api/training/lessons/${encodeURIComponent(l.id)}/watch`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duration: (player && player.getDuration && player.getDuration()) || w.duration || null, segments: send }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorText(b, r.status));
      Object.assign(w, b);
      emit();
    } catch { pending = mergeSegs([...send, ...pending]); }   // ağ hatası: bir sonraki bildirimde yeniden
    finally { busy = false; }
  };
  const stopTimers = () => { clearInterval(tickTimer); clearInterval(beatTimer); clearInterval(qTimer); tickTimer = beatTimer = qTimer = null; };
  const closeQuiz = () => { quizOpen = null; quizBox.hidden = true; shade.hidden = true; quizBox.replaceChildren(); };
  const openQuiz = (q) => {
    quizOpen = q;
    try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch {}
    const idx = questions.indexOf(q) + 1;
    quizBox.innerHTML = `
      <div class="flex flex-wrap items-center gap-2"><span class="chip warn">Soru ${idx}/${questions.length} · ${esc(fmtClock(q.at))}</span>
        <span class="text-[11px] text-secondary">Doğruyu bulana kadar deneyebilirsin.</span></div>
      <p class="qz-q">${esc(q.text)}</p>
      <div class="qz-opts">${q.options.map((o, j) => `<button type="button" class="qz-opt" data-j="${j}"><span class="qz-letter">${"ABCD"[j]}</span><span class="min-w-0 break-words">${esc(o)}</span></button>`).join("")}</div>
      <p class="qz-feedback" aria-live="polite"></p>
      <div class="flex justify-end"><button type="button" class="qz-continue btn btn-primary btn-sm" hidden><span class="material-symbols-outlined">play_arrow</span>Devam et</button></div>`;
    const btns = [...quizBox.querySelectorAll(".qz-opt")];
    const fb = quizBox.querySelector(".qz-feedback"), cont = quizBox.querySelector(".qz-continue");
    const paint = () => {
      const my = q.my || {};
      btns.forEach((b, j) => {
        const right = my.solved && my.correct === j, wrong = (my.wrong || []).includes(j);
        b.classList.toggle("right", right); b.classList.toggle("wrong", wrong);
        b.disabled = !!my.solved || wrong;
        b.setAttribute("aria-label", `${"ABCD"[j]}: ${q.options[j]}${right ? " — doğru" : wrong ? " — yanlış" : ""}`);
      });
      if (my.solved) {
        fb.className = "qz-feedback ok";
        fb.innerHTML = `<b>Doğru!</b>${my.explanation ? ` ${esc(my.explanation)}` : ""}`;
        cont.hidden = false; cont.focus();
      }
    };
    btns.forEach((b, j) => b.addEventListener("click", async () => {
      if (b.disabled) return;
      btns.forEach(x => { x.disabled = true; });
      try {
        const r = await apiFetch(`${API_BASE}/api/training/lessons/${encodeURIComponent(l.id)}/questions/${encodeURIComponent(q.id)}/answer`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: j }),
        });
        const res = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(apiErrorText(res, r.status));
        q.my = res.my;
        if (!res.is_correct) { fb.className = "qz-feedback bad"; fb.innerHTML = `<b>Yanlış.</b> Tekrar dene.`; }
        paint();
        if (q.my.solved) onQuiz();
      } catch (err) {
        fb.className = "qz-feedback bad"; fb.textContent = `Cevap gönderilemedi: ${err.message}`;
        paint();
      }
    }));
    cont.addEventListener("click", () => { closeQuiz(); try { player.playVideo(); } catch {} });
    quizBox.hidden = false; shade.hidden = false;
    paint();
    quizBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  // Çözülmemiş ve anı gelmiş (ya da ileri sarılarak geçilmiş) ilk soru → videoyu durdur, soruyu aç
  const checkQuiz = () => {
    if (quizOpen || !questions.length || !player || !player.getCurrentTime) return;
    const t = player.getCurrentTime();
    const q = questions.filter(x => !(x.my && x.my.solved) && x.at <= t + 0.2).sort((a, b) => a.at - b.at)[0];
    if (!q) return;
    tick(true); lastT = null;
    openQuiz(q);
    try { player.pauseVideo(); } catch {}
  };
  const onVis = () => { if (document.visibilityState !== "visible") { lastT = null; if (pending.length) beat(); } };
  document.addEventListener("visibilitychange", onVis);
  const tracker = { stop() {
    tick(playing()); stopTimers(); closeQuiz(); document.removeEventListener("visibilitychange", onVis);
    if (pending.length) beat();
    try { player && player.destroy && player.destroy(); } catch {}
  } };
  trnTrackers.add(tracker);
  loadYtApi().then((YT) => {
    if (!wrap.isConnected) return;
    player = new YT.Player(host, {
      host: "https://www.youtube-nocookie.com", videoId: id,
      playerVars: { rel: 0, autoplay: 1, playsinline: 1 },
      events: {
        onStateChange: (e) => {
          if (e.data === YT.PlayerState.PLAYING) {
            if (quizOpen) { try { player.pauseVideo(); } catch {} return; }   // soru cevaplanmadan oynatılamaz
            if (!started) { started = true; beat(); }   // sunucu zaman ölçümünü başlatır
            // Başlangıç noktası hemen alınır (ilk saniye kaybolmasın; atlamadan sonra da yeni konumdan başlar)
            lastT = player.getCurrentTime(); lastWall = performance.now();
            if (!tickTimer) { tickTimer = setInterval(tick, 1000); beatTimer = setInterval(beat, 10000); }
            if (questions.length && !qTimer) { qTimer = setInterval(checkQuiz, 250); checkQuiz(); }
          } else if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.ENDED) {
            tick(true); lastT = null; stopTimers(); beat();
            if (e.data === YT.PlayerState.ENDED) checkQuiz();   // videonun sonundaki soru
          }
        },
      },
    });
  }).catch(() => {
    // API yüklenemedi (ör. engelleyici): video yine izlenebilir ama takip edilemez → tamamlama açılmaz
    const f = document.createElement("iframe");
    f.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?rel=0&autoplay=1`;
    f.title = "Ders videosu"; f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen"; f.allowFullscreen = true;
    wrap.replaceChildren(f);
    const warn = document.createElement("p");
    warn.className = "text-xs text-error mt-1";
    warn.textContent = "İzleme takip edilemiyor: YouTube oynatıcı arayüzü yüklenemedi (reklam/içerik engelleyiciyi kapatıp sayfayı yenileyin). Tamamlamak için izlemenin kaydedilmesi gerekir."
      + (questions.length ? " Video içi sorular da bu yüzden gösterilemiyor." : "");
    slot.appendChild(warn);
  });
}

async function loadTraining() {
  const status = $("#trn-status");
  const guest = !currentUser.role;
  $("#trn-guest").style.display = guest ? "block" : "none";
  $("#trn-mine").style.display = guest ? "none" : "block";
  $("#trn-progress").style.display = guest ? "none" : "block";
  $("#trn-staff").style.display = !guest && isStaff() ? "flex" : "none";
  $("#trn-role-chip").textContent = guest ? "" : ROLE_LABEL[currentUser.role] || "";
  $("#trn-role-chip").style.display = guest ? "none" : "";
  if (guest) { status.textContent = ""; return; }

  status.textContent = "yükleniyor…"; status.className = "status-line loading mt-4";
  try {
    const reqs = [apiFetch(`${API_BASE}/api/training/lessons`)];
    const pt = trnState.progTeam ? `?team_id=${encodeURIComponent(trnState.progTeam)}` : "";
    if (isStaff()) reqs.push(apiFetch(`${API_BASE}/api/users`), apiFetch(`${API_BASE}/api/training/progress${pt}`));
    const resps = await Promise.all(reqs);
    const bodies = await Promise.all(resps.map(r => r.json().catch(() => ({}))));
    resps.forEach((r, i) => { if (!r.ok) throw new Error(apiErrorText(bodies[i], r.status)); });
    trnState.data = bodies[0];
    // Sunucunun döndürdüğü rol esastır (ör. rol bu arada değiştiyse)
    if (bodies[0].role && bodies[0].role !== currentUser.role) { currentUser.role = bodies[0].role; return loadTraining(); }
    if (isStaff()) { trnState.users = bodies[1].users || []; trnState.teams = bodies[1].teams || []; trnState.progress = bodies[2]; }
    renderTraining();
    status.textContent = ""; status.className = "status-line mt-4";
  } catch (err) {
    status.textContent = `Hata: ${err.message}`; status.className = "status-line error mt-4";
  }
}

function renderTraining() {
  const d = trnState.data;
  const prog = d.my_progress || { completed: 0, total: 0 };
  $("#trn-progress-done").textContent = prog.completed;
  $("#trn-progress-total").textContent = prog.total;
  $("#trn-progress-bar").style.width = prog.total ? (prog.completed / prog.total) * 100 + "%" : "0";
  $("#trn-mine-count").textContent = prog.total ? `${prog.completed}/${prog.total} tamamlandı` : "";

  // --- Derslerim ---
  trnStopTrackers();   // önceki kartların oynatıcıları (bekleyen izleme bildirimi gönderilir)
  const req = d.requirements || { watch_min_ratio: 0.8, note_min_chars: 100 };
  const list = $("#trn-mine-list");
  list.innerHTML = d.my_lessons.length ? "" : `<div class="card card-pad text-sm text-secondary xl:col-span-2">Sana atanmış ders yok.</div>`;
  d.my_lessons.forEach((l, i) => {
    const card = document.createElement("article");
    card.className = "card p-5 flex flex-col gap-3 min-w-0";
    card.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-1.5"><span class="chip na">Ders ${i + 1}</span>${dueChip(l)}</div>
          <h4 class="font-display font-semibold text-[17px] leading-snug mt-2 break-words">${esc(l.title)}</h4>
        </div>
        ${l.completed ? `<span class="chip ok shrink-0">Tamamlandı</span>` : `<span class="chip warn shrink-0">Bekliyor</span>`}
      </div>
      ${l.description ? `<p class="trn-desc text-[13.5px] text-on-surface-variant leading-relaxed">${esc(l.description)}</p>` : ""}
      ${lessonVideoHtml(l)}
      ${(l.questions || []).length ? `<div class="trn-quiz-sum text-[12px] text-secondary flex items-center gap-1.5"><span class="material-symbols-outlined !text-[16px]">quiz</span><span></span></div>` : ""}
      <div class="trn-note flex flex-col gap-1.5">
        <label class="eyebrow" for="trn-note-${esc(l.id)}">Kazanımlarım · Neler öğrendim?</label>
        <textarea id="trn-note-${esc(l.id)}" class="trn-note-input field !h-auto py-2 text-[13px] leading-relaxed" rows="3" maxlength="${TRN_NOTE_MAX}"
          placeholder="Bu ders / videodan edindiğin kazanımları ve öğrendiklerini yaz…">${esc(l.my_note || "")}</textarea>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="trn-note-status text-[11px] text-secondary">${l.my_note_at ? `Kaydedildi · ${esc(fmtStamp(l.my_note_at))}` : "Owner/admin bu notu görebilir."}</span>
          <span class="flex flex-wrap gap-1.5">
            <button type="button" class="trn-note-share btn btn-outline btn-sm" ${l.my_note ? "" : "disabled"} title="Notunu dersin soru-cevap başlığına cevap olarak paylaş (isteğe bağlı)"><span class="material-symbols-outlined">share</span>Başlıkta paylaş</button>
            <button type="button" class="trn-note-save btn btn-outline btn-sm" disabled><span class="material-symbols-outlined">save</span>Notu kaydet</button></span>
        </div>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2 mt-auto pt-2 border-t border-hairline">
        <span class="text-xs text-secondary">${l.completed ? `Tamamlanma: ${esc(fmtStamp(l.completed_at))}` : "Henüz tamamlanmadı"}</span>
        ${l.completed ? "" : `<ul class="trn-reqs w-full text-[12px] flex flex-col gap-0.5">
          ${l.youtube_id ? `<li class="trn-req-watch"></li>` : safeHttpsUrl(l.video_url) ? `<li class="text-secondary">• Video izlemesi takip edilemiyor (YouTube dışı bağlantı)</li>` : ""}
          <li class="trn-req-note"></li></ul>`}
        <button type="button" class="trn-qa btn btn-outline btn-sm ml-auto" title="Bu dersin forumdaki soru-cevap başlığı"><span class="material-symbols-outlined">forum</span>Soru-Cevap${l.discussion ? ` · ${fmtNum(l.discussion.replies)}` : ""}</button>
        <button type="button" class="trn-toggle btn ${l.completed ? "btn-outline" : "btn-primary"} btn-sm">
          <span class="material-symbols-outlined">${l.completed ? "undo" : "task_alt"}</span>${l.completed ? "Geri al" : "Tamamladım"}</button>
      </div>`;
    const toggle = card.querySelector(".trn-toggle");
    const pctTxt = (r) => `%${Math.floor((r || 0) * 100)}`;
    let watchRatio = l.watch ? l.watch.ratio || 0 : 0;
    // Tamamlama koşulları (sunucu da denetler): YouTube'da %80 izleme + kayıtlı ≥100 karakter kazanım notu
    const refreshReqs = () => {
      if (l.completed) return;
      const watchOk = !l.youtube_id || watchRatio >= req.watch_min_ratio;
      const n = noteCtl.length();
      const noteOk = n >= req.note_min_chars;
      const wEl = card.querySelector(".trn-req-watch"), nEl = card.querySelector(".trn-req-note");
      if (wEl) {
        wEl.className = `trn-req-watch ${watchOk ? "text-primary" : "text-secondary"}`;
        wEl.textContent = `${watchOk ? "✓" : "•"} Videonun en az ${pctTxt(req.watch_min_ratio)}'ini izle — izlenen: ${pctTxt(watchRatio)}${watchOk ? "" : " (2× hız sayılır; ileri sarılan kısım sayılmaz)"}`;
      }
      nEl.className = `trn-req-note ${noteOk ? "text-primary" : "text-secondary"}`;
      nEl.textContent = `${noteOk ? "✓" : "•"} Kazanım notu en az ${req.note_min_chars} karakter — şu an ${n}`;
      toggle.disabled = !(watchOk && noteOk);
      toggle.title = toggle.disabled ? "Önce koşulları tamamla" : "";
    };
    const qsum = card.querySelector(".trn-quiz-sum span:last-child");
    const refreshQuiz = () => {
      if (!qsum) return;
      const qs = l.questions || [], solved = qs.filter(q => q.my && q.my.solved).length;
      qsum.textContent = `Videoda ${qs.length} soru var — video o anlarda durur · cevaplanan: ${solved}/${qs.length}`;
      qsum.parentElement.className = `trn-quiz-sum text-[12px] flex items-center gap-1.5 ${solved === qs.length ? "text-primary" : "text-secondary"}`;
    };
    refreshQuiz();
    const play = card.querySelector(".trn-play");
    if (play) play.addEventListener("click", () => embedYouTube(play.parentElement, l, (r) => { watchRatio = r; refreshReqs(); }, refreshQuiz));
    const noteCtl = bindLessonNote(card, l, refreshReqs);
    refreshReqs();
    card.querySelector(".trn-qa").addEventListener("click", (e) => openLessonDiscussion(l, e.currentTarget));
    toggle.addEventListener("click", async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        if (!l.completed && noteCtl.isDirty()) await noteCtl.save();   // not yazılıp kaydedilmediyse önce kaydet
        const r = await apiFetch(`${API_BASE}/api/training/lessons/${encodeURIComponent(l.id)}/complete`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ completed: !l.completed }),
        });
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(apiErrorText(b, r.status));
        await loadTraining();
      } catch (err) {
        btn.disabled = false;
        $("#trn-status").textContent = `Hata: ${err.message}`; $("#trn-status").className = "status-line error mt-4";
      }
    });
    list.appendChild(card);
  });

  if (!isStaff()) return;
  renderLessonAdmin();
  renderMatrix();
  renderTrainingNotes();
}

// --- Ders yönetimi (owner/admin) ---
function renderTeamPicker(selected = []) {
  const sel = new Set(selected);
  $("#trn-f-teams").innerHTML = (trnState.teams || []).map(t => `
    <label><input type="checkbox" value="${esc(t.id)}" ${sel.has(t.id) ? "checked" : ""}><span title="${esc(t.name)}">${esc(t.name)}</span></label>`).join("")
    || `<span class="text-xs text-secondary">Henüz ekip yok — Ekip Yönetimi'nden oluşturun.</span>`;
}
function trnShowAssignPick(mode) {
  $("#trn-f-teams").style.display = mode === "teams" ? "grid" : "none";
  $("#trn-f-users").style.display = mode === "some" ? "grid" : "none";
}
const TRN_MODE_RADIO = { all: "all", teams: "teams", users: "some" };
function renderUserPicker(selected = []) {
  const box = $("#trn-f-users");
  const sel = new Set(selected);
  // Eğitim yalnızca ekip üyelerine atanır (sunucu da ekip dışı id'yi 422 ile reddeder)
  box.innerHTML = trnState.users.filter(u => u.in_team).map(u => `
    <label><input type="checkbox" value="${u.id}" ${sel.has(u.id) ? "checked" : ""}><span title="${esc(u.name || "")}">${esc(u.name || "(ad girilmemiş)")}</span>
      <span class="chip na !text-[10px]">${esc(ROLE_LABEL[u.role] || u.role)}</span></label>`).join("") || `<span class="text-xs text-secondary">Ekip üyesi yok.</span>`;
}

function resetLessonForm() {
  trnState.editing = null;
  $("#trn-f-id").value = ""; $("#trn-f-title").value = ""; $("#trn-f-desc").value = ""; $("#trn-f-url").value = "";
  const maxOrder = Math.max(0, ...((trnState.data?.all_lessons) || []).map(l => l.sort_order || 0));
  $("#trn-f-order").value = maxOrder + 1; $("#trn-f-due").value = "";
  $$('input[name="trn-assign"]').forEach(r => { r.checked = r.value === "all"; });
  trnShowAssignPick("all");
  renderUserPicker([]); renderTeamPicker([]); qzLoad([]);
  $("#trn-form-mode").textContent = "Yeni ders"; $("#trn-form-mode").className = "chip na";
  $("#trn-f-cancel").style.display = "none";
}

function fillLessonForm(l) {
  trnState.editing = l.id;
  $("#trn-f-id").value = l.id; $("#trn-f-title").value = l.title; $("#trn-f-desc").value = l.description || "";
  $("#trn-f-url").value = l.video_url || ""; $("#trn-f-order").value = l.sort_order ?? 0; $("#trn-f-due").value = l.due_date || "";
  const radio = TRN_MODE_RADIO[l.assign_mode] || (l.assign_all ? "all" : "some");
  $$('input[name="trn-assign"]').forEach(r => { r.checked = r.value === radio; });
  trnShowAssignPick(radio);
  renderUserPicker(l.assignee_ids || []); renderTeamPicker(l.team_ids || []); qzLoad(l.questions || []);
  $("#trn-form-mode").textContent = `Düzenleniyor: #${l.id}`; $("#trn-form-mode").className = "chip warn";
  $("#trn-f-cancel").style.display = "";
  $("#trn-form").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderLessonAdmin() {
  if (trnState.editing == null) resetLessonForm();
  else { const l = trnState.data.all_lessons.find(x => x.id === trnState.editing); l ? (renderUserPicker(l.assignee_ids), renderTeamPicker(l.team_ids || [])) : resetLessonForm(); }
  const tbody = $("#trn-lessons-tbody");
  const lessons = trnState.data.all_lessons || [];
  tbody.innerHTML = lessons.length ? "" : `<tr><td colspan="6" class="muted !text-center !py-6">Henüz ders yok — yukarıdan ekleyin.</td></tr>`;
  lessons.forEach(l => {
    const tr = document.createElement("tr");
    const video = l.youtube_id ? `<span class="chip ok">YouTube</span>${(l.questions || []).length ? ` <span class="chip na" title="Video içi soru">${l.questions.length} soru</span>` : ""}` : safeHttpsUrl(l.video_url) ? `<span class="chip na">Link</span>` : `<span class="muted">—</span>`;
    const tname = new Map((trnState.teams || []).map(t => [t.id, t.name]));
    const assign = l.assign_mode === "teams"
      ? (l.team_ids || []).map(id => `<span class="chip na mr-1 mb-1 max-w-[160px] truncate" title="${esc(tname.get(id) || "")}">${esc(tname.get(id) || "?")}</span>`).join("") || `<span class="chip bad" title="Atanmış ekip kalmadı — ders kimseye görünmüyor">Ekip yok</span>`
      : l.assign_mode === "all" || l.assign_all ? `<span class="chip ok">Tüm ekipler</span>` : `<span class="chip warn">${l.assignee_ids.length} kişi</span>`;
    tr.innerHTML = `<td class="l tabular">${esc(l.sort_order)}</td>
      <td class="l"><div class="font-semibold whitespace-normal break-words min-w-[160px]">${esc(l.title)}</div></td>
      <td class="l">${video}</td><td class="l">${l.due_date ? esc(fmtDue(l.due_date)) : '<span class="muted">—</span>'}</td><td class="l"><div class="whitespace-normal min-w-[110px]">${assign}</div></td>
      <td class="!text-center whitespace-nowrap"><button type="button" class="icon-btn trn-edit" title="Düzenle" aria-label="Düzenle"><span class="material-symbols-outlined">edit</span></button>
        <button type="button" class="icon-btn trn-del !text-error" title="Sil" aria-label="Sil"><span class="material-symbols-outlined">delete</span></button></td>`;
    tr.querySelector(".trn-edit").addEventListener("click", () => fillLessonForm(l));
    tr.querySelector(".trn-del").addEventListener("click", async () => {
      if (!confirm(`"${l.title}" dersi ve tüm tamamlama kayıtları silinsin mi?`)) return;
      const r = await apiFetch(`${API_BASE}/api/training/lessons/${encodeURIComponent(l.id)}`, { method: "DELETE" });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) { $("#trn-f-msg").textContent = `Hata: ${apiErrorText(b, r.status)}`; $("#trn-f-msg").className = "text-xs text-error"; return; }
      if (trnState.editing === l.id) trnState.editing = null;
      loadTraining();
    });
    tbody.appendChild(tr);
  });
}

// --- Video içi soru editörü (owner/admin). Sınırlar sunucuda (api/quiz.py); burada yalnızca kolaylık. ---
const QZ_MAX = 20, QZ_MIN_OPT = 2, QZ_MAX_OPT = 4;
/** "3:25", "1:02:03", "205" → saniye; geçersizse null */
function parseClock(v) {
  const t = String(v || "").trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const m = t.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/);
  if (!m || Number(m[3]) > 59 || (m[1] != null && Number(m[2]) > 59)) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(x)}` : `${pad(m)}:${pad(x)}`;
}
function qzSyncFromDom() {
  const rows = [...document.querySelectorAll("#trn-f-quiz-list .qz-edit")];
  trnState.qDraft = rows.map((row, i) => {
    const prev = (trnState.qDraft || [])[i] || {};
    const opts = [...row.querySelectorAll(".qz-opt-text")].map(x => x.value);
    const ci = [...row.querySelectorAll(".qz-opt-correct")].findIndex(x => x.checked);
    return { id: prev.id || null, atText: row.querySelector(".qz-at").value, text: row.querySelector(".qz-text").value,
             options: opts, correct: ci, explanation: row.querySelector(".qz-expl").value };
  });
}
function qzRender() {
  const box = $("#trn-f-quiz-list");
  const qs = trnState.qDraft || [];
  box.innerHTML = qs.length ? "" : `<span class="text-xs text-secondary">Henüz soru yok.</span>`;
  qs.forEach((q, i) => {
    const row = document.createElement("div");
    row.className = "qz-edit";
    row.innerHTML = `
      <div class="flex flex-wrap items-center gap-2">
        <span class="chip na">Soru ${i + 1}</span>
        <label class="inline-flex items-center gap-1.5 text-xs text-secondary">Dakika
          <input type="text" class="qz-at field !h-8 !w-24 text-center tabular" inputmode="numeric" placeholder="03:25" value="${esc(q.atText ?? "")}" aria-label="Sorunun çıkacağı an (dk:sn)"></label>
        <button type="button" class="qz-del icon-btn !text-error ml-auto" title="Soruyu sil" aria-label="Soruyu sil"><span class="material-symbols-outlined">delete</span></button>
      </div>
      <input type="text" class="qz-text field" maxlength="300" placeholder="Soru metni" value="${esc(q.text || "")}" aria-label="Soru metni">
      <div class="flex flex-col gap-1.5">
        ${q.options.map((o, j) => `<div class="flex items-center gap-2">
          <input type="radio" class="qz-opt-correct" name="qz-correct-${i}" ${q.correct === j ? "checked" : ""} title="Doğru şık" aria-label="Şık ${j + 1} doğru">
          <input type="text" class="qz-opt-text field !h-9 flex-1 min-w-0" maxlength="200" placeholder="Şık ${j + 1}" value="${esc(o)}" aria-label="Şık ${j + 1}">
          ${q.options.length > QZ_MIN_OPT ? `<button type="button" class="qz-opt-del icon-btn" data-j="${j}" title="Şıkkı kaldır" aria-label="Şıkkı kaldır"><span class="material-symbols-outlined">close</span></button>` : ""}
        </div>`).join("")}
        ${q.options.length < QZ_MAX_OPT ? `<div><button type="button" class="qz-opt-add btn btn-outline btn-sm"><span class="material-symbols-outlined">add</span>Şık ekle</button></div>` : ""}
      </div>
      <input type="text" class="qz-expl field" maxlength="500" placeholder="Açıklama (opsiyonel) — doğru cevaptan sonra gösterilir" value="${esc(q.explanation || "")}" aria-label="Açıklama">`;
    row.querySelector(".qz-del").addEventListener("click", () => { qzSyncFromDom(); trnState.qDraft.splice(i, 1); qzRender(); });
    row.querySelector(".qz-opt-add")?.addEventListener("click", () => { qzSyncFromDom(); trnState.qDraft[i].options.push(""); qzRender(); });
    row.querySelectorAll(".qz-opt-del").forEach(b => b.addEventListener("click", () => {
      qzSyncFromDom();
      const d = trnState.qDraft[i], j = Number(b.dataset.j);
      d.options.splice(j, 1);
      d.correct = d.correct === j ? -1 : d.correct > j ? d.correct - 1 : d.correct;
      qzRender();
    }));
    box.appendChild(row);
  });
  $("#trn-f-quiz-add").disabled = qs.length >= QZ_MAX;
}
function qzLoad(questions) {
  trnState.qDraft = (questions || []).map(q => ({ id: q.id, atText: fmtClock(q.at), text: q.text, options: [...q.options],
                                                   correct: q.correct, explanation: q.explanation || "" }));
  qzRender();
}
/** Taslağı doğrular; { error } ya da sunucuya gidecek { questions } döner. */
function qzCollect() {
  qzSyncFromDom();
  const out = [];
  for (const [i, q] of trnState.qDraft.entries()) {
    const n = i + 1, at = parseClock(q.atText);
    if (at == null) return { error: `${n}. soru: dakikayı dk:sn biçiminde yazın (ör. 03:25).` };
    if (!q.text.trim()) return { error: `${n}. soru: soru metni boş.` };
    const opts = q.options.map(o => o.trim());
    if (opts.some(o => !o)) return { error: `${n}. soru: boş şık var.` };
    if (new Set(opts.map(o => o.toLocaleLowerCase("tr"))).size !== opts.length) return { error: `${n}. soru: aynı şık iki kez yazılmış.` };
    if (q.correct < 0 || q.correct >= opts.length) return { error: `${n}. soru: doğru şıkkı işaretleyin.` };
    out.push({ id: q.id || null, at, text: q.text.trim(), options: opts, correct: q.correct, explanation: q.explanation.trim() });
  }
  return { questions: out };
}

async function saveLesson(e) {
  e.preventDefault();
  const msg = $("#trn-f-msg");
  const title = $("#trn-f-title").value.trim();
  const url = $("#trn-f-url").value.trim();
  const radio = $('input[name="trn-assign"]:checked').value;
  const mode = radio === "some" ? "users" : radio;
  const assignAll = mode === "all";
  const assignees = $$('#trn-f-users input:checked').map(i => Number(i.value));
  const teamIds = $$('#trn-f-teams input:checked').map(i => Number(i.value));
  const fail = (t) => { msg.textContent = t; msg.className = "text-xs text-error"; };
  if (!title) return fail("Başlık gerekli.");
  if (url && !safeHttpsUrl(url)) return fail("Video linki https:// ile başlamalı.");
  if (mode === "users" && !assignees.length) return fail("En az bir kişi seçin ya da 'Tüm ekipler'e atayın.");
  if (mode === "teams" && !teamIds.length) return fail("En az bir ekip seçin ya da 'Tüm ekipler'e atayın.");
  const qz = qzCollect();
  if (qz.error) return fail(qz.error);
  if (qz.questions.length && !/^https:\/\/([a-z0-9-]+\.)*(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(url)) return fail("Video içi sorular yalnızca YouTube videolu derslere eklenebilir.");
  const body = {
    title, description: $("#trn-f-desc").value, video_url: url || null,
    sort_order: Math.max(0, Math.round(Number($("#trn-f-order").value) || 0)),
    due_date: $("#trn-f-due").value || null, assign_all: assignAll, assign_mode: mode,
    assignee_ids: mode === "users" ? assignees : [], team_ids: mode === "teams" ? teamIds : [],
    questions: qz.questions,
  };
  const id = trnState.editing;
  $("#trn-f-save").disabled = true;
  try {
    const r = await apiFetch(`${API_BASE}/api/training/lessons${id ? "/" + encodeURIComponent(id) : ""}`, {
      method: id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(apiErrorText(b, r.status));
    trnState.editing = null;
    msg.textContent = id ? "Ders güncellendi." : "Ders eklendi."; msg.className = "text-xs text-primary";
    await loadTraining();
  } catch (err) { fail(`Kaydedilemedi: ${err.message}`); }
  finally { $("#trn-f-save").disabled = false; }
}

/** Dersin soru-cevap başlığı: POST …/discussion (yoksa oluşturur) → foruma git. shareText verilirse cevap olarak ekler. */
async function openLessonDiscussion(l, btn, shareText = "") {
  const old = btn.innerHTML; btn.disabled = true;
  try {
    const r = await pfApi(`/api/training/lessons/${encodeURIComponent(l.id)}/discussion`, { method: "POST" });
    let reply = null;
    if (shareText) {
      const x = await pfApi(`/api/forum/threads/${r.thread_id}/replies`, { method: "POST", body: JSON.stringify({ body: `**Kazanımlarım:**\n${shareText}` }) });
      reply = x.id;
    }
    fmState.pendingOpen = { id: r.thread_id, reply };
    showView("forum");
  } catch (err) {
    $("#trn-status").textContent = `Hata: ${err.message}`; $("#trn-status").className = "status-line error mt-4";
  } finally { btn.disabled = false; btn.innerHTML = old; }
}

// --- Kazanım notu (kişinin KENDİ notu; PUT /api/training/lessons/{id}/note) ---
const TRN_NOTE_MAX = 4000;
/** Kazanım notu: kaydet düğmesi + karakter sayacı. Dönüş: { save, isDirty, length } (tamamlama koşulu için). */
function bindLessonNote(card, l, onChange = () => {}) {
  const ta = card.querySelector(".trn-note-input"), btn = card.querySelector(".trn-note-save");
  const st = card.querySelector(".trn-note-status");
  const share = card.querySelector(".trn-note-share");
  let saved = l.my_note || "";
  const length = () => ta.value.split(/\s+/).filter(Boolean).join(" ").length;   // sunucu watch.normalized_len ile aynı
  const isDirty = () => ta.value.trim() !== saved;
  share.addEventListener("click", () => {
    if (!saved) return;
    if (confirm("Kazanım notun dersin soru-cevap başlığına cevap olarak eklensin mi? Başlığı ekibindekiler görebilir.")) openLessonDiscussion(l, share, saved);
  });
  ta.addEventListener("input", () => {
    const dirty = isDirty();
    btn.disabled = !dirty;
    if (dirty) { st.textContent = "Kaydedilmemiş değişiklik"; st.className = "trn-note-status text-[11px] text-tertiary"; }
    onChange();
  });
  const save = async () => {
    btn.disabled = true;
    st.textContent = "kaydediliyor…"; st.className = "trn-note-status text-[11px] text-secondary";
    try {
      const r = await apiFetch(`${API_BASE}/api/training/lessons/${encodeURIComponent(l.id)}/note`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note: ta.value }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorText(b, r.status));
      saved = b.note || ""; l.my_note = saved; l.my_note_at = b.updated_at;
      share.disabled = !saved;
      ta.value = saved;
      st.textContent = saved ? `Kaydedildi · ${fmtStamp(b.updated_at)}` : "Not silindi.";
      st.className = "trn-note-status text-[11px] text-primary";
      onChange();
    } catch (err) {
      btn.disabled = false;
      st.textContent = `Hata: ${err.message}`; st.className = "trn-note-status text-[11px] text-error";
      throw err;
    }
  };
  btn.addEventListener("click", () => save().catch(() => {}));
  return { save, isDirty, length };
}

/** Owner/admin: ilerleme verisindeki kazanım notları (ekip filtresi sunucuda, ders filtresi burada). */
function renderTrainingNotes() {
  const pg = trnState.progress;
  const sel = $("#trn-notes-lesson"), list = $("#trn-notes-list");
  const lessons = pg?.lessons || [];
  const prev = sel.value;
  sel.innerHTML = `<option value="">Tüm dersler</option>` + lessons.map(l => `<option value="${esc(l.id)}">${esc(l.title.length > 50 ? l.title.slice(0, 50) + "…" : l.title)}</option>`).join("");
  sel.value = lessons.some(l => String(l.id) === prev) ? prev : "";
  const userOf = new Map((pg?.users || []).map(u => [u.id, u]));
  const lessonOf = new Map(lessons.map(l => [l.id, l]));
  const notes = (pg?.notes || [])
    .filter(n => userOf.has(n.user_id) && lessonOf.has(n.lesson_id) && (!sel.value || String(n.lesson_id) === sel.value))
    .sort((a, b) => b.updated_at - a.updated_at);
  list.innerHTML = notes.length ? "" : `<div class="text-sm text-secondary">Henüz kazanım notu yok.</div>`;
  notes.forEach(n => {
    const u = userOf.get(n.user_id), l = lessonOf.get(n.lesson_id);
    const el = document.createElement("article");
    el.className = "rounded-xl border border-hairline p-4 min-w-0";
    el.innerHTML = `<div class="flex flex-wrap items-baseline justify-between gap-2">
        <div class="min-w-0"><span class="font-medium">${esc(u.name || "(ad girilmemiş)")}</span>
          <span class="text-xs text-secondary"> · ${esc(l.title)}</span></div>
        <span class="text-[11px] text-secondary">${esc(fmtStamp(n.updated_at))}</span></div>
      <p class="trn-note-text text-[13.5px] text-on-surface-variant leading-relaxed mt-2">${esc(n.note)}</p>`;
    list.appendChild(el);
  });
}

// --- Kişi × ders tablosu ---
function renderMatrix() {
  const pg = trnState.progress;
  const table = $("#trn-matrix");
  const tsel = $("#trn-prog-team");
  tsel.innerHTML = `<option value="">Tüm ekipler</option>` + (pg?.teams || []).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  tsel.value = (pg?.teams || []).some(t => String(t.id) === String(trnState.progTeam || "")) ? String(trnState.progTeam) : "";
  if (pg && !pg.users.length && pg.lessons.length) { table.innerHTML = `<tbody><tr><td class="muted !py-6">Bu ekipte kimse yok.</td></tr></tbody>`; return; }
  if (!pg || !pg.lessons.length) { table.innerHTML = `<tbody><tr><td class="muted !py-6">Henüz ders yok.</td></tr></tbody>`; return; }
  const done = new Map(pg.completions.map(c => [`${c.lesson_id}:${c.user_id}`, c.completed_at]));
  const noted = new Set((pg.notes || []).map(n => `${n.lesson_id}:${n.user_id}`));
  const watched = new Map((pg.watch || []).map(w => [`${w.lesson_id}:${w.user_id}`, w.ratio]));
  const quizOf = new Map((pg.quiz || []).map(x => [`${x.lesson_id}:${x.user_id}`, x]));
  const t = todayISO();
  const head = `<thead><tr><th>Kişi</th><th>İlerleme</th>${pg.lessons.map(l => `<th class="lesson" title="${esc(l.title)}">${esc(l.title.length > 40 ? l.title.slice(0, 40) + "…" : l.title)}</th>`).join("")}</tr></thead>`;
  const rows = pg.users.map(u => {
    const assigned = pg.lessons.filter(l => l.assignee_ids.includes(u.id));
    const n = assigned.filter(l => done.has(`${l.id}:${u.id}`)).length;
    const cells = pg.lessons.map(l => {
      if (!l.assignee_ids.includes(u.id)) return `<td><span class="trn-cell na" title="Atanmadı">·</span></td>`;
      const at = done.get(`${l.id}:${u.id}`);
      const note = noted.has(`${l.id}:${u.id}`) ? " has-note" : "", noteTip = note ? " · kazanım notu var" : "";
      const wr = watched.get(`${l.id}:${u.id}`);
      const qz = quizOf.get(`${l.id}:${u.id}`);
      const watchTip = (wr != null ? ` · video %${Math.floor(wr * 100)} izlendi` : "")
        + (l.question_count ? ` · sorular: ${qz ? qz.solved : 0}/${l.question_count} cevaplandı, ilk denemede doğru: ${qz ? qz.first_try : 0}` : "");
      if (at) return `<td><span class="trn-cell done${note}" title="Tamamlandı: ${esc(fmtStamp(at))}${noteTip}${watchTip}">✓</span></td>`;
      const late = l.due_date && l.due_date < t;
      const part = wr ? ` part` : "";
      return `<td><span class="trn-cell ${late ? "late" : "todo"}${note}${part}" title="${late ? "Son tarih geçti" : "Atandı, tamamlanmadı"}${noteTip}${watchTip}">${wr ? `%${Math.floor(wr * 100)}` : "—"}</span></td>`;
    }).join("");
    return `<tr><td><div class="font-medium truncate max-w-[200px]" title="${esc(u.name || "")}">${esc(u.name || "(ad girilmemiş)")}</div><div class="text-[11px] text-secondary truncate max-w-[200px]">${u.title ? `<span class="text-primary">${esc(u.title)}</span> · ` : ""}${esc(ROLE_LABEL[u.role] || u.role)}${u.email ? ` · ${esc(u.email)}` : ""}</div></td>
      <td class="tabular">${n}/${assigned.length}</td>${cells}</tr>`;
  }).join("");
  table.innerHTML = head + `<tbody>${rows}</tbody>`;
}

(function bindTrainingView() {
  $("#trn-form").addEventListener("submit", saveLesson);
  $("#trn-f-quiz-add").addEventListener("click", () => {
    qzSyncFromDom();
    if (trnState.qDraft.length >= QZ_MAX) return;
    trnState.qDraft.push({ id: null, atText: "", text: "", options: ["", ""], correct: -1, explanation: "" });
    qzRender();
    [...document.querySelectorAll("#trn-f-quiz-list .qz-at")].pop()?.focus();
  });
  $("#trn-f-cancel").addEventListener("click", () => { trnState.editing = null; resetLessonForm(); $("#trn-f-msg").textContent = ""; });
  $$('input[name="trn-assign"]').forEach(r => r.addEventListener("change", () => trnShowAssignPick($('input[name="trn-assign"]:checked').value)));
  $("#trn-prog-team").addEventListener("change", (e) => { trnState.progTeam = e.target.value || null; loadTraining(); });
  $("#trn-notes-lesson").addEventListener("change", renderTrainingNotes);
  $("#trn-login").addEventListener("click", () => showLogin("", !authRequiredGlobal));
})();


// ---------------------------------------------------------------------------
// Araştırma Kontrol Listesi
// POST /api/checklists {analysis_key, marketplace} — sunucu keyword_analysis kaydından
// snapshot alır (istemci değer göndermez). Otomatik maddeler sunucuda hesaplanır;
// görünürlük (member yalnızca kendi listeleri) ve kilit (423) sunucuda uygulanır.
// ---------------------------------------------------------------------------
const CK_STAGE_ICON = { market: "trending_up", competition: "shield", defects: "psychology", legal: "gavel", costs: "calculate" };
const ckState = { lists: [], current: null, template: null, tplDraft: null };

function ckAnalysisKey(data) {
  return data.analysis_mode === "asin" && data.asin ? `ASIN:${data.asin}` : data.keyword;
}

/** Ürün Analizi sonucundaki "Kontrol Listesi Başlat" ve Kontrol Listesi sayfasındaki seçici aynı yolu kullanır. */
async function startChecklist(data, btn) {
  return createChecklist(ckAnalysisKey(data), data.marketplace, btn);
}

async function createChecklist(analysisKey, marketplace, btn) {
  if (!currentUser.role) { showLogin("Kontrol listesi için kayıtlı bir hesapla giriş yapın.", !authRequiredGlobal); return; }
  // Aynı ürün için AÇIK bir listen varsa yanlışlıkla ikinci kopyayı açma
  const dup = ckState.lists.find(l => l.is_mine && l.status === "open" && l.analysis_key === analysisKey && l.marketplace === marketplace);
  if (dup && !confirm(`"${dup.title || analysisKey}" için zaten açık bir listen var. Yine de yeni bir liste oluşturulsun mu?`)) return;
  const original = btn.innerHTML; btn.disabled = true; btn.textContent = "oluşturuluyor…";
  try {
    const r = await apiFetch(`${API_BASE}/api/checklists`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysis_key: analysisKey, marketplace }),
    });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(apiErrorText(b, r.status));
    ckState.current = b;
    $("#ck-new").style.display = "none";
    showView("checklists");
  } catch (err) {
    alert(`Kontrol listesi oluşturulamadı: ${err.message}`);
  } finally { btn.disabled = false; btn.innerHTML = original; }
}

// ---- Yeni liste seçici: kullanıcının kendi analiz geçmişi (GET /api/recent; MCP çağrısı yok) ----
const ckNew = { rows: [] };

async function openNewChecklistPicker() {
  const box = $("#ck-new");
  box.style.display = "";
  const list = $("#ck-new-list");
  list.innerHTML = `<div class="text-xs text-secondary">yükleniyor…</div>`;
  try {
    const recent = await ckApi("/api/recent?limit=200");
    const seen = new Set();
    // (anahtar, pazar) başına en son analiz — liste zaten yeniden eskiye sıralı
    ckNew.rows = (Array.isArray(recent) ? recent : []).filter(r => {
      const k = `${r.keyword}\u0000${r.marketplace}`;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    renderNewChecklistPicker();
    $("#ck-new-q").focus();
  } catch (err) {
    list.innerHTML = `<div class="text-xs text-error">Analiz geçmişi yüklenemedi: ${esc(err.message)}</div>`;
  }
}

function renderNewChecklistPicker() {
  const q = $("#ck-new-q").value.trim().toLocaleLowerCase("tr");
  const rows = ckNew.rows.filter(r => !q || String(r.keyword).toLocaleLowerCase("tr").includes(q)).slice(0, 50);
  const list = $("#ck-new-list");
  if (!ckNew.rows.length) {
    list.innerHTML = `<div class="text-sm text-secondary">Henüz analiz ettiğin bir ürün yok. "Yeni ürün analiz et" ile başla; analiz bitince burada görünür.</div>`;
    return;
  }
  list.innerHTML = rows.length ? "" : `<div class="text-sm text-secondary">Aramayla eşleşen analiz yok.</div>`;
  rows.forEach(r => {
    const isAsin = String(r.keyword).startsWith("ASIN:");
    const label = isAsin ? String(r.keyword).slice(5) : r.keyword;
    const mine = ckState.lists.filter(l => l.is_mine && l.analysis_key === r.keyword && l.marketplace === r.marketplace);
    const vChip = r.verdict ? `<span class="chip ${DECISION_CHIP[r.verdict] || "na"}">${esc(r.verdict)}</span>` : "";
    const row = document.createElement("div");
    row.className = "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline px-3 py-2";
    row.innerHTML = `
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-1.5"><span class="font-semibold text-sm break-words">${esc(label)}</span>${isAsin ? '<span class="chip na">ASIN</span>' : ""}<span class="chip na">${esc(r.marketplace)}</span>${vChip}</div>
        <div class="text-[11px] text-secondary mt-0.5">Son analiz ${esc(fmtStamp(r.fetched_at))}${mine.length ? ` · bu ürün için ${mine.length} listen var` : ""}</div>
      </div>
      <div class="flex gap-2 shrink-0">
        ${mine.length ? '<button type="button" class="ck-new-goto btn btn-outline btn-sm"><span class="material-symbols-outlined">visibility</span>Listeyi aç</button>' : ""}
        <button type="button" class="ck-new-create btn btn-primary btn-sm"><span class="material-symbols-outlined">checklist</span>Liste oluştur</button>
      </div>`;
    row.querySelector(".ck-new-create").addEventListener("click", (e) => createChecklist(r.keyword, r.marketplace, e.currentTarget));
    row.querySelector(".ck-new-goto")?.addEventListener("click", async () => {
      try {
        ckState.current = await ckApi(`/api/checklists/${encodeURIComponent(mine[0].id)}`);
        $("#ck-new").style.display = "none";
        renderChecklistList(); renderChecklistDetail();
      } catch (err) { ckSetStatus(`Hata: ${err.message}`, "error"); }
    });
    list.appendChild(row);
  });
}

async function ckApi(url, opts = {}) {
  const r = await apiFetch(`${API_BASE}${url}`, { headers: { "Content-Type": "application/json" }, ...opts });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(apiErrorText(b, r.status)); e.status = r.status; throw e; }
  return b;
}

function ckSetStatus(text, cls = "") { const el = $("#ck-status"); el.textContent = text; el.className = `status-line mt-4 ${cls}`.trim(); }

async function loadChecklists() {
  const guest = !currentUser.role;
  $("#ck-guest").style.display = guest ? "block" : "none";
  $("#ck-body").style.display = guest ? "none" : "grid";
  $("#ck-tpl-open").style.display = currentUser.role === "owner" ? "" : "none";
  if (guest) { $("#ck-tpl").style.display = "none"; ckSetStatus(""); return; }
  ckSetStatus("yükleniyor…", "loading");
  try {
    const b = await ckApi("/api/checklists");
    ckState.lists = b.checklists || [];
    const wanted = ckState.current?.id ?? ckState.lists[0]?.id;
    if (wanted != null && (!ckState.current || ckState.current.id !== wanted || !ckState.current.items)) {
      ckState.current = await ckApi(`/api/checklists/${encodeURIComponent(wanted)}`);
    } else if (wanted == null) ckState.current = null;
    renderChecklistList(); renderChecklistDetail(); ckSetStatus("");
  } catch (err) { ckSetStatus(`Hata: ${err.message}`, "error"); }
}

function ckProgressBar(p) {
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  return { pct, html: `<div class="crit-track !mt-2"><div class="crit-fill" style="width:${pct}%"></div></div>` };
}

function renderChecklistList() {
  const box = $("#ck-list");
  $("#ck-list-count").textContent = ckState.lists.length ? `${ckState.lists.length} liste` : "";
  box.innerHTML = ckState.lists.length ? "" : `<div class="card card-pad text-sm text-secondary w-full">Henüz liste yok. Yukarıdaki <b>Yeni Ürün Listesi</b> ile daha önce analiz ettiğin bir ürünü seç ya da Ürün Analizi sonucundaki <b>Kontrol Listesi Başlat</b> butonunu kullan.</div>`;
  ckState.lists.forEach(l => {
    const pb = ckProgressBar(l.progress);
    const b = document.createElement("button");
    b.type = "button";
    b.className = `card ck-card p-4 ${ckState.current?.id === l.id ? "active" : ""}`;
    b.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <div class="font-semibold text-sm leading-snug break-words min-w-0">${esc(l.title || l.analysis_key)}</div>
        <span class="flex gap-1 shrink-0">${l.status === "locked" && l.overridden_count ? '<span class="chip warn" title="Geçmeyen/verisi olmayan otomatik madde gerekçeyle geçildi">gerekçeli</span>' : ""}${l.status === "locked" ? '<span class="chip ok">Kilitli</span>' : '<span class="chip na">Açık</span>'}</span>
      </div>
      <div class="text-[11px] text-secondary mt-1 truncate">${esc(l.marketplace)} · analiz ${esc(fmtStamp(l.analysis_fetched_at))}${l.is_mine ? "" : ` · ${esc(l.owner_name || "—")}`}</div>
      <div class="flex items-center justify-between text-xs mt-2"><span class="tabular font-medium">${l.progress.done}/${l.progress.total} · %${pb.pct}</span>
        ${l.progress.critical_open ? `<span class="chip bad">${l.progress.critical_open} kritik</span>` : ""}</div>${pb.html}`;
    b.addEventListener("click", async () => {
      try { ckState.current = await ckApi(`/api/checklists/${encodeURIComponent(l.id)}`); renderChecklistList(); renderChecklistDetail(); }
      catch (err) { ckSetStatus(`Hata: ${err.message}`, "error"); }
    });
    box.appendChild(b);
  });
}

/** Mutasyon sonrası sunucunun döndürdüğü güncel listeyi uygula (423 = kilitlendi -> yeniden yükle) */
async function ckMutate(url, opts) {
  try {
    ckState.current = await ckApi(url, opts);
    const i = ckState.lists.findIndex(x => x.id === ckState.current.id);
    if (i >= 0) ckState.lists[i] = { ...ckState.lists[i], ...ckState.current };
    renderChecklistList(); renderChecklistDetail(); ckSetStatus("");
  } catch (err) {
    ckSetStatus(`Hata: ${err.message}`, "error");
    if (err.status === 423 || err.status === 404) loadChecklists();
  }
}

function renderChecklistDetail() {
  const box = $("#ck-detail");
  const c = ckState.current;
  if (!c || !c.items) { box.innerHTML = ""; return; }
  const pb = ckProgressBar(c.progress);
  const snap = c.snapshot || {};
  const locked = c.status === "locked";
  const staff = isStaff();
  const remaining = c.progress.total - c.progress.done;
  const reasonBox = (cls, ph) => `<textarea class="field ${cls} w-full !h-auto min-h-[76px] py-2 mt-2" maxlength="1000" rows="3" placeholder="${ph}"></textarea>
      <div class="ck-reason-msg text-xs text-error mt-1"></div>`;
  let approval;
  if (locked) {
    approval = `<div class="flex items-center gap-2 text-sm"><span class="material-symbols-outlined text-primary">lock</span><span>Onaylandı ve kilitlendi</span></div>
      <div class="text-xs text-secondary mt-1">${esc(c.locked_by || "—")} · ${esc(fmtStamp(c.locked_at))}</div>
      ${c.overridden_count ? `<div class="mt-3"><span class="chip warn">${c.overridden_count} otomatik madde gerekçeyle geçildi</span></div>` : ""}
      ${c.approval_reason ? `<div class="text-xs mt-2"><span class="text-secondary">Onay gerekçesi:</span> <span class="italic break-words">"${esc(c.approval_reason)}"</span></div>` : ""}`;
    if (c.can_unlock) approval += `<div class="border-t border-outline-variant/40 mt-4 pt-3">
      <div class="text-xs font-semibold">Kilidi aç (yalnızca owner)</div>
      ${reasonBox("ck-unlock-reason", "Kilidi neden açıyorsun? (zorunlu)")}
      <button type="button" class="ck-unlock btn btn-outline w-full mt-1"><span class="material-symbols-outlined">lock_open</span>Kilidi Aç</button></div>`;
  } else if (c.can_lock) {
    approval = c.needs_reason ? `<div class="text-xs text-on-surface-variant">Şu otomatik maddeler geçmedi ya da verisi yok. Onaylamak için <b>gerekçe zorunlu</b>; bu maddeler "gerekçeyle geçildi" olarak işaretlenir:</div>
      <ul class="text-xs mt-2 flex flex-col gap-1">${c.auto_unpassed.map(a => `<li class="flex flex-wrap gap-1.5 items-center"><span class="ck-badge ${esc(a.status)}">${esc(a.display)}</span><span class="break-words min-w-0">${esc(a.text)}</span></li>`).join("")}</ul>
      ${reasonBox("ck-lock-reason", "Onay gerekçesi (zorunlu)")}` : "";
    approval += `<button type="button" class="ck-lock btn btn-primary w-full ${c.needs_reason ? "mt-1" : ""}"><span class="material-symbols-outlined">lock</span>${c.needs_reason ? "Gerekçeyle Onayla &amp; Kilitle" : "Onayla &amp; Kilitle"}</button>
      <div class="text-xs text-secondary mt-2">Kilitlendikten sonra liste değiştirilemez; kilidi yalnızca owner gerekçeyle açabilir.</div>`;
  } else {
    const mo = c.progress.manual_open;
    approval = `<button type="button" class="btn btn-primary w-full" disabled><span class="material-symbols-outlined">lock</span>Onayla &amp; Kilitle</button>
      <div class="text-xs text-secondary mt-2">${!staff ? "Onay owner veya admin tarafından verilir." : ""}${mo ? ` ${mo} manuel madde tamamlanmadı.` : ""}</div>`;
  }
  const evLabel = { lock: ["lock", "Onaylandı & kilitlendi"], unlock: ["lock_open", "Kilit açıldı"] };
  const eventsHtml = (c.events || []).length ? `<div class="card card-pad"><h4 class="font-display font-semibold mb-3">Onay geçmişi</h4>
      <ol class="flex flex-col gap-3">${c.events.slice().reverse().map(e => {
        const [ico, label] = evLabel[e.kind] || ["history", e.kind];
        return `<li class="text-xs"><div class="flex items-center gap-1.5 font-semibold"><span class="material-symbols-outlined !text-[16px] ${e.kind === "unlock" ? "text-tertiary" : "text-primary"}">${ico}</span>${esc(label)}</div>
          <div class="text-secondary mt-0.5 break-words">${esc(e.by || "—")} · ${esc(fmtStamp(e.at))}</div>
          ${e.reason ? `<div class="italic mt-0.5 break-words">"${esc(e.reason)}"</div>` : ""}
          ${(e.overridden || []).length ? `<div class="text-secondary mt-0.5 break-words">Gerekçeyle geçilen: ${e.overridden.map(o => esc(o.text)).join("; ")}</div>` : ""}</li>`;
      }).join("")}</ol></div>` : "";

  const stagesHtml = (c.stages || []).map((st, si) => {
    const items = c.items.filter(i => i.stage_key === st.key);
    const done = items.filter(i => i.checked).length;
    const rows = items.map(it => ckItemHtml(it, c)).join("");
    return `<section class="card card-pad ck-stage ${st.critical ? "critical" : ""}">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="flex gap-3 min-w-0">
          <span class="w-9 h-9 shrink-0 rounded-lg ${st.critical ? "bg-error-container text-error" : "bg-surface-container-low text-primary"} grid place-items-center font-display font-semibold text-sm">${String(si + 1).padStart(2, "0")}</span>
          <div class="min-w-0"><h4 class="font-display font-semibold text-[16px] leading-snug break-words">${esc(st.title)}</h4>
            <p class="text-xs ${st.critical ? "text-error" : "text-secondary"} mt-0.5 break-words">${st.critical ? "Kritik aşama · " : ""}${esc(st.subtitle || "")}</p></div>
        </div>
        <span class="chip ${done === items.length && items.length ? "ok" : st.critical && done < items.length ? "bad" : "na"} shrink-0">${done} / ${items.length} tamamlandı</span>
      </div>
      <div class="flex flex-col gap-2 mt-4">${rows || '<div class="text-xs text-secondary">Bu aşamada madde yok.</div>'}</div>
    </section>`;
  }).join("");

  box.innerHTML = `
    <div class="card card-pad">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="eyebrow">Aktif odak</div>
          <h2 class="font-display text-xl font-semibold mt-1 break-words">${esc(c.title || c.analysis_key)}</h2>
          <div class="flex flex-wrap gap-1.5 mt-2"><span class="chip mono">${esc(c.analysis_key)}</span><span class="chip na">${esc(c.marketplace)}</span>
            ${locked ? '<span class="chip ok">Kilitli</span>' : '<span class="chip na">Açık</span>'}${c.is_mine ? "" : `<span class="chip warn">${esc(c.owner_name || "—")}</span>`}</div>
          <div class="ck-snap mt-3 inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-surface-container-low px-3 py-2 text-xs">
            <span class="material-symbols-outlined !text-[16px] text-primary" aria-hidden="true">event</span>
            <span class="font-semibold">Snapshot: analiz tarihi ${esc(fmtStamp(snap.fetched_at))}</span>
            ${snap.fetched_at ? `<span class="text-secondary">(${esc(fmtAgo(snap.fetched_at))})</span>` : ""}</div>
          <div class="text-xs text-secondary mt-2">Liste oluşturma: ${esc(fmtStamp(c.created_at))}${snap.category ? ` · ${esc(snap.category)}` : ""} · değerler bu analiz anından kopyalandı, sonradan değişmez.</div>
        </div>
        ${c.can_delete ? '<button type="button" class="ck-delete btn btn-danger shrink-0"><span class="material-symbols-outlined">delete</span>Listeyi sil</button>' : ""}
      </div>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
      <div class="card p-5"><div class="eyebrow">Protokol ilerlemesi</div>
        <div class="mt-2 flex items-baseline gap-2"><span class="font-display text-[34px] font-medium tracking-tight tabular">%${pb.pct}</span>
          <span class="text-sm text-secondary tabular">${c.progress.done} / ${c.progress.total} doğrulandı · ${remaining} kalan</span></div>${pb.html}</div>
      <div class="card p-5 ${c.progress.critical_open ? "!bg-error-container/40" : ""}"><div class="eyebrow">Risk durumu</div>
        <div class="mt-2 font-display text-xl font-semibold ${c.progress.critical_open ? "text-error" : "text-primary"}">${c.progress.critical_open ? `${c.progress.critical_open} kritik kontrol açık` : "Kritik açık madde yok"}</div>
        <div class="text-xs text-secondary mt-1">Patent, marka &amp; hukuk aşamasındaki tamamlanmamış maddeler kritik sayılır.</div></div>
    </div>
    <div class="grid grid-cols-1 2xl:grid-cols-[minmax(0,1fr)_280px] gap-4 mt-4">
      <div class="flex flex-col gap-4 min-w-0">${stagesHtml}</div>
      <div class="flex flex-col gap-4 min-w-0">
        <div class="card card-pad"><h4 class="font-display font-semibold">Özel Kontrol Maddesi Ekle</h4>
          <p class="text-xs text-secondary mt-1">Bu ürüne özgü bir kontrol adımı ekle.</p>
          <form class="ck-add flex flex-col gap-2 mt-3">
            <input type="text" class="field ck-add-text" maxlength="300" placeholder="örn. FCC belgesi kontrolü" ${c.can_edit ? "" : "disabled"}>
            <select class="field ck-add-stage" ${c.can_edit ? "" : "disabled"}>${(c.stages || []).map((st, i) => `<option value="${esc(st.key)}">Aşama ${String(i + 1).padStart(2, "0")}: ${esc(st.title)}</option>`).join("")}</select>
            <button type="submit" class="btn btn-outline" ${c.can_edit ? "" : "disabled"}><span class="material-symbols-outlined">add_task</span>Ekle</button>
            <span class="ck-add-msg text-xs text-error"></span>
          </form></div>
        <div class="card card-pad"><h4 class="font-display font-semibold mb-3">Onay</h4>${approval}</div>
        ${eventsHtml}
      </div>
    </div>`;

  // --- olaylar ---
  box.querySelectorAll(".ck-item[data-id]").forEach(row => {
    const id = Number(row.dataset.id);
    const it = c.items.find(x => x.id === id);
    const cb = row.querySelector("input[type=checkbox]");
    const note = row.querySelector(".ck-note");
    if (cb) cb.addEventListener("change", () => ckMutate(`/api/checklists/${c.id}/items/${id}`, { method: "POST", body: JSON.stringify({ checked: cb.checked, note: note ? note.value : it.note }) }));
    const save = row.querySelector(".ck-note-save");
    if (save) save.addEventListener("click", () => ckMutate(`/api/checklists/${c.id}/items/${id}`, { method: "POST", body: JSON.stringify({ checked: it.checked, note: note.value }) }));
    const del = row.querySelector(".ck-del");
    if (del) del.addEventListener("click", () => { if (confirm("Bu özel madde silinsin mi?")) ckMutate(`/api/checklists/${c.id}/items/${id}`, { method: "DELETE" }); });
  });
  const form = box.querySelector(".ck-add");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = form.querySelector(".ck-add-text").value.trim();
    if (!text) { form.querySelector(".ck-add-msg").textContent = "Madde metni gerekli."; return; }
    ckMutate(`/api/checklists/${c.id}/items`, { method: "POST", body: JSON.stringify({ stage_key: form.querySelector(".ck-add-stage").value, text }) });
  });
  // Gerekçe istemci tarafında da kontrol edilir; asıl kural sunucuda (422)
  const readReason = (sel) => {
    const ta = box.querySelector(sel);
    if (!ta) return "";
    const v = ta.value.trim();
    const msg = ta.parentElement.querySelector(".ck-reason-msg");
    if (v.length < 5) { if (msg) msg.textContent = "Gerekçe zorunlu (en az 5 karakter)."; ta.focus(); return null; }
    if (msg) msg.textContent = "";
    return v;
  };
  box.querySelector(".ck-lock")?.addEventListener("click", () => {
    const reason = c.needs_reason ? readReason(".ck-lock-reason") : "";
    if (reason === null) return;
    if (confirm("Liste onaylanıp kilitlensin mi? Kilitlendikten sonra değiştirilemez.")) {
      ckMutate(`/api/checklists/${c.id}/lock`, { method: "POST", body: JSON.stringify(reason ? { reason } : {}) });
    }
  });
  box.querySelector(".ck-unlock")?.addEventListener("click", () => {
    const reason = readReason(".ck-unlock-reason");
    if (reason === null) return;
    if (confirm("Kilit açılsın mı? Liste yeniden düzenlenebilir olur; gerekçeyle geçilen maddeler sıfırlanır.")) {
      ckMutate(`/api/checklists/${c.id}/unlock`, { method: "POST", body: JSON.stringify({ reason }) });
    }
  });
  box.querySelector(".ck-delete")?.addEventListener("click", async () => {
    if (!confirm("Bu kontrol listesi silinsin mi?")) return;
    try { await ckApi(`/api/checklists/${c.id}`, { method: "DELETE" }); ckState.current = null; loadChecklists(); }
    catch (err) { ckSetStatus(`Hata: ${err.message}`, "error"); if (err.status === 423) loadChecklists(); }
  });
}

function ckItemHtml(it, c) {
  if (it.kind === "auto") {
    const ico = { pass: ["check_circle", "text-primary"], fail: ["cancel", "text-error"], no_data: ["help", "text-outline"] }[it.auto_status] || ["help", "text-outline"];
    const ov = it.auto_override;
    return `<div class="ck-item ${it.auto_status === "pass" ? "done" : ov ? "override" : it.auto_status === "fail" ? "fail" : ""}" title="Analiz verisinden otomatik değerlendirildi; elle işaretlenemez">
      <span class="material-symbols-outlined ck-auto-ico ${ico[1]}" aria-hidden="true">${ico[0]}</span>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2"><span class="ck-text text-[13.5px] font-medium">${esc(it.text)}</span><span class="chip na !text-[10px]">otomatik</span>${ov ? '<span class="chip warn !text-[10px]">gerekçeyle geçildi</span>' : ""}</div>
        <div class="flex flex-wrap items-center gap-2 mt-1.5"><span class="ck-badge ${esc(it.auto_status)}">${esc(it.auto_display)}</span>
          <span class="text-[11px] text-secondary">${ov ? "Onayda gerekçeyle geçildi (bkz. onay gerekçesi)" : it.auto_status === "no_data" ? "Analizde bu değer yok — geçti sayılmaz" : it.auto_status === "pass" ? "Eşik sağlandı" : "Eşik sağlanmadı"}</span></div>
      </div></div>`;
  }
  const edit = c.can_edit;
  return `<div class="ck-item ${it.checked ? "done" : ""}" data-id="${it.id}">
    <input type="checkbox" ${it.checked ? "checked" : ""} ${edit ? "" : "disabled"} aria-label="Tamamlandı olarak işaretle">
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-2"><span class="ck-text text-[13.5px] ${it.checked ? "text-secondary" : "font-medium"}">${esc(it.text)}</span>
        ${it.kind === "custom" ? '<span class="chip warn !text-[10px]">özel</span>' : ""}</div>
      ${it.checked ? `<div class="text-[11px] text-primary mt-1">✓ ${esc(it.checked_by || "—")} · ${esc(fmtStamp(it.checked_at))}</div>` : ""}
      ${edit ? `<div class="flex gap-2 mt-2"><input type="text" class="field ck-note flex-1 min-w-0" maxlength="1000" placeholder="not (opsiyonel)" value="${esc(it.note || "")}">
          <button type="button" class="ck-note-save btn btn-outline btn-sm !h-[30px]">Notu kaydet</button></div>`
        : it.note ? `<div class="text-xs text-on-surface-variant italic mt-1 break-words">"${esc(it.note)}"</div>` : ""}
    </div>
    ${edit && it.kind === "custom" ? '<button type="button" class="ck-del icon-btn !text-error shrink-0" title="Özel maddeyi sil" aria-label="Özel maddeyi sil"><span class="material-symbols-outlined">delete</span></button>' : ""}
  </div>`;
}

// --- Şablon editörü (yalnızca owner; sunucu PUT'ta require_owner) ---
const CK_TH_LABEL = {
  searches_min: ["Ana keyword arama >", ""], top10_revenue_min: ["İlk 10 ciro > ($)", ""], reviews_max: ["Ort. yorum <", ""],
  new_brands_min: ["Yeni marka ≥", ""], top3_share_max: ["İlk 3 pay < (%)", "pct"], price_min: ["Fiyat min ($)", ""], price_max: ["Fiyat max ($)", ""],
};

async function openTemplateEditor() {
  try {
    const b = await ckApi("/api/checklists/template");
    ckState.template = b;
    ckState.tplDraft = JSON.parse(JSON.stringify(b.template));
    renderTemplateEditor();
    $("#ck-tpl").style.display = "block";
    $("#ck-tpl").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) { ckSetStatus(`Hata: ${err.message}`, "error"); }
}

function renderTemplateEditor() {
  const t = ckState.tplDraft, meta = ckState.template;
  $("#ck-tpl-meta").textContent = meta.is_default ? "Varsayılan şablon" : `Son değişiklik: ${meta.updated_by || ""} · ${fmtStamp(meta.updated_at)}`;
  $("#ck-tpl-th").innerHTML = Object.entries(CK_TH_LABEL).map(([k, [label, unit]]) => {
    const lim = meta.threshold_limits[k];
    const v = unit === "pct" ? +(t.thresholds[k] * 100).toFixed(2) : t.thresholds[k];
    return `<label class="flex flex-col gap-1.5"><span class="eyebrow">${esc(label)}</span>
      <input type="number" class="field ck-th" data-k="${k}" data-unit="${unit}" step="${lim.integer ? 1 : "any"}" min="${unit === "pct" ? 0 : lim.min}" max="${unit === "pct" ? 100 : lim.max}" value="${esc(v)}"></label>`;
  }).join("");
  $("#ck-tpl-stages").innerHTML = t.stages.map((st, si) => `
    <div class="rounded-xl border border-hairline p-4 ${st.critical ? "ck-stage critical" : ""}" data-si="${si}">
      <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
        <label class="flex flex-col gap-1"><span class="eyebrow">Aşama ${si + 1} başlığı${st.critical ? " · kritik" : ""}</span><input type="text" class="field ck-st-title" maxlength="120" value="${esc(st.title)}"></label>
        <label class="flex flex-col gap-1"><span class="eyebrow">Alt başlık</span><input type="text" class="field ck-st-sub" maxlength="300" value="${esc(st.subtitle || "")}"></label>
      </div>
      <div class="flex flex-col gap-2 mt-3">
        ${st.items.map((it, ii) => it.auto
          ? `<div class="flex items-center gap-2 text-[13px] text-secondary"><span class="chip na !text-[10px]">otomatik</span><span class="break-words">${esc(it.text || "")}</span></div>`
          : `<div class="flex gap-2"><input type="text" class="field ck-it flex-1 min-w-0" data-ii="${ii}" maxlength="300" value="${esc(it.text)}">
              <button type="button" class="icon-btn !text-error ck-it-del shrink-0" data-ii="${ii}" title="Maddeyi sil" aria-label="Maddeyi sil"><span class="material-symbols-outlined">delete</span></button></div>`).join("")}
        <button type="button" class="btn btn-outline btn-sm self-start ck-it-add"><span class="material-symbols-outlined">add</span>Manuel madde ekle</button>
      </div>
    </div>`).join("");
  // Taslağa geri yaz (yeniden render öncesi değerleri korumak için)
  const sync = () => {
    $$("#ck-tpl-th .ck-th").forEach(i => { const n = Number(i.value); t.thresholds[i.dataset.k] = i.dataset.unit === "pct" ? n / 100 : n; });
    $$("#ck-tpl-stages [data-si]").forEach(box => {
      const st = t.stages[Number(box.dataset.si)];
      st.title = box.querySelector(".ck-st-title").value; st.subtitle = box.querySelector(".ck-st-sub").value;
      box.querySelectorAll(".ck-it").forEach(i => { st.items[Number(i.dataset.ii)].text = i.value; });
    });
  };
  ckState.tplSync = sync;
  $$("#ck-tpl-stages [data-si]").forEach(box => {
    const st = t.stages[Number(box.dataset.si)];
    box.querySelector(".ck-it-add").addEventListener("click", () => { sync(); st.items.push({ text: "" }); renderTemplateEditor(); });
    box.querySelectorAll(".ck-it-del").forEach(b => b.addEventListener("click", () => { sync(); st.items.splice(Number(b.dataset.ii), 1); renderTemplateEditor(); }));
  });
}

(function bindChecklistView() {
  $("#ck-tpl-open").addEventListener("click", openTemplateEditor);
  $("#ck-new-open").addEventListener("click", () => {
    if (!currentUser.role) { showLogin("Kontrol listesi için kayıtlı bir hesapla giriş yapın.", !authRequiredGlobal); return; }
    openNewChecklistPicker();
  });
  $("#ck-new-close").addEventListener("click", () => { $("#ck-new").style.display = "none"; });
  $("#ck-new-q").addEventListener("input", renderNewChecklistPicker);
  $("#ck-tpl-close").addEventListener("click", () => { $("#ck-tpl").style.display = "none"; $("#ck-tpl-msg").textContent = ""; });
  $("#ck-tpl-save").addEventListener("click", async () => {
    const msg = $("#ck-tpl-msg");
    ckState.tplSync();
    const t = ckState.tplDraft;
    if (t.stages.some(st => st.items.some(it => !it.auto && !String(it.text || "").trim()))) { msg.textContent = "Boş madde metni var."; msg.className = "text-xs text-error"; return; }
    try {
      const b = await ckApi("/api/checklists/template", { method: "PUT", body: JSON.stringify({ template: t }) });
      ckState.template = b; ckState.tplDraft = JSON.parse(JSON.stringify(b.template)); renderTemplateEditor();
      msg.textContent = "Şablon kaydedildi — yeni listelere uygulanacak."; msg.className = "text-xs text-primary";
    } catch (err) { msg.textContent = `Kaydedilemedi: ${err.message}`; msg.className = "text-xs text-error"; }
  });
  $("#ck-tpl-reset").addEventListener("click", async () => {
    if (!confirm("Şablon varsayılana dönsün mü? (Mevcut listeler etkilenmez)")) return;
    const msg = $("#ck-tpl-msg");
    try {
      const b = await ckApi("/api/checklists/template/reset", { method: "POST" });
      ckState.template = b; ckState.tplDraft = JSON.parse(JSON.stringify(b.template)); renderTemplateEditor();
      msg.textContent = "Varsayılan şablona dönüldü."; msg.className = "text-xs text-primary";
    } catch (err) { msg.textContent = `Hata: ${err.message}`; msg.className = "text-xs text-error"; }
  });
})();

// ===========================================================================
// LANSMAN RAPORU — hesaplama SUNUCUDA (api/launch_report.py); burada yalnızca form.
// MCP çağrısı yok. Rapor HTML olarak döner, Blob URL ile yeni sekmede açılır.
// ===========================================================================
const LR_MAX_VARS = 4;
const lrVal = (id) => { const v = $(`#${id}`).value.trim(); return v === "" ? null : Number(v); };

function lrVarRow(v = {}) {
  const row = document.createElement("div");
  row.className = "lr-var rounded-xl border border-hairline p-3";
  const f = (cls, label, attrs, val) => `<label class="block min-w-0"><span class="text-[11px] font-medium text-on-surface-variant">${label}</span>
    <input class="field w-full mt-1 ${cls}" ${attrs} value="${val == null ? "" : esc(val)}"></label>`;
  row.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
      <label class="flex items-center gap-2 text-sm font-medium"><input type="radio" name="lr-ads" class="lr-ads"> Reklam &amp; Vine bu varyasyonda</label>
      <button type="button" class="lr-var-del icon-btn !text-error" title="Varyasyonu kaldır" aria-label="Varyasyonu kaldır"><span class="material-symbols-outlined">delete</span></button>
    </div>
    <div class="grid grid-cols-2 md:grid-cols-6 gap-3">
      <div class="col-span-2 md:col-span-1">${f("lr-v-name", "İsim", 'type="text" maxlength="80" placeholder="örn. Tekli"', v.name)}</div>
      ${f("lr-v-price", "Satış fiyatı ($)", 'type="number" min="0" step="0.01"', v.price)}
      ${f("lr-v-cogs", "COGS ($)", 'type="number" min="0" step="0.01"', v.cogs)}
      ${f("lr-v-fba", "FBA ücreti ($)", 'type="number" min="0" step="0.01"', v.fba)}
      ${f("lr-v-units", "Sevkiyat adedi", 'type="number" min="0" step="1"', v.units)}
      ${f("lr-v-share", "Sepet ağırlığı (%)", 'type="number" min="0" max="100" step="1" placeholder="otomatik"', v.share)}
    </div>`;
  row.querySelector(".lr-var-del").addEventListener("click", () => { row.remove(); lrSyncVars(); });
  return row;
}

function lrSyncVars() {
  const rows = $$("#lr-vars .lr-var");
  rows.forEach(r => { r.querySelector(".lr-var-del").style.visibility = rows.length > 1 ? "visible" : "hidden"; });
  if (rows.length && !rows.some(r => r.querySelector(".lr-ads").checked)) rows[0].querySelector(".lr-ads").checked = true;
  $("#lr-var-add").disabled = rows.length >= LR_MAX_VARS;
}

function lrEnsureVars() {
  if (!$$("#lr-vars .lr-var").length) { $("#lr-vars").appendChild(lrVarRow()); lrSyncVars(); }
}

/** Ürün Analizi'nden: ana keyword (exact satır) verisi + pazar iade oranı önceden dolar; hepsi düzenlenebilir. */
function openLaunchReport(data) {
  showView("launch");
  const isAsin = data.analysis_mode === "asin";
  const main = isAsin ? null : (data.keyword_rows || []).find(r => (r.keyword || "").toLowerCase() === (data.keyword || "").toLowerCase());
  const set = (id, v) => { if (v != null && v !== "" && Number.isFinite(Number(v))) $(`#${id}`).value = v; };
  if (!isAsin) $("#lr-keyword").value = data.keyword || "";
  if (main) {
    set("lr-kw-purch", main.purchases); set("lr-kw-clicks", main.clicks);
    set("lr-kw-bid", main.bid != null ? Number(main.bid).toFixed(2) : null);
    set("lr-kw-price", main.avgPrice != null ? Number(main.avgPrice).toFixed(2) : null);
  }
  if (data.market_return_rate != null) set("lr-return", (data.market_return_rate * 100).toFixed(2));
  const src = [];
  if (main) src.push(`"${data.keyword}" keyword verisi (aylık)`);
  if (data.market_return_rate != null) src.push("iade oranı: pazar ortalaması");
  const note = $("#lr-prefill");
  note.textContent = src.length ? `✓ Ürün Analizi'nden dolduruldu — ${src.join(" · ")}. Tüm alanlar düzenlenebilir.`
    : "Ürün Analizi'nde ana keyword satırı bulunamadı — keyword verisini elle girin.";
  note.className = "status-line mt-4";
}

function lrPayload() {
  const vars = $$("#lr-vars .lr-var").map(r => {
    const g = (c) => r.querySelector(c).value.trim();
    const num = (c) => g(c) === "" ? null : Number(g(c));
    return { name: g(".lr-v-name"), price: num(".lr-v-price"), cogs: num(".lr-v-cogs"), fba: num(".lr-v-fba"),
             units: num(".lr-v-units"), share: num(".lr-v-share"), _ads: r.querySelector(".lr-ads").checked };
  });
  const budget = document.querySelector('input[name="lr-budget"]:checked').value;
  const ccmode = document.querySelector('input[name="lr-ccmode"]:checked').value;
  const p = {
    product_name: $("#lr-product").value.trim(), main_keyword: $("#lr-keyword").value.trim(),
    variations: vars.map(({ _ads, ...v }) => v), ads_index: Math.max(0, vars.findIndex(v => v._ads)),
    referral_pct: lrVal("lr-referral"), return_pct: lrVal("lr-return"), vine_fee: lrVal("lr-vine-fee"),
    budget_mode: budget, target_acos_pct: budget === "acos" ? lrVal("lr-acos") : null, daily_budget: budget === "daily" ? lrVal("lr-daily") : null,
    us_vine_units: lrVal("lr-us-vine"),
    second_vine: $("#lr-sv-on").checked ? { name: $("#lr-sv-name").value.trim() || "Kanada (CA)", total: lrVal("lr-sv-total"),
      enrolled: lrVal("lr-sv-enrolled"), from_main_batch: $("#lr-sv-src").value === "main" } : null,
    cc_pct: lrVal("lr-cc"), cc_mode: ccmode, cc_low: lrVal("lr-cc-low"), cc_mid: lrVal("lr-cc-mid"),
    cc_expected: ccmode === "expected" ? lrVal("lr-cc-exp") : null, campaign_days: lrVal("lr-days"),
    keyword: { monthly_purchases: lrVal("lr-kw-purch"), monthly_clicks: lrVal("lr-kw-clicks"), bid: lrVal("lr-kw-bid"), market_avg_price: lrVal("lr-kw-price") },
  };
  // Boş bırakılan varsayılanlı alanları sunucu varsayılanına bırak
  for (const k of ["referral_pct", "return_pct", "vine_fee", "cc_pct", "cc_low", "cc_mid", "campaign_days"]) if (p[k] == null) delete p[k];
  return p;
}

function lrClientCheck(p) {
  if (!p.product_name) return "Ürün adı gerekli.";
  if (!p.main_keyword) return "Ana keyword gerekli.";
  for (const [i, v] of p.variations.entries()) {
    if (!v.name || v.price == null || v.cogs == null || v.fba == null || v.units == null) return `${i + 1}. varyasyonda isim, fiyat, COGS, FBA ve adet gerekli.`;
  }
  const shares = p.variations.map(v => v.share);
  if (shares.some(x => x != null) && shares.some(x => x == null)) return "Sepet ağırlığını ya tüm varyasyonlara girin ya da hepsini boş bırakın.";
  if (p.budget_mode === "daily" && !p.daily_budget) return "Günlük reklam bütçesini girin.";
  if (p.us_vine_units == null) return "ABD Vine adedini girin.";
  if (p.cc_mode === "expected" && p.cc_expected == null) return "Beklenen aylık influencer satışını girin.";
  return "";
}

async function submitLaunchReport(e) {
  e.preventDefault();
  const status = $("#lr-status"), btn = $("#lr-submit");
  const p = lrPayload();
  const problem = lrClientCheck(p);
  if (problem) { status.textContent = problem; status.className = "text-xs text-error mt-0.5"; return; }
  // Pencere tıklama anında açılır (açılır pencere engelleyicisi), rapor gelince Blob URL'ye yönlenir.
  const w = window.open("", "_blank");
  if (w) { try { w.document.title = "Lansman raporu hazırlanıyor…"; w.document.body.textContent = "Lansman raporu hazırlanıyor…"; } catch (_) {} }
  btn.disabled = true; status.textContent = "rapor hazırlanıyor…"; status.className = "text-xs text-secondary mt-0.5";
  try {
    const r = await apiFetch(`${API_BASE}/api/launch-report`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p) });
    if (!r.ok) { const b = await r.json().catch(() => ({})); throw new Error(apiErrorText(b, r.status)); }
    const url = URL.createObjectURL(new Blob([await r.text()], { type: "text/html;charset=utf-8" }));
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    if (w && !w.closed) { w.opener = null; w.location.href = url; status.textContent = "Rapor yeni sekmede açıldı — “PDF olarak kaydet” ile indirin."; }
    else {
      status.innerHTML = `Açılır pencere engellendi. <a class="underline font-semibold" href="${url}" target="_blank" rel="noopener">Raporu aç</a>`;
    }
    status.className = "text-xs text-primary mt-0.5";
  } catch (err) {
    if (w && !w.closed) w.close();
    status.textContent = `Hata: ${err.message}`; status.className = "text-xs text-error mt-0.5";
  } finally { btn.disabled = false; }
}

(function initLaunchReport() {
  const form = $("#lr-form");
  if (!form) return;
  $("#lr-var-add").addEventListener("click", () => { if ($$("#lr-vars .lr-var").length < LR_MAX_VARS) { $("#lr-vars").appendChild(lrVarRow()); lrSyncVars(); } });
  $$('input[name="lr-budget"]').forEach(r => r.addEventListener("change", () => {
    const daily = document.querySelector('input[name="lr-budget"]:checked').value === "daily";
    $("#lr-daily").disabled = !daily; $("#lr-acos").disabled = daily;
  }));
  $$('input[name="lr-ccmode"]').forEach(r => r.addEventListener("change", () => {
    const exp = document.querySelector('input[name="lr-ccmode"]:checked').value === "expected";
    $("#lr-cc-exp").disabled = !exp; $("#lr-cc-low").disabled = exp; $("#lr-cc-mid").disabled = exp;
  }));
  $("#lr-sv-on").addEventListener("change", (e) => { $("#lr-sv").style.display = e.target.checked ? "grid" : "none"; });
  form.addEventListener("submit", submitLaunchReport);
  lrEnsureVars();
})();

// ===========================================================================
// EKİP AKTİVİTESİ (yalnızca owner; sunucu /api/team/activity -> require_owner, diğerleri 403)
// Salt okunur. Kayda tıklamak runAnalysis ile analiz başlatır (son 30 günde çekildiyse kayıtlı veri, değilse canlı).
// ===========================================================================
const tmState = { tab: "queries", data: null, timer: null, page: { queries: 1, decisions: 1 } };
const TM_VERDICT_CLASS = { "Uygun": "ok", "Sınırda": "warn", "Elenmiş": "bad" };

const tmDate = (ts) => ts ? new Date(ts * 1000).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
function tmLocalDayStart(v) { if (!v) return null; const [y, m, d] = v.split("-").map(Number); return Math.floor(new Date(y, m - 1, d).getTime() / 1000); }
/** Aktif tarih aralığı etiketi (yerel tarih); ikisi de boşsa "Tüm zamanlar". */
function tmRangeLabel() {
  const f = $("#tm-from").value, t = $("#tm-to").value;
  const fmt = (v) => { const [y, m, d] = v.split("-"); return `${d}.${m}.${y}`; };
  if (!f && !t) return "";
  if (f && t) return `${fmt(f)} – ${fmt(t)}`;
  return f ? `${fmt(f)} ve sonrası` : `${fmt(t)} ve öncesi`;
}

/** Kayıttaki anahtar -> runAnalysis'e verilecek değer ("ASIN:B0.." -> "B0.."; "B0.. — başlık" runAnalysis'te ayıklanır) */
function tmAnalysisTarget(keyword) { return String(keyword || "").replace(/^ASIN:/i, "").trim(); }
function tmKeywordHtml(keyword) {
  const k = String(keyword || "");
  const asin = k.match(/^ASIN:(.+)$/i);
  return asin ? `<span class="mono">${esc(asin[1])}</span> <span class="chip na !text-[10px]">ASIN</span>` : esc(k);
}

/** Filtre değişince sayfalar başa döner; sayfa düğmeleri loadTeam(true) ile mevcut sayfaları korur. */
async function loadTeam(keepPage) {
  if (currentUser.role !== "owner") return;
  if (keepPage !== true) tmState.page = { queries: 1, decisions: 1 };
  const params = new URLSearchParams();
  const tid = $("#tm-team").value; if (tid !== "") params.set("team_id", tid);
  const uid = $("#tm-user").value; if (uid !== "") params.set("user_id", uid);
  const since = tmLocalDayStart($("#tm-from").value); if (since != null) params.set("since", since);
  const untilDay = tmLocalDayStart($("#tm-to").value); if (untilDay != null) params.set("until", untilDay + 86400);
  const dec = $("#tm-decision").value; if (dec) params.set("decision", dec);
  const q = $("#tm-q").value.trim(); if (q) params.set("q", q);
  params.set("q_page", tmState.page.queries); params.set("d_page", tmState.page.decisions);
  const st = $("#tm-status"); st.textContent = "yükleniyor…"; st.className = "status-line mt-4 loading";
  try {
    const r = await apiFetch(`${API_BASE}/api/team/activity?${params}`);
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(apiErrorText(b, r.status));
    tmState.data = b;
    renderTeam();
    st.textContent = ""; st.className = "status-line mt-4";
  } catch (err) { st.textContent = `Hata: ${err.message}`; st.className = "status-line mt-4 error"; }
}

function renderTeam() {
  const b = tmState.data; if (!b) return;
  // Kişi seçici (seçimi koru)
  const tsel = $("#tm-team"), tcur = tsel.value;
  tsel.innerHTML = `<option value="">Tüm ekipler</option>` + (b.teams || []).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  tsel.value = (b.teams || []).some(t => String(t.id) === tcur) ? tcur : "";
  const sel = $("#tm-user"), cur = sel.value;
  const people = b.summary.map(s => ({ id: s.user_id, label: s.title ? `${s.user} · ${s.title}` : s.user }));   // ad soyad (+ unvan)
  sel.innerHTML = `<option value="">Tümü</option>` + people.map(p => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join("");
  sel.value = people.some(p => String(p.id) === cur) ? cur : "";

  // Aktif aralık (özet + listeler aynı aralıkla süzülür)
  const rl = tmRangeLabel();
  $("#tm-range-label").textContent = rl ? `Aralık: ${rl}` : "Tüm zamanlar";
  $("#tm-range-chip").className = `chip ${rl ? "warn" : "ok"}`;
  $("#tm-sum-range").textContent = rl || "tüm zamanlar";
  $("#tm-alltime").style.display = rl ? "" : "none";

  // Özet
  $("#tm-summary tbody").innerHTML = b.summary.length ? b.summary.map(s => `
    <tr class="tm-sum-row cursor-pointer" data-uid="${esc(s.user_id)}" title="Bu kişinin kayıtlarını göster">
      <td class="l"><span class="font-medium break-words">${esc(s.user)}</span>${titleChip(s.title)}${s.email && s.email !== s.user ? `<div class="text-[11px] text-secondary break-all">${esc(s.email)}</div>` : ""}</td>
      <td class="l"><div class="flex flex-wrap gap-1 min-w-[100px] max-w-[260px] whitespace-normal">${(s.teams || []).map(n => `<span class="chip na !text-[10px] max-w-[140px] truncate" title="${esc(n)}">${esc(n)}</span>`).join("") || "—"}</div></td>
      <td>${s.role ? `<span class="chip ${s.role === "owner" ? "ok" : s.role === "admin" ? "warn" : "na"}">${esc(ROLE_LABEL[s.role] || s.role)}</span>` : "—"}</td>
      <td class="tabular">${fmtNum(s.queries)}</td><td class="tabular">${fmtNum(s.decisions)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="muted !text-center !py-6">Bu filtrede ekip üyesi yok.</td></tr>`;
  $$("#tm-summary .tm-sum-row").forEach(tr => tr.addEventListener("click", () => { $("#tm-user").value = tr.dataset.uid; loadTeam(); }));

  $(".tm-count-q").textContent = `(${fmtNum(b.totals.queries)})`;
  $(".tm-count-d").textContent = `(${fmtNum(b.totals.decisions)})`;
  tmState.page = { queries: b.pages.queries.page, decisions: b.pages.decisions.page };   // sunucu aralığa çekmiş olabilir
  renderTeamPager();

  const vchip = (v) => `<span class="chip ${TM_VERDICT_CLASS[v] || "na"}">${esc(v ?? "—")}</span>`;
  const rowAttrs = (r) => `class="tm-row cursor-pointer" tabindex="0" role="button" data-kw="${esc(r.keyword)}" data-mp="${esc(r.marketplace)}" title="Canlı yeniden analiz et"`;
  $("#tm-queries tbody").innerHTML = b.queries.length ? b.queries.map(r => `
    <tr ${rowAttrs(r)}><td class="l"><span class="break-all">${esc(r.user)}</span>${r.title ? `<div class="text-[11px] text-primary">${esc(r.title)}</div>` : ""}</td><td class="l font-medium"><span class="block min-w-[120px] max-w-[280px] whitespace-normal [overflow-wrap:anywhere]">${tmKeywordHtml(r.keyword)}</span></td>
      <td>${esc(r.marketplace)}</td><td class="whitespace-nowrap">${esc(tmDate(r.at))}</td><td>${vchip(r.verdict)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="muted !text-center !py-8">Filtreye uyan arama yok.</td></tr>`;
  $("#tm-decisions tbody").innerHTML = b.decisions.length ? b.decisions.map(r => `
    <tr ${rowAttrs(r)}><td class="l"><span class="break-all">${esc(r.user)}</span>${r.title ? `<div class="text-[11px] text-primary">${esc(r.title)}</div>` : ""}</td><td class="l font-medium"><span class="block min-w-[120px] max-w-[280px] whitespace-normal [overflow-wrap:anywhere]">${tmKeywordHtml(r.keyword)}</span></td>
      <td>${esc(r.marketplace)}</td><td class="whitespace-nowrap">${esc(tmDate(r.at))}</td><td>${vchip(r.snapshot?.verdict || r.verdict)}</td>
      <td>${vchip(r.decision)}</td><td class="l"><span class="block min-w-[160px] max-w-[320px] whitespace-normal [overflow-wrap:anywhere] text-xs">${esc(r.note || "")}</span>
        <div class="snap-host"><button type="button" class="snap-toggle crit-more !text-xs" aria-expanded="false">Karar anındaki veriler <span class="material-symbols-outlined" style="font-size:15px">expand_more</span></button>
        <div class="snap-panel mt-2 min-w-[320px]" hidden>${decisionSnapshotHtml(r.snapshot)}</div></div></td></tr>`).join("")
    : `<tr><td colspan="7" class="muted !text-center !py-8">Filtreye uyan karar yok.</td></tr>`;
  bindSnapToggles($("#tm-decisions"));
  $$("#view-team .tm-row").forEach(tr => {
    const go = () => tmReanalyze(tr.dataset.kw, tr.dataset.mp);
    tr.addEventListener("click", go);
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}

/** Aktif sekmenin (Aramalar/Kararlar) sayfa çubuğu — kayıtlar sunucudan sayfa sayfa gelir. */
function renderTeamPager() {
  const b = tmState.data; if (!b) return;
  const k = tmState.tab, pg = b.pages[k], total = b.totals[k];
  $("#tm-pager-row").style.display = total > b.page_size ? "" : "none";
  const from = (pg.page - 1) * b.page_size + 1, to = Math.min(total, pg.page * b.page_size);
  $("#tm-range").textContent = total ? `${fmtNum(from)}–${fmtNum(to)} / ${fmtNum(total)} kayıt` : "";
  renderPager($("#tm-pager"), pg.page, pg.pages, (p) => { tmState.page[k] = p; loadTeam(true); });
}

// ===========================================================================
// EKİP YÖNETİMİ (yalnızca owner): Ekipler · Üyeler · Davetler · Aktivite
// Tüm kurallar SUNUCUDA (admin/üye 403); buradaki kilitler yalnızca kolaylık.
// ===========================================================================
const tgState = { tab: "teams", teams: [], users: [], invites: [], outsiders: 0, me: null, memFilter: "all", renaming: null };
const tgIsNew = (u) => u.created_at && (Date.now() / 1000 - u.created_at) < 7 * 86400;
const tgDate = (ts) => ts ? new Date(ts * 1000).toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
const ROLE_CHIP = (r) => `<span class="chip ${r === "owner" ? "ok" : r === "admin" ? "warn" : "na"}">${esc(ROLE_LABEL[r] || r)}</span>`;

async function tgApi(url, opts = {}) {
  const r = await apiFetch(`${API_BASE}${url}`, { headers: { "Content-Type": "application/json" }, ...opts });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorText(b, r.status));
  return b;
}
function tgStatus(text, cls = "") { const el = $("#tm-status"); el.textContent = text; el.className = `status-line mt-4 ${cls}`.trim(); }

function loadTeamAdmin() {
  const owner = currentUser.role === "owner";
  $("#tm-guest").style.display = owner ? "none" : "block";
  $("#tg-body").style.display = owner ? "block" : "none";
  if (!owner) { tgStatus(""); return; }
  tgSelectTab(tgState.tab);
}

function tgSelectTab(tab) {
  tgState.tab = tab;
  $$("#tg-tabs .tab-btn").forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); });
  $$("#view-team .tg-pane").forEach(p => { p.style.display = p.id === `tg-pane-${tab}` ? "" : "none"; });
  if (tab === "activity") { tgStatus(""); loadTeam(); }
  else if (tab === "skills") skLoad();
  else tgLoad();
}

async function tgLoad() {
  tgStatus("yükleniyor…", "loading");
  try {
    const [t, u, inv, st] = await Promise.all([tgApi("/api/teams"), tgApi("/api/users"), tgApi("/api/invites"), tgApi("/api/auth/status")]);
    tgState.teams = t.teams || []; tgState.outsiders = t.outsiders || 0;
    tgState.users = u.users || []; tgState.me = u.me; tgState.invites = inv.invites || [];
    setTeamBadge(st.new_outsiders_7d || 0);
    tgRenderTeams(); tgRenderMembers(); tgRenderInvites();
    tgLoadTitles();
    tgStatus("");
  } catch (err) { tgStatus(`Hata: ${err.message}`, "error"); }
}

/** Unvan önerileri (kullanılanlar + hazır öneriler) → <datalist id="tg-title-options"> */
async function tgLoadTitles() {
  let dl = document.getElementById("tg-title-options");
  if (!dl) { dl = document.createElement("datalist"); dl.id = "tg-title-options"; document.body.appendChild(dl); }
  try {
    const d = await tgApi("/api/users/titles");
    dl.innerHTML = [...d.used.map(x => x.title), ...d.suggestions].map(t => `<option value="${esc(t)}"></option>`).join("");
  } catch { /* öneri listesi olmadan da yazılabilir */ }
}

// --- Ekipler ---
/** Üye satırındaki ekipler: ana ekip başına bir grup ("Ana" + "Ana › Alt" çipleri), her biri ✕ ile çıkarılır. */
function tgTeamChips(u, tById) {
  if (!u.team_ids.length) return '<div><span class="chip bad !text-[11px]">Ekip dışı</span></div>';
  const roots = u.team_ids.map(id => tById.get(id)).filter(t => t && !t.parent_id);
  const chip = (t, extra = "") => `<span class="chip na !text-[11px] max-w-full"><span class="truncate" title="${esc(t.label)}">${esc(t.label)}</span>${extra}
    <button type="button" class="tg-team-rm ml-1 leading-none hover:text-error" data-team="${esc(t.id)}" aria-label="${esc(t.label)} ekibinden çıkar" title="Ekipten çıkar">✕</button></span>`;
  return roots.map(r => {
    const subs = u.direct_team_ids.map(id => tById.get(id)).filter(x => x && x.parent_id === r.id);
    const direct = u.direct_team_ids.includes(r.id);
    return `<div class="flex flex-wrap gap-1">${chip(r, direct ? "" : ' <span class="text-secondary !font-normal">(alt ekip üzerinden)</span>')}${subs.map(x => chip(x)).join("")}</div>`;
  }).join("");
}

// --- Ekipler (ağaç: ana ekip › alt ekipler) ---
function tgRenderTeams() {
  $(".tg-count-teams").textContent = `(${tgState.teams.length})`;
  $("#tg-outsiders").textContent = `Şu an ekip dışı: ${fmtNum(tgState.outsiders)} kişi.`;
  const box = $("#tg-team-list");
  const roots = tgState.teams.filter(t => !t.parent_id);
  box.innerHTML = roots.length ? "" : `<div class="card card-pad text-sm text-secondary">Henüz ekip yok — yukarıdan oluşturun.</div>`;
  roots.forEach(root => {
    const card = document.createElement("div");
    card.className = "card p-4 flex flex-col gap-3";
    const kids = tgState.teams.filter(t => t.parent_id === root.id);
    card.innerHTML = tgTeamRowHtml(root, true) +
      (kids.length ? `<div class="flex flex-col gap-2 pl-3 sm:pl-6 border-l-2 border-hairline ml-1">${kids.map(k => tgTeamRowHtml(k, false)).join("")}</div>` : "") +
      `<form class="tg-sub-form hidden flex flex-wrap gap-2 pl-3 sm:pl-6" novalidate><input type="text" class="field !h-9 flex-1 min-w-[160px]" maxlength="60" placeholder="Alt ekip adı" aria-label="Alt ekip adı">
        <button type="submit" class="btn btn-primary btn-sm">Oluştur</button><button type="button" class="btn btn-outline btn-sm tg-sub-cancel">Vazgeç</button></form>`;
    box.appendChild(card);
    const subForm = card.querySelector(".tg-sub-form");
    card.querySelector(".tg-sub-open").addEventListener("click", () => { subForm.classList.toggle("hidden"); subForm.querySelector("input").focus(); });
    subForm.querySelector(".tg-sub-cancel").addEventListener("click", () => subForm.classList.add("hidden"));
    subForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = card.querySelector(`[data-row="${root.id}"] .tg-row-msg`);
      try { await tgApi("/api/teams", { method: "POST", body: JSON.stringify({ name: subForm.querySelector("input").value, parent_id: root.id }) }); await tgLoad(); }
      catch (err) { msg.textContent = err.message; }
    });
    [root, ...kids].forEach(t => tgBindTeamRow(card.querySelector(`[data-row="${t.id}"]`), t));
  });
}

function tgTeamRowHtml(t, isRoot) {
  const editing = tgState.renaming === t.id;
  const hasKids = (t.children || []).length > 0;
  const blockers = t.delete_blockers || [];
  const delBlock = hasKids ? "Alt ekipleri olan ana ekip silinemez — önce alt ekipleri taşıyın ya da silin"
    : blockers.length ? "Şu owner/admin'lerin tek ekibi: " + blockers.map(b => b.name || b.email).join(", ") + " — önce başka ekibe ekleyin ya da rollerini düşürün" : "";
  const targets = tgState.teams.filter(x => !x.parent_id && x.id !== t.id && x.id !== t.parent_id);
  const moveOpts = (t.parent_id ? `<option value="root">Ana ekip yap</option>` : "") + targets.map(x => `<option value="${esc(x.id)}">${esc(x.name)} altına</option>`).join("");
  const counts = isRoot ? `<b class="text-on-surface">${fmtNum(t.member_count)}</b> toplam · ${fmtNum(t.direct_count)} doğrudan üye${hasKids ? ` · ${t.children.length} alt ekip` : ""}`
    : `${fmtNum(t.member_count)} üye`;
  return `<div class="flex flex-wrap items-start gap-3" data-row="${esc(t.id)}">
    <div class="min-w-0 flex-1 basis-[220px]">
      ${editing ? `<form class="tg-rename flex flex-wrap gap-2"><input type="text" class="field !h-9 flex-1 min-w-[160px]" maxlength="60" aria-label="Yeni ekip adı">
           <button type="submit" class="btn btn-primary btn-sm">Kaydet</button><button type="button" class="btn btn-outline btn-sm tg-rename-cancel">Vazgeç</button></form>`
        : `<div class="flex items-center gap-1.5 min-w-0">${isRoot ? "" : '<span class="text-secondary" aria-hidden="true">└</span>'}<span class="font-display font-semibold ${isRoot ? "text-[16px]" : "text-[14px]"} break-words">${esc(t.name)}</span>${isRoot ? '<span class="chip na !text-[10px]">Ana ekip</span>' : '<span class="chip na !text-[10px]">Alt ekip</span>'}</div>`}
      <div class="text-xs text-secondary mt-1">${counts} · oluşturma ${esc(tgDate(t.created_at))}${(t.exclusive_lessons || []).length ? ` · yalnızca bu ekibe atanmış ${fmtNum(t.exclusive_lessons.length)} ders` : ""}</div>
      <div class="tg-row-msg text-xs text-error mt-1">${blockers.length && !hasKids ? esc(`Silinemez: ${blockers.map(b => b.name || b.email).join(", ")} için tek ekip.`) : ""}</div>
    </div>
    <div class="flex flex-wrap gap-1.5 items-center">
      <button type="button" class="btn btn-outline btn-sm tg-show"><span class="material-symbols-outlined">group</span>Üyeler</button>
      ${isRoot ? `<button type="button" class="btn btn-outline btn-sm tg-sub-open"><span class="material-symbols-outlined">subdirectory_arrow_right</span>Alt ekip oluştur</button>` : ""}
      ${editing ? "" : `<button type="button" class="btn btn-outline btn-sm tg-ren"><span class="material-symbols-outlined">edit</span>Yeniden adlandır</button>`}
      <span class="inline-flex gap-1"><select class="field !h-8 text-xs max-w-[170px] tg-move-sel" aria-label="Taşı" ${hasKids ? `disabled title="Alt ekipleri olan ana ekip başka bir ekibin altına taşınamaz"` : (moveOpts ? "" : "disabled")}>
        <option value="">Taşı…</option>${hasKids ? "" : moveOpts}</select>
        <button type="button" class="btn btn-outline btn-sm !h-8 tg-move" disabled>Taşı</button></span>
      <button type="button" class="btn btn-danger tg-del" ${delBlock ? `disabled title="${esc(delBlock)}"` : ""}><span class="material-symbols-outlined">delete</span>Sil</button>
    </div></div>`;
}

function tgBindTeamRow(row, t) {
  const msg = row.querySelector(".tg-row-msg");
  row.querySelector(".tg-show").addEventListener("click", () => { tgState.memFilter = `t:${t.id}`; tgSelectTab("members"); });
  const f = row.querySelector(".tg-rename");
  if (f) {
    const inp = f.querySelector("input"); inp.value = t.name; setTimeout(() => inp.focus(), 0);
    f.querySelector(".tg-rename-cancel").addEventListener("click", () => { tgState.renaming = null; tgRenderTeams(); });
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      try { await tgApi(`/api/teams/${encodeURIComponent(t.id)}`, { method: "PUT", body: JSON.stringify({ name: inp.value }) }); tgState.renaming = null; await tgLoad(); }
      catch (err) { msg.textContent = err.message; }
    });
  } else {
    row.querySelector(".tg-ren").addEventListener("click", () => { tgState.renaming = t.id; tgRenderTeams(); });
  }
  const ms = row.querySelector(".tg-move-sel"), mb = row.querySelector(".tg-move");
  ms.addEventListener("change", () => { mb.disabled = !ms.value; });
  mb.addEventListener("click", async () => {
    const toRoot = ms.value === "root";
    const target = toRoot ? null : tgState.teams.find(x => x.id === Number(ms.value));
    const text = toRoot ? `"${t.label}" ana ekip yapılsın mı? Üyeleri artık "${tgState.teams.find(x => x.id === t.parent_id)?.name || ""}" ana ekibinin üyesi sayılmaz (doğrudan üye değillerse).`
      : `"${t.label}" ekibi "${target?.name}" altına taşınsın mı? Üyeleri "${target?.name}" ana ekibinin de üyesi sayılır.`;
    if (!confirm(text)) return;
    try { await tgApi(`/api/teams/${encodeURIComponent(t.id)}`, { method: "PUT", body: JSON.stringify({ parent_id: toRoot ? null : Number(ms.value) }) }); await tgLoad(); }
    catch (err) { msg.textContent = err.message; }
  });
  row.querySelector(".tg-del").addEventListener("click", async () => {
    let text = `"${t.label}" ekibi silinsin mi?\n\nKullanıcılar ve verileri SİLİNMEZ; yalnızca ${t.direct_count} üyelik, ekibe yapılan ders atamaları ve ekibin davet bağlantıları kaldırılır.`;
    const ex = t.exclusive_lessons || [];
    if (ex.length) text += `\n\nUYARI: Şu ders(ler) yalnızca bu ekibe atanmış — ekip silinince kimseye görünmeyecek:\n${ex.map(l => "• " + l.title).join("\n")}`;
    if (!confirm(text)) return;
    try { await tgApi(`/api/teams/${encodeURIComponent(t.id)}`, { method: "DELETE" }); if (tgState.memFilter === `t:${t.id}`) tgState.memFilter = "all"; await tgLoad(); }
    catch (err) { msg.textContent = err.message; }
  });
}

// --- Üyeler ---
/** Bildirim e-postası teşhisi (yalnızca owner'a gelir): doğrulanmamış / tüm e-postalar kapalı / kapatılan gruplar */
const TG_GROUP_LABEL = { direct: "bana yazılanlar", lesson: "eğitim", follow: "takip", bulletin: "bülten", vote: "faydalı", report: "bildirilen içerik", forum: "tüm forum paylaşımları" };
function tgMailStatus(u) {
  const n = u.email_notify;
  if (!n || !n.enabled) return "";
  const parts = [];
  if (!u.email_verified) parts.push(`<span class="chip bad !text-[10px]" title="Doğrulanmamış adrese bildirim e-postası gönderilmez">e-posta doğrulanmadı</span><button type="button" class="text-[11px] text-primary hover:underline tg-reverify">doğrulama e-postası gönder</button>`);
  if (n.off) parts.push(`<span class="chip bad !text-[10px]" title="Kişi tüm bildirim e-postalarını kapatmış (panel içi bildirimler sürer)">e-postalar kapalı</span>`);
  else if (n.groups_off.length) parts.push(`<span class="chip warn !text-[10px]" title="Bu türlerde anlık e-posta gitmez">kapalı: ${esc(n.groups_off.map(g => TG_GROUP_LABEL[g] || g).join(", "))}</span>`);
  if (!parts.length) parts.push(`<span class="chip ok !text-[10px]" title="Doğrulanmış adres, bildirim e-postaları açık">e-posta bildirimleri açık</span>`);
  return `<div class="flex flex-wrap gap-1 mt-1">${parts.join("")}</div>`;
}

/** Owner'ın atadığı unvan (ör. "PPC Uzmanı") — adın yanında küçük rozet */
const titleChip = (t) => t ? ` <span class="chip ok !text-[10px] max-w-[180px] truncate align-middle" title="${esc(t)}">${esc(t)}</span>` : "";

function tgRenderMembers() {
  const sel = $("#tg-mem-filter");
  sel.innerHTML = `<option value="all">Tümü</option><option value="none">Ekip dışı</option>` +
    tgState.teams.map(t => `<option value="t:${esc(t.id)}">${t.parent_id ? "  └ " : ""}${esc(t.label)}</option>`).join("");
  if (![...sel.options].some(o => o.value === tgState.memFilter)) tgState.memFilter = "all";
  sel.value = tgState.memFilter;
  const f = tgState.memFilter;
  let users = tgState.users.filter(u => f === "all" ? true : f === "none" ? !u.team_ids.length : u.team_ids.includes(Number(f.slice(2))));
  if (f === "none") users = [...users].sort((a, b) => (b.created_at || 0) - (a.created_at || 0) || b.id - a.id);   // en yeniden eskiye
  $("#tg-mem-count").textContent = `${fmtNum(users.length)} kişi`;
  const tById = new Map(tgState.teams.map(t => [t.id, t]));
  const owners = tgState.users.filter(u => u.role === "owner").length;
  const box = $("#tg-mem-list");
  box.innerHTML = users.length ? "" : `<div class="card card-pad text-sm text-secondary">Bu filtrede kimse yok.</div>`;
  users.forEach(u => {
    const isMe = u.id === tgState.me;
    const staff = u.role === "owner" || u.role === "admin";
    const perm = !!u.permanent, lastOwner = u.role === "owner" && owners <= 1;
    const roleLock = perm ? "Kalıcı owner — düşürülemez" : lastOwner ? "Son owner — düşürülemez" : "";
    const noDelete = isMe ? "Kendi hesabını silemezsin" : perm ? "Kalıcı owner silinemez" : lastOwner ? "Son owner silinemez" : "";
    const opts = ["owner", "admin", "member"].map(r => `<option value="${r}" ${u.role === r ? "selected" : ""} ${!u.team_ids.length && r !== "member" ? "disabled" : ""}>${ROLE_LABEL[r]}</option>`).join("");
    const row = document.createElement("div");
    row.className = "card p-4 grid grid-cols-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_170px_auto] gap-3 md:items-start tg-mem";
    row.dataset.email = u.email;
    row.innerHTML = `
      <div class="min-w-0">
        <div class="flex items-center gap-2 min-w-0"><span class="pf-avatar !w-8 !h-8 !text-[11px]">${esc(initials(u.name || u.email))}</span>
          <div class="min-w-0"><div class="font-medium break-words tg-mem-name">${esc(u.name || "(ad girilmemiş)")}${titleChip(u.title)}</div><div class="text-[11px] text-secondary break-all">${esc(u.email)}${u.username ? ` · @${esc(u.username)}` : ""}</div>${isMe ? "" : perm ? `<span class="text-[11px] text-secondary" title="Kalıcı owner'ın adresi OWNER_EMAILS ortam değişkeninden yönetilir">e-posta değiştirilemez</span>` : `<button type="button" class="text-[11px] text-primary hover:underline tg-email-btn">e-postayı değiştir</button>`}</div></div>
        <div class="flex flex-wrap gap-1 mt-1">${isMe ? '<span class="chip na !text-[10px]">sen</span>' : ""}${perm ? '<span class="chip ok !text-[10px]"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">lock</span>kalıcı owner</span>' : ""}${tgIsNew(u) ? '<span class="chip warn !text-[10px] tg-new">yeni</span>' : ""}</div>
        <div class="text-[11px] text-secondary mt-1">Kayıt: ${esc(tgDate(u.created_at))}</div>
        ${tgMailStatus(u)}
      </div>
      <div class="min-w-0">
        <div class="flex flex-col gap-1.5 tg-teams">${tgTeamChips(u, tById)}</div>
        <div class="flex flex-wrap gap-1.5 mt-2">
          <select class="field !h-8 text-xs flex-1 min-w-[150px] max-w-[260px] tg-team-add-sel" aria-label="Eklenecek ekip" ${tgState.teams.length ? "" : "disabled"}>
            <option value="">Ekibe ekle…</option>${tgState.teams.filter(t => !u.direct_team_ids.includes(t.id)).map(t => `<option value="${esc(t.id)}">${t.parent_id ? "  └ " : ""}${esc(t.label)}</option>`).join("")}</select>
          <button type="button" class="btn btn-outline btn-sm !h-8 tg-team-add" disabled>Ekle</button>
        </div>
        ${staff ? `<div class="text-[11px] text-secondary mt-1">${esc(ROLE_LABEL[u.role])} en az bir ekipte kalmalı.</div>` : ""}
      </div>
      <div class="min-w-0">
        <select class="field !h-9 text-xs w-full tg-role" aria-label="Rol" ${roleLock ? `disabled title="${esc(roleLock)}"` : ""}>${opts}</select>
        <div class="tg-role-msg text-[11px] mt-1 text-secondary">${esc(roleLock || (!u.team_ids.length ? "Owner/admin için önce bir ekibe ekleyin" : ""))}</div>
        <input type="text" class="field !h-9 text-xs w-full mt-2 tg-title" list="tg-title-options" maxlength="80" value="${esc(u.title || "")}" placeholder="Unvan (ör. PPC Uzmanı)" aria-label="Unvan">
        <div class="tg-title-msg text-[11px] mt-1 text-secondary empty:hidden"></div>
      </div>
      <div><button type="button" class="btn btn-danger tg-del-btn" ${noDelete ? `disabled title="${esc(noDelete)}"` : ""}>Üyeliği sil</button></div>
      <div class="tg-del-box hidden md:col-span-4 p-3 rounded border border-error/40">
        <div class="text-[12px] text-error leading-snug">Kalıcı silme — geri alınamaz. Hesap, oturumlar, eşikler, arama geçmişi, kararlar, kendi kontrol listeleri, eğitim tamamlamaları ve ekip üyelikleri silinir; başkalarının kayıtlarındaki adı "—" görünür. Onay için e-postayı yaz:</div>
        <div class="flex flex-wrap gap-2 mt-2">
          <input type="text" class="field !h-9 text-xs flex-1 min-w-[180px] tg-del-input" autocomplete="off" spellcheck="false" aria-label="Onay için e-posta" placeholder="${esc(u.email)}">
          <button type="button" class="btn btn-danger tg-del-go" disabled>Kalıcı olarak sil</button>
          <button type="button" class="btn btn-outline btn-sm tg-del-cancel">Vazgeç</button>
        </div>
      </div>
      <div class="tg-email-box hidden md:col-span-4 p-3 rounded border border-hairline">
        <div class="text-[12px] text-secondary leading-snug">Giriş e-postasını değiştir — hesap, geçmiş, kararlar, eğitim ve ekip üyelikleri aynen kalır. Değişiklik hemen geçerli olur; kişi bundan sonra yeni adresle giriş yapar. E-posta servisi açıksa eski adrese bilgi e-postası gider.</div>
        <div class="flex flex-wrap gap-2 mt-2">
          <input type="email" class="field !h-9 text-xs flex-1 min-w-[180px] tg-email-input" autocomplete="off" spellcheck="false" aria-label="Yeni e-posta" placeholder="yeni@adres.com">
          <button type="button" class="btn btn-primary btn-sm tg-email-go">Değiştir</button>
          <button type="button" class="btn btn-outline btn-sm tg-email-cancel">Vazgeç</button>
        </div>
      </div>
      <div class="tg-act-msg text-[12px] text-error md:col-span-4 empty:hidden"></div>`;
    const actMsg = row.querySelector(".tg-act-msg");
    // ekipler: ekle (alt ekibe eklenen ana ekibin de üyesi sayılır) / çıkar (ana ekipten çıkarılan alt ekiplerinden de çıkar)
    const addSel = row.querySelector(".tg-team-add-sel"), addBtn = row.querySelector(".tg-team-add");
    addSel.addEventListener("change", () => { addBtn.disabled = !addSel.value; });
    addBtn.addEventListener("click", async () => {
      addBtn.disabled = true; actMsg.textContent = "";
      try { await tgApi(`/api/users/${encodeURIComponent(u.id)}/teams/${encodeURIComponent(addSel.value)}`, { method: "POST" }); await tgLoad(); }
      catch (err) { addBtn.disabled = false; actMsg.textContent = err.message; }
    });
    $$(".tg-team-rm", row).forEach(b => b.addEventListener("click", async () => {
      const t = tById.get(Number(b.dataset.team)); if (!t) return;
      const subs = t.parent_id ? [] : u.direct_team_ids.map(id => tById.get(id)).filter(x => x && x.parent_id === t.id);
      let text = `${u.name || u.email} "${t.label}" ekibinden çıkarılsın mı?`;
      if (subs.length) text += `\n\nAna ekipten çıkarılınca şu alt ekiplerden de çıkacak:\n${subs.map(x => "• " + x.label).join("\n")}`;
      if (!confirm(text)) return;
      b.disabled = true; actMsg.textContent = "";
      try { await tgApi(`/api/users/${encodeURIComponent(u.id)}/teams/${encodeURIComponent(t.id)}`, { method: "DELETE" }); await tgLoad(); }
      catch (err) { b.disabled = false; actMsg.textContent = err.message; }
    }));
    // rol
    const sel2 = row.querySelector(".tg-role"), rmsg = row.querySelector(".tg-role-msg");
    sel2.addEventListener("change", async () => {
      const next = sel2.value;
      if (isMe && u.role === "owner" && next !== "owner" &&
          !confirm("Kendi owner yetkini kaldırıyorsun; Ekip Yönetimi'ne erişimin kalmayacak. Devam edilsin mi?")) { sel2.value = u.role; return; }
      if (next === "owner" && u.role !== "owner" && !confirm(`${u.name || u.email} owner yapılsın mı? Owner'lar ekipleri, üyelikleri ve rolleri yönetir.`)) { sel2.value = u.role; return; }
      sel2.disabled = true; rmsg.textContent = "kaydediliyor…"; rmsg.className = "tg-role-msg text-[11px] mt-1 text-secondary";
      try {
        const b = await tgApi(`/api/users/${encodeURIComponent(u.id)}/role`, { method: "POST", body: JSON.stringify({ role: next }) });
        if (b.self_changed) { await checkAuthStatus(); if (currentUser.role !== "owner") { showView("home"); return; } }
        await tgLoad();
      } catch (err) { sel2.disabled = false; sel2.value = u.role; rmsg.textContent = err.message; rmsg.className = "tg-role-msg text-[11px] mt-1 text-error"; }
    });
    row.querySelector(".tg-reverify")?.addEventListener("click", async (e) => {
      const b = e.currentTarget; b.disabled = true; actMsg.textContent = "";
      try { const r = await tgApi(`/api/users/${encodeURIComponent(u.id)}/resend-verification`, { method: "POST" }); b.textContent = r.already ? "zaten doğrulanmış" : "gönderildi ✓"; }
      catch (err) { b.disabled = false; actMsg.textContent = err.message; }
    });
    // unvan (Enter ya da alandan çıkınca kaydedilir)
    const tIn = row.querySelector(".tg-title"), tMsg = row.querySelector(".tg-title-msg");
    const saveTitle = async () => {
      const v = tIn.value.trim();
      if (v === (u.title || "")) return;
      tIn.disabled = true; tMsg.className = "tg-title-msg text-[11px] mt-1 text-secondary"; tMsg.textContent = "kaydediliyor…";
      try {
        const b = await tgApi(`/api/users/${encodeURIComponent(u.id)}/title`, { method: "PUT", body: JSON.stringify({ title: v }) });
        u.title = b.title; tMsg.className = "tg-title-msg text-[11px] mt-1 text-primary"; tMsg.textContent = b.title ? "Unvan kaydedildi." : "Unvan kaldırıldı.";
        const nameEl = row.querySelector(".tg-mem-name");
        if (nameEl) nameEl.innerHTML = esc(u.name || "(ad girilmemiş)") + titleChip(u.title);
        tgLoadTitles();
      } catch (err) { tMsg.className = "tg-title-msg text-[11px] mt-1 text-error"; tMsg.textContent = err.message; tIn.value = u.title || ""; }
      finally { tIn.disabled = false; }
    };
    tIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); tIn.blur(); } });
    tIn.addEventListener("change", saveTitle);
    // e-posta değiştirme (owner, başkası için)
    const emBox = row.querySelector(".tg-email-box"), emIn = row.querySelector(".tg-email-input");
    row.querySelector(".tg-email-btn")?.addEventListener("click", () => { emBox.classList.toggle("hidden"); emIn.value = ""; emIn.focus(); });
    row.querySelector(".tg-email-cancel").addEventListener("click", () => { emBox.classList.add("hidden"); emIn.value = ""; });
    const emGo = row.querySelector(".tg-email-go");
    const doEmail = async () => {
      const v = emIn.value.trim();
      if (!v) { emIn.focus(); return; }
      if (!confirm(`${u.name || u.email} adlı kişinin giriş e-postası\n${u.email} → ${v}\nolarak değiştirilsin mi? Kişi bundan sonra yeni adresle giriş yapar.`)) return;
      emGo.disabled = true; actMsg.textContent = "";
      try {
        await tgApi(`/api/users/${encodeURIComponent(u.id)}/email`, { method: "POST", body: JSON.stringify({ new_email: v }) });
        await tgLoad();
      } catch (err) { emGo.disabled = false; actMsg.textContent = err.message; }
    };
    emGo.addEventListener("click", doEmail);
    emIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doEmail(); } });
    // kalıcı silme
    const delBox = row.querySelector(".tg-del-box"), delInput = row.querySelector(".tg-del-input"), delGo = row.querySelector(".tg-del-go");
    const norm = v => String(v || "").trim().toLowerCase();
    row.querySelector(".tg-del-btn").addEventListener("click", () => { delBox.classList.toggle("hidden"); delInput.value = ""; delGo.disabled = true; delInput.focus(); });
    row.querySelector(".tg-del-cancel").addEventListener("click", () => { delBox.classList.add("hidden"); delInput.value = ""; });
    delInput.addEventListener("input", () => { delGo.disabled = norm(delInput.value) !== norm(u.email); });
    delGo.addEventListener("click", async () => {
      if (norm(delInput.value) !== norm(u.email)) return;
      delGo.disabled = true; actMsg.textContent = "";
      try { await tgApi(`/api/users/${encodeURIComponent(u.id)}/delete`, { method: "POST", body: JSON.stringify({ confirm_email: delInput.value }) }); await tgLoad(); }
      catch (err) { delGo.disabled = false; actMsg.textContent = err.message; }
    });
    box.appendChild(row);
  });
}

// --- Davetler ---
function tgRenderInvites() {
  const sel = $("#tg-inv-team"), cur = sel.value;
  sel.innerHTML = tgState.teams.map(t => `<option value="${esc(t.id)}">${t.parent_id ? "  └ " : ""}${esc(t.label)}</option>`).join("") || `<option value="">Önce bir ekip oluşturun</option>`;
  if (tgState.teams.some(t => String(t.id) === cur)) sel.value = cur;
  $("#tg-inv-form button[type=submit]").disabled = !tgState.teams.length;
  const box = $("#tg-inv-list");
  box.innerHTML = tgState.invites.length ? "" : `<div class="px-5 py-6 text-sm text-secondary">Aktif davet yok.</div>`;
  tgState.invites.forEach(i => {
    const row = document.createElement("div");
    row.className = "px-5 py-3 flex flex-wrap items-center gap-3";
    row.innerHTML = `
      <div class="min-w-0 flex-1 basis-[220px]">
        <div class="flex flex-wrap items-center gap-1.5"><span class="font-medium break-all">${esc(i.team_name)}</span>
          <span class="chip ${i.max_uses == null ? "warn" : "na"} !text-[10px]">${i.max_uses == null ? "Çok kullanımlık" : "Tek kullanımlık"}</span>
          <span class="text-xs text-secondary">${fmtNum(i.uses)} kullanım</span></div>
        <div class="text-[11px] text-secondary mt-1 break-all">Son geçerlilik ${esc(tmDate(i.expires_at))} · oluşturan ${esc(i.created_by_name || i.created_by_email || "—")} · ${esc(tmDate(i.created_at))}</div>
        <div class="tg-inv-row-msg text-[11px] text-error"></div>
      </div>
      <button type="button" class="btn btn-danger tg-inv-revoke"><span class="material-symbols-outlined">link_off</span>İptal et</button>`;
    row.querySelector(".tg-inv-revoke").addEventListener("click", async (e) => {
      if (!confirm(`"${i.team_name}" davet bağlantısı iptal edilsin mi? Bu bağlantıyla kaydolanlar ekip dışı başlar.`)) return;
      e.currentTarget.disabled = true;
      try { await tgApi(`/api/invites/${encodeURIComponent(i.id)}/revoke`, { method: "POST" }); await tgLoad(); }
      catch (err) { e.currentTarget.disabled = false; row.querySelector(".tg-inv-row-msg").textContent = err.message; }
    });
    box.appendChild(row);
  });
}

(function initTeamAdmin() {
  if (!$("#tg-tabs")) return;
  $$("#tg-tabs .tab-btn").forEach(b => b.addEventListener("click", () => tgSelectTab(b.dataset.tab)));
  $("#tg-team-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#tg-team-msg"), name = $("#tg-team-name").value.trim();
    if (!name) { msg.textContent = "Ekip adı gerekli."; msg.className = "text-xs w-full text-error"; return; }
    try {
      await tgApi("/api/teams", { method: "POST", body: JSON.stringify({ name }) });
      $("#tg-team-name").value = ""; msg.textContent = `"${name}" ekibi oluşturuldu.`; msg.className = "text-xs w-full text-primary";
      await tgLoad();
    } catch (err) { msg.textContent = err.message; msg.className = "text-xs w-full text-error"; }
  });
  $("#tg-mem-filter").addEventListener("change", (e) => { tgState.memFilter = e.target.value; tgRenderMembers(); });
  $("#tg-inv-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#tg-inv-msg"); msg.textContent = ""; msg.className = "text-xs sm:col-span-2 lg:col-span-4";
    const days = Math.round(Number($("#tg-inv-days").value));
    if (!(days >= 1 && days <= 90)) { msg.textContent = "Geçerlilik 1–90 gün olmalı."; msg.classList.add("text-error"); return; }
    const teamId = Number($("#tg-inv-team").value);
    if (!teamId) return;
    try {
      const b = await tgApi("/api/invites", { method: "POST", body: JSON.stringify({ team_id: teamId, multi_use: $("#tg-inv-uses").value === "multi", days }) });
      const team = tgState.teams.find(t => t.id === teamId);
      $("#tg-inv-link").value = `${location.origin}${location.pathname}?invite=${encodeURIComponent(b.code)}`;
      $("#tg-inv-result-label").textContent = `"${team ? team.label : ""}" için ${$("#tg-inv-uses").value === "multi" ? "çok" : "tek"} kullanımlık davet · ${tmDate(b.expires_at)} tarihine kadar geçerli`;
      $("#tg-inv-result").style.display = "";
      await tgLoad();
    } catch (err) { msg.textContent = err.message; msg.classList.add("text-error"); }
  });
  $("#tg-inv-copy").addEventListener("click", async () => {
    const inp = $("#tg-inv-link");
    try { await navigator.clipboard.writeText(inp.value); } catch { inp.select(); document.execCommand?.("copy"); }
    $("#tg-inv-copy").innerHTML = '<span class="material-symbols-outlined">check</span>Kopyalandı';
    setTimeout(() => { $("#tg-inv-copy").innerHTML = '<span class="material-symbols-outlined">content_copy</span>Kopyala'; }, 1500);
  });
})();

/** Geçmiş'teki gibi: mevcut runAnalysis ile analiz (son 30 günde çekildiyse kayıtlı veri — MCP kotası harcanmaz). */
function tmReanalyze(keyword, marketplace) {
  const target = tmAnalysisTarget(keyword);
  if (!target) return;
  showView("search");
  runAnalysis(target, marketplace || "US");
}

(function initTeam() {
  if (!$("#tm-filters")) return;
  ["#tm-team", "#tm-user", "#tm-from", "#tm-to", "#tm-decision"].forEach(sel => $(sel).addEventListener("change", loadTeam));
  $("#tm-q").addEventListener("input", () => { clearTimeout(tmState.timer); tmState.timer = setTimeout(loadTeam, 300); });
  $("#tm-filters").addEventListener("submit", (e) => { e.preventDefault(); loadTeam(); });
  $("#tm-alltime").addEventListener("click", () => { $("#tm-from").value = ""; $("#tm-to").value = ""; loadTeam(); });
  $("#tm-reset").addEventListener("click", () => { ["#tm-team", "#tm-user", "#tm-from", "#tm-to", "#tm-decision", "#tm-q"].forEach(sel => { $(sel).value = ""; }); loadTeam(); });
  $$("#tm-tabs .tab-btn").forEach(btn => btn.addEventListener("click", () => {
    tmState.tab = btn.dataset.tab;
    $$("#tm-tabs .tab-btn").forEach(b => b.classList.toggle("active", b === btn));
    $("#tm-pane-queries").style.display = tmState.tab === "queries" ? "" : "none";
    $("#tm-pane-decisions").style.display = tmState.tab === "decisions" ? "" : "none";
    renderTeamPager();
  }));
})();

// ===========================================================================
// ANALİZ ÖNCESİ MALİYET (opsiyonel) — Ürün Analizi arama kutusunun altında.
// Değerler kullanıcı değiştirene ya da "Temizle"ye basana kadar kalır (tarayıcıda; sunucuya gitmez).
// ===========================================================================
const PRE_COST_KEY = "pl_pre_cost";
const PRE_COST_FIELDS = { cogs: "#pc-cogs", fba: "#pc-fba", gen: "#pc-gen" };

/** Dolu ve geçerli (≥0) alanlar sayı, boş/geçersizler null. */
function readPreCost() {
  const out = {};
  for (const [k, sel] of Object.entries(PRE_COST_FIELDS)) {
    const el = $(sel); const v = el ? el.value.trim() : "";
    const n = v === "" ? NaN : Number(v);
    out[k] = Number.isFinite(n) && n >= 0 ? n : null;
  }
  return out;
}

/** Analiz isteğine eklenir: sunucu Kriter 06'yı (ve kaydedilen ön öneriyi) bu maliyetlerle hesaplar. */
function preCostBody() {
  const pc = readPreCost();
  const filled = Object.fromEntries(Object.entries(pc).filter(([, v]) => v != null));
  return Object.keys(filled).length ? { pre_cost: filled } : {};
}

function syncPreCostState() {
  const pc = readPreCost();
  const filled = Object.values(pc).filter(v => v != null).length;
  const chip = $("#pc-state");
  if (chip) { chip.textContent = filled ? `${filled}/3 dolu` : "boş"; chip.className = `chip ${filled ? "ok" : "na"} !text-[10px]`; }
  try {
    const raw = {}; for (const [k, sel] of Object.entries(PRE_COST_FIELDS)) raw[k] = $(sel).value;
    if (Object.values(raw).some(v => v !== "")) localStorage.setItem(PRE_COST_KEY, JSON.stringify(raw)); else localStorage.removeItem(PRE_COST_KEY);
  } catch (_) { /* depolama yoksa yalnızca bu oturumda kalır */ }
}

(function initPreCost() {
  if (!$("#pre-cost")) return;
  try {
    const saved = JSON.parse(localStorage.getItem(PRE_COST_KEY) || "null");
    if (saved) for (const [k, sel] of Object.entries(PRE_COST_FIELDS)) if (typeof saved[k] === "string") $(sel).value = saved[k];
  } catch (_) {}
  Object.values(PRE_COST_FIELDS).forEach(sel => $(sel).addEventListener("input", syncPreCostState));
  $("#pc-clear").addEventListener("click", () => { Object.values(PRE_COST_FIELDS).forEach(sel => { $(sel).value = ""; }); syncPreCostState(); });
  syncPreCostState();
  if (Object.values(readPreCost()).some(v => v != null)) $("#pre-cost").open = true;
})();


// ===========================================================================
// PROFİL (herkes, yalnızca kendi profili) + YETKİNLİK FORMU (15 bölüm, şema sunucudan)
// Form yalnızca kişinin kendisi ve owner'lar tarafından görülür — kural SUNUCUDA (admin/üye 403).
// ===========================================================================
const pfState = { schema: null, profile: null, form: null, timer: null, saving: null, dirty: false, tab: "form" };
const PF_STATUS = { none: ["Başlanmadı", "na"], draft: ["Taslak", "warn"], submitted: ["Gönderildi", "ok"] };
const fmtDay = (ts) => ts ? new Date(ts * 1000).toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—";

async function pfApi(url, opts = {}) {
  const r = await apiFetch(`${API_BASE}${url}`, { headers: { "Content-Type": "application/json" }, ...opts });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(apiErrorText(b, r.status)); e.status = r.status; throw e; }
  return b;
}
async function cfSchema() { if (!pfState.schema) pfState.schema = await pfApi("/api/competency/schema"); return pfState.schema; }

// --- Form çizici (düzenlenebilir / salt okunur) -----------------------------
function cfFieldHtml(f, a, sch, pre, ro) {
  const v = a[f.key];
  const lab = f.label ? `<div class="text-[13px] font-semibold mb-2">${esc(f.label)}</div>` : "";
  const lim = sch.limits;
  if (f.type === "text" || f.type === "textarea") {
    if (ro) return `<div>${lab}<div class="text-sm whitespace-pre-wrap break-words ${v ? "" : "text-secondary"}">${esc(v || "—")}</div></div>`;
    return `<div>${lab}${f.type === "text"
      ? `<input type="text" class="field w-full" data-k="${esc(f.key)}" maxlength="${lim.text}" value="${esc(v || "")}" placeholder="${esc(f.placeholder || "")}" aria-label="${esc(f.label)}">`
      : `<textarea class="field w-full !h-24 py-2" data-k="${esc(f.key)}" maxlength="${lim.textarea}" placeholder="${esc(f.placeholder || "")}" aria-label="${esc(f.label)}">${esc(v || "")}</textarea>`}</div>`;
  }
  if (f.type === "single" || f.type === "multi") {
    const sel = f.type === "single" ? [v].filter(Boolean) : (v || []);
    if (ro) return `<div>${lab}<div class="flex flex-wrap gap-1.5">${sel.length ? sel.map(o => `<span class="chip ok">${esc(o)}</span>`).join("") : '<span class="text-sm text-secondary">—</span>'}</div></div>`;
    const long = f.options.some(o => o.length > 32);
    return `<div>${lab}<div class="${long ? "grid grid-cols-1 sm:grid-cols-2 gap-2" : "flex flex-wrap gap-2"}" data-k="${esc(f.key)}" data-type="${f.type}" role="${f.type === "single" ? "radiogroup" : "group"}" aria-label="${esc(f.label)}">${f.options.map(o => `
      <label class="pf-opt ${long ? "block-opt" : ""}"><input type="${f.type === "single" ? "radio" : "checkbox"}" name="${pre}-${esc(f.key)}" value="${esc(o)}" ${sel.includes(o) ? "checked" : ""}><span>${esc(o)}</span></label>`).join("")}</div></div>`;
  }
  if (f.type === "ratings") {
    const lv = a.levels || {};
    return `<div class="flex flex-col">${f.items.map(it => {
      const n = lv[it.key];
      const right = ro ? `<span class="lv lv-${n || 0}">${n || "—"}</span><span class="text-xs text-secondary w-[70px]">${n ? esc(sch.levels[n]) : "boş"}</span>`
        : `<div class="pf-rate" role="radiogroup" aria-label="${esc(it.label)}">${[1, 2, 3, 4, 5].map(i => `<label title="${i} · ${esc(sch.levels[i])}"><input type="radio" name="${pre}-lv-${esc(it.key)}" data-lv="${esc(it.key)}" value="${i}" ${n === i ? "checked" : ""}>${i}</label>`).join("")}</div>`;
      return `<div class="pf-row"><div class="min-w-0 flex-1 basis-[220px]"><div class="text-[13.5px] font-medium">${esc(it.label)}</div>${it.desc ? `<div class="text-[11.5px] text-secondary">${esc(it.desc)}</div>` : ""}</div>
        <div class="flex items-center gap-2">${right}</div></div>`;
    }).join("")}</div>`;
  }
  if (f.type === "list") {
    const vals = v || [];
    if (ro) return `<div>${lab}${vals.length ? `<ol class="list-decimal pl-5 text-sm flex flex-col gap-1">${vals.map(x => `<li class="break-words">${esc(x)}</li>`).join("")}</ol>` : '<div class="text-sm text-secondary">—</div>'}</div>`;
    return `<div>${lab}<div class="flex flex-col gap-2" data-k="${esc(f.key)}" data-type="list">${Array.from({ length: f.max_items }, (_, i) => `
      <div class="flex items-center gap-2"><span class="text-xs text-secondary w-4 text-right">${i + 1}.</span><input type="text" class="field w-full !h-9" maxlength="${lim.list_item}" value="${esc(vals[i] || "")}" aria-label="${esc(f.label)} ${i + 1}"></div>`).join("")}</div></div>`;
  }
  if (f.type === "languages") {
    const langs = v && v.length ? v : (ro ? [] : [{ name: "İngilizce", cefr: "", note: "", ratings: {} }]);
    if (ro && !langs.length) return `<div class="text-sm text-secondary">—</div>`;
    const card = (e, idx) => `
      <div class="rounded-xl border border-hairline p-3 sm:p-4 cf-lang">
        ${ro ? `<div class="flex flex-wrap items-center gap-2"><span class="font-semibold break-words">${esc(e.name)}</span>${e.cefr ? `<span class="chip ok">${esc(e.cefr)}</span>` : ""}${e.note ? `<span class="text-xs text-secondary break-words">— ${esc(e.note)}</span>` : ""}</div>`
          : `<div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_140px_auto] gap-2 items-center">
              <input type="text" class="field !h-9 cf-lang-name" maxlength="40" value="${esc(e.name || "")}" placeholder="Dil (örn. Almanca)" aria-label="Dil adı">
              <select class="field !h-9 cf-lang-cefr" aria-label="Genel düzey"><option value="">Genel düzey</option>${sch.cefr.map(c => `<option ${e.cefr === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
              <button type="button" class="btn btn-outline btn-sm cf-lang-del">Kaldır</button></div>
             <input type="text" class="field !h-9 w-full mt-2 cf-lang-note" maxlength="${lim.text}" value="${esc(e.note || "")}" placeholder="Not (örn. 1688 / WeChat yazışması)" aria-label="Dil notu">`}
        <div class="mt-2">${sch.lang_skills.map(sk => {
          const n = (e.ratings || {})[sk.key];
          return `<div class="pf-row"><div class="text-[13px] min-w-0 flex-1 basis-[180px]">${esc(sk.label)}</div>${ro ? `<span class="lv lv-${n || 0}">${n || "—"}</span>`
            : `<div class="pf-rate" role="radiogroup" aria-label="${esc(sk.label)}">${[1, 2, 3, 4, 5].map(i => `<label title="${i} · ${esc(sch.levels[i])}"><input type="radio" name="${pre}-lang${idx}-${sk.key}" data-skill="${sk.key}" value="${i}" ${n === i ? "checked" : ""}>${i}</label>`).join("")}</div>`}</div>`;
        }).join("")}</div>
      </div>`;
    return `<div class="flex flex-col gap-3" data-k="${esc(f.key)}" data-type="languages">${langs.map(card).join("")}
      ${ro ? "" : `<button type="button" class="btn btn-outline btn-sm self-start cf-lang-add" ${langs.length >= sch.max_languages ? "disabled" : ""}><span class="material-symbols-outlined">add</span>Dil ekle</button>`}</div>`;
  }
  return "";
}

function cfRender(container, sch, answers, { readonly = false, prefix = "cf", progress = null } = {}) {
  const a = answers || {};
  container.innerHTML = sch.sections.map(s => {
    const done = progress ? progress.sections[s.key] : null;
    const legend = s.fields.some(f => f.type === "ratings") && !readonly
      ? `<div class="flex flex-wrap gap-1 text-[10.5px] text-secondary">${Object.entries(sch.levels).map(([n, l]) => `<span class="lv lv-${n} !h-5 !text-[10px]">${n}</span>${esc(l)}`).join(" ")}</div>` : "";
    return `<section class="card card-pad pf-sec" id="${prefix}-sec-${esc(s.key)}">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <h3 class="font-display font-semibold text-[16px] flex items-start gap-2 min-w-0"><span class="pf-no">${String(s.no).padStart(2, "0")}</span><span class="break-words">${esc(s.title)}</span></h3>
        ${done == null ? "" : `<span class="chip ${done ? "ok" : "na"} !text-[10px] cf-done" data-sec="${esc(s.key)}">${done ? "Tamam" : "Eksik"}</span>`}
      </div>
      ${s.intro ? `<p class="text-xs text-secondary mt-1">${esc(s.intro)}</p>` : ""}${legend ? `<div class="mt-2">${legend}</div>` : ""}
      <div class="flex flex-col gap-4 mt-3">${s.fields.map(f => cfFieldHtml(f, a, sch, prefix, readonly)).join("")}</div>
    </section>`;
  }).join("");
}

/** DOM'dan cevapları topla (tek doğruluk kaynağı ekran; sunucu ayrıca şemaya göre süzer). */
function cfCollect(container, sch) {
  const out = { levels: {} };
  sch.sections.forEach(s => s.fields.forEach(f => {
    if (f.type === "ratings") {
      f.items.forEach(it => { const c = container.querySelector(`input[data-lv="${CSS.escape(it.key)}"]:checked`); if (c) out.levels[it.key] = Number(c.value); });
      return;
    }
    const el = container.querySelector(`[data-k="${CSS.escape(f.key)}"]`);
    if (!el) return;
    if (f.type === "text" || f.type === "textarea") out[f.key] = el.value;
    else if (f.type === "single") out[f.key] = el.querySelector("input:checked")?.value || "";
    else if (f.type === "multi") out[f.key] = $$("input:checked", el).map(i => i.value);
    else if (f.type === "list") out[f.key] = $$("input", el).map(i => i.value.trim()).filter(Boolean);
    else if (f.type === "languages") out[f.key] = $$(".cf-lang", el).map(card => ({
      name: card.querySelector(".cf-lang-name").value.trim(), cefr: card.querySelector(".cf-lang-cefr").value,
      note: card.querySelector(".cf-lang-note").value,
      ratings: Object.fromEntries($$("input[data-skill]:checked", card).map(i => [i.dataset.skill, Number(i.value)])),
    })).filter(e => e.name);
  }));
  return out;
}

// --- Profil sayfası ---------------------------------------------------------
async function loadProfile() {
  const logged = !!currentUser.role;
  $("#pf-guest").style.display = logged ? "none" : "block";
  $("#pf-body").style.display = logged ? "block" : "none";
  if (!logged) return;
  const st = $("#pf-status"); st.textContent = "yükleniyor…"; st.className = "status-line mt-4 loading";
  try {
    const [p, sch, f] = await Promise.all([pfApi("/api/profile"), cfSchema(), pfApi("/api/competency/me")]);
    pfState.profile = p;
    pfRenderHeader(); pfRenderPersonal(); pfRenderSecurity();
    if (!pfState.dirty) { pfState.form = f; cfRender($("#pf-form"), sch, f.answers, { prefix: "pf", progress: f.progress }); }
    pfRenderFormMeta(); pfRenderNav();
    pfSelectTab(pfState.tab);
    npLoad();
    st.textContent = ""; st.className = "status-line mt-4";
  } catch (err) { st.textContent = `Hata: ${err.message}`; st.className = "status-line mt-4 error"; }
}

function pfRenderHeader() {
  const p = pfState.profile;
  $("#pf-avatar").textContent = initials(p.name || p.email);
  $("#pf-name").textContent = p.name || "(ad girilmemiş)";
  $("#pf-sub").textContent = [p.title, p.username ? "@" + p.username : "", p.email].filter(Boolean).join(" • ");
  $("#pf-teams").innerHTML = `<span class="text-xs text-secondary">Ekipler:</span>` + (p.teams.length
    ? p.teams.map(t => `<span class="chip na">${esc(t.name)}</span>`).join("") : `<span class="chip na">Ekip dışı</span>`);
  $("#pf-map-btn").style.display = p.role === "owner" ? "" : "none";
}

function pfRenderFormMeta() {
  const f = pfState.form; if (!f) return;
  const [label, cls] = PF_STATUS[f.status] || PF_STATUS.none;
  const edited = f.status === "submitted" && f.updated_at && f.submitted_at && f.updated_at > f.submitted_at + 1;
  $("#pf-form-chip").textContent = f.status === "submitted" ? `${label} · ${fmtDay(f.submitted_at)}` : label;
  $("#pf-form-chip").className = `chip ${cls}`;
  $("#pf-form-bar").style.width = `${(f.progress.done / f.progress.total) * 100}%`;
  $("#pf-form-count").textContent = `${f.progress.done} / ${f.progress.total} bölüm tamam${edited ? " · gönderimden sonra düzenlendi" : ""}`;
  $("#pf-nav-count").textContent = `${f.progress.done} / ${f.progress.total}`;
  $("#pf-submit").innerHTML = `<span class="material-symbols-outlined">send</span>${f.status === "submitted" ? "Tekrar Gönder" : "Formu Gönder"}`;
  $$("#pf-form .cf-done").forEach(ch => { const d = f.progress.sections[ch.dataset.sec]; ch.textContent = d ? "Tamam" : "Eksik"; ch.className = `chip ${d ? "ok" : "na"} !text-[10px] cf-done`; });
  $$("#pf-nav a").forEach(a => { const d = f.progress.sections[a.dataset.sec]; a.querySelector(".pf-nav-ic").textContent = d ? "✓" : "○"; a.classList.toggle("text-primary", !!d); });
}

function pfRenderNav() {
  const sch = pfState.schema;
  $("#pf-nav").innerHTML = sch.sections.map(s => `<a href="#pf-sec-${esc(s.key)}" data-sec="${esc(s.key)}" class="flex items-start gap-2 rounded-md px-2 py-1 hover:bg-surface-container-low">
    <span class="pf-nav-ic w-3 shrink-0">○</span><span class="min-w-0">${String(s.no).padStart(2, "0")} · ${esc(s.title)}</span></a>`).join("");
  $$("#pf-nav a").forEach(a => a.addEventListener("click", (e) => { e.preventDefault(); document.getElementById(`pf-sec-${a.dataset.sec}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); }));
  pfRenderFormMeta();
}

function pfRenderPersonal() {
  const p = pfState.profile;
  $("#pf-first").value = p.first_name; $("#pf-last").value = p.last_name; $("#pf-username").value = p.username;
  $("#pf-title").value = p.title; $("#pf-phone").value = p.phone;
  const ownerTitle = currentUser.role === "owner";   // unvanı owner atar (sunucu da denetler)
  $("#pf-title").readOnly = !ownerTitle; $("#pf-title").classList.toggle("bg-surface-container-low", !ownerTitle);
  $("#pf-title-note").style.display = ownerTitle ? "none" : "";
  if (!ownerTitle && !p.title) $("#pf-title").placeholder = "Henüz atanmadı";
  $("#pf-teams-field").innerHTML = p.teams.length ? p.teams.map(t => `<span class="chip na">${esc(t.name)}</span>`).join("") : `<span class="chip na">Ekip dışı</span>`;
}

function pfRenderSecurity() {
  const p = pfState.profile;
  $("#pf-email").textContent = p.email; $("#pf-role").textContent = ROLE_LABEL[p.role] || p.role; $("#pf-created").textContent = fmtDay(p.created_at);
}

function pfSelectTab(tab) {
  pfState.tab = tab;
  $$("#pf-tabs .tab-btn").forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); });
  $$("#view-profile .pf-pane").forEach(p => { p.style.display = p.id === `pf-pane-${tab}` ? "" : "none"; });
}

// Otomatik taslak kaydı (değişiklikten ~0,9 sn sonra; kayıt sürerken gelen değişiklik ardından kaydedilir)
function pfScheduleSave() {
  pfState.dirty = true;
  $("#pf-save-state").textContent = "Değişiklik var — kaydediliyor…";
  clearTimeout(pfState.timer);
  pfState.timer = setTimeout(pfSave, 900);
}
async function pfSave() {
  clearTimeout(pfState.timer);
  if (pfState.saving) { await pfState.saving; if (!pfState.dirty) return; }
  pfState.dirty = false;
  const answers = cfCollect($("#pf-form"), pfState.schema);
  pfState.saving = (async () => {
    try {
      const f = await pfApi("/api/competency/me", { method: "PUT", body: JSON.stringify({ answers }) });
      pfState.form = f; pfRenderFormMeta();
      $("#pf-save-state").textContent = `Taslak kaydedildi · ${new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" })}`;
    } catch (err) { pfState.dirty = true; $("#pf-save-state").textContent = `Kaydedilemedi: ${err.message}`; }
  })();
  await pfState.saving; pfState.saving = null;
  if (pfState.dirty) pfScheduleSave();
}

// --- Bildirim Ayarları (GET/PUT /api/notification-prefs — yalnızca kendi ayarın) ---
async function npLoad() {
  const intro = $("#np-intro"), box = $("#np-groups");
  try {
    const d = await pfApi("/api/notification-prefs");
    const p = d.prefs;
    intro.textContent = !d.email_enabled ? "E-posta servisi henüz yapılandırılmadı — ayarların kaydedilir, servis açılınca geçerli olur."
      : !d.email_verified ? `E-postan (${d.email}) doğrulanmadığı için şu an e-posta gönderilmiyor.`
      : `E-postalar ${d.email} adresine gider.`;
    box.innerHTML = `<legend class="text-[13px] font-semibold mb-1">Anlık e-posta gönderilsin:</legend>` + Object.entries(d.groups)
      .filter(([g]) => g !== "report" || d.is_staff)
      .map(([g, label]) => `<label class="pf-check"><input type="checkbox" data-g="${esc(g)}" ${p.instant[g] ? "checked" : ""}><span>${esc(label)}</span></label>`).join("");
    $("#np-off").checked = p.email_off; $("#np-weekly").checked = p.weekly;
    const sl = d.slack || {}, sbox = $("#np-slack");
    sbox.style.display = sl.enabled ? "" : "none";
    if (sl.enabled) {
      $("#np-slack-intro").textContent = sl.disabled_by_owner ? "Owner Slack bildirimlerini senin için kapattı."
        : sl.dm_enabled === false ? "Slack DM'leri owner tarafından şu an kapalı — tercihlerin kaydedilir."
        : sl.linked === false ? "Slack hesabın henüz eşleşmedi: Slack'teki e-postan paneldeki doğrulanmış e-postanla aynı olmalı (ya da owner Ekip Yönetimi → Slack'ten eşleştirir)."
        : sl.linked === null ? "Slack'e şu an ulaşılamadı — tercihlerin yine kaydedilir."
        : `Slack hesabın eşleşti.${sl.two_way ? " DM'deki bir bildirimi Slack'te yanıtlarsan cevabın panelde o başlığa eklenir." : ""}${sl.channel_name ? ` Forum paylaşımları ve ders hatırlatmaları #${sl.channel_name} kanalına gider.` : ""}`;
      $("#np-slack-groups").innerHTML = `<legend class="text-[13px] font-semibold mb-1">Slack DM'i gönderilsin:</legend>` + Object.entries(sl.groups || {})
        .filter(([g]) => g !== "report" || d.is_staff)
        .map(([g, label]) => `<label class="pf-check"><input type="checkbox" data-sg="${esc(g)}" ${(p.slack || {})[g] !== false ? "checked" : ""}><span>${esc(label)}</span></label>`).join("");
      $("#np-slack-off").checked = !!p.slack_off;
    }
    npState.slack = !!sl.enabled;
    npSyncDisabled();
  } catch (err) { intro.textContent = `Yüklenemedi: ${err.message}`; }
}
const npState = { slack: false };
function npSyncDisabled() {
  const off = $("#np-off").checked;
  $$("#np-groups input, #np-weekly").forEach(i => { i.disabled = off; });
  const soff = $("#np-slack-off").checked;
  $$("#np-slack-groups input").forEach(i => { i.disabled = soff; });
}

(function initProfile() {
  if (!$("#view-profile")) return;
  $("#np-off").addEventListener("change", npSyncDisabled);
  $("#np-slack-off").addEventListener("change", npSyncDisabled);
  $("#np-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#np-msg"), instant = {};
    $$("#np-groups input[data-g]").forEach(i => { instant[i.dataset.g] = i.checked; });
    try {
      const body = { instant, weekly: $("#np-weekly").checked, email_off: $("#np-off").checked };
      if (npState.slack) {   // Slack bölümü görünmüyorsa gönderilmez → sunucu kayıtlı Slack tercihini korur
        body.slack = {}; $$("#np-slack-groups input[data-sg]").forEach(i => { body.slack[i.dataset.sg] = i.checked; });
        body.slack_off = $("#np-slack-off").checked;
      }
      await pfApi("/api/notification-prefs", { method: "PUT", body: JSON.stringify(body) });
      msg.className = "text-xs text-primary"; msg.textContent = "Kaydedildi.";
    } catch (err) { msg.className = "text-xs text-error"; msg.textContent = err.message; }
  });
  $$("#pf-tabs .tab-btn").forEach(b => b.addEventListener("click", () => pfSelectTab(b.dataset.tab)));
  const form = $("#pf-form");
  form.addEventListener("input", (e) => { if (e.target.matches("input[type=text], textarea")) pfScheduleSave(); });
  form.addEventListener("change", (e) => { if (e.target.matches("input[type=radio], input[type=checkbox], select")) pfScheduleSave(); });
  form.addEventListener("click", (e) => {
    const add = e.target.closest(".cf-lang-add"), del = e.target.closest(".cf-lang-del");
    if (!add && !del) return;
    const box = form.querySelector("[data-type=languages]");
    if (del) del.closest(".cf-lang").remove();
    if (add) {
      // yeni boş dil kartı (radyo adları benzersiz olsun diye ayrı önek)
      const t = document.createElement("div");
      const f = pfState.schema.sections.find(s => s.key === "languages").fields[0];
      t.innerHTML = cfFieldHtml(f, { languages: [{ name: "", cefr: "", note: "", ratings: {} }] }, pfState.schema, `pfn${Date.now()}`, false);
      const card = t.querySelector(".cf-lang");
      add.before(card);
      card.querySelector(".cf-lang-name").focus();
    }
    box.querySelector(".cf-lang-add").disabled = $$(".cf-lang", box).length >= pfState.schema.max_languages;
    pfScheduleSave();
  });
  $("#pf-submit").addEventListener("click", async () => {
    const btn = $("#pf-submit");
    if (pfState.dirty || pfState.saving) await pfSave();
    const pr = pfState.form?.progress;
    if (pr && pr.done < pr.total && !confirm(`${pr.total - pr.done} bölüm henüz eksik. Form yine de gönderilsin mi? (Gönderdikten sonra da düzenleyebilirsin.)`)) return;
    btn.disabled = true;
    try {
      pfState.form = await pfApi("/api/competency/me/submit", { method: "POST" });
      pfRenderFormMeta();
      $("#pf-save-state").textContent = `Form gönderildi · ${fmtDay(pfState.form.submitted_at)}`;
    } catch (err) { $("#pf-save-state").textContent = `Gönderilemedi: ${err.message}`; }
    finally { btn.disabled = false; }
  });
  window.addEventListener("beforeunload", (e) => { if (pfState.dirty) { pfSave(); e.preventDefault(); e.returnValue = ""; } });
  $("#pf-personal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#pf-personal-msg");
    const body = { first_name: $("#pf-first").value, last_name: $("#pf-last").value, username: $("#pf-username").value,
                   title: $("#pf-title").value, phone: $("#pf-phone").value };
    if (!body.first_name.trim() || !body.last_name.trim()) { msg.textContent = "Ad ve soyad zorunlu."; msg.className = "text-xs text-error"; return; }
    try {
      pfState.profile = await pfApi("/api/profile", { method: "PUT", body: JSON.stringify(body) });
      pfRenderHeader(); pfRenderPersonal();
      msg.textContent = "Kaydedildi."; msg.className = "text-xs text-primary";
      await checkAuthStatus();   // üst çubuktaki ad
    } catch (err) { msg.textContent = err.message; msg.className = "text-xs text-error"; }
  });
  $("#pf-pass-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#pf-pass-msg"), cur = $("#pf-pass-cur").value, n1 = $("#pf-pass-new").value, n2 = $("#pf-pass-new2").value;
    const fail = (t) => { msg.textContent = t; msg.className = "text-xs text-error"; };
    if (!cur || !n1) return fail("Mevcut ve yeni şifre gerekli.");
    if (n1.length < 6) return fail("Yeni şifre en az 6 karakter olmalı.");
    if (n1 !== n2) return fail("Yeni şifreler eşleşmiyor.");
    try {
      await pfApi("/api/profile/password", { method: "POST", body: JSON.stringify({ current_password: cur, new_password: n1 }) });
      ["#pf-pass-cur", "#pf-pass-new", "#pf-pass-new2"].forEach(s => { $(s).value = ""; });
      msg.textContent = "Şifre değiştirildi; diğer oturumların kapatıldı."; msg.className = "text-xs text-primary";
    } catch (err) { fail(err.message); }
  });
  $("#pf-email-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#pf-email-msg"), neu = $("#pf-email-new").value.trim(), pw = $("#pf-email-pass").value;
    const fail = (t) => { msg.textContent = t; msg.className = "text-xs text-error"; };
    if (!neu || !pw) return fail("Yeni e-posta ve mevcut şifre gerekli.");
    const btn = e.submitter || $("#pf-email-form button[type=submit]"); btn.disabled = true;
    try {
      const r = await pfApi("/api/profile/email", { method: "POST", body: JSON.stringify({ new_email: neu, current_password: pw }) });
      $("#pf-email-new").value = ""; $("#pf-email-pass").value = "";
      msg.className = "text-xs text-primary";
      msg.textContent = `Giriş e-postan ${r.email} olarak değiştirildi — bundan sonra bu adresle giriş yap.`;
      pfState.profile = await pfApi("/api/profile"); pfRenderHeader(); pfRenderSecurity();
      await checkAuthStatus();
    } catch (err) { fail(err.message); }
    finally { btn.disabled = false; }
  });
  $("#pf-map-btn").addEventListener("click", () => { tgState.tab = "skills"; showView("team"); });
})();

// --- Salt okunur form penceresi (owner: Yetenek Haritası'ndan; kişi: kendisi) ---
async function openCompetencyModal(userId) {
  const m = $("#cf-modal"), body = $("#cf-modal-body");
  m.style.display = "flex"; body.innerHTML = `<div class="status-line loading">yükleniyor…</div>`;
  $("#cf-modal-title").textContent = ""; $("#cf-modal-sub").textContent = ""; $("#cf-modal-avatar").textContent = "";
  try {
    const [sch, d] = await Promise.all([cfSchema(), pfApi(`/api/competency/users/${encodeURIComponent(userId)}`)]);
    const [label] = PF_STATUS[d.status] || PF_STATUS.none;
    $("#cf-modal-avatar").textContent = initials(d.user.name || d.user.email);
    $("#cf-modal-title").textContent = d.user.name || d.user.email || "—";
    $("#cf-modal-sub").textContent = [d.user.title, d.user.email, d.user.teams.map(t => t.name).join(", ") || "Ekip dışı",
      `${label}${d.submitted_at ? " · " + fmtDay(d.submitted_at) : ""} · ${d.progress.done}/${d.progress.total} bölüm`].filter(Boolean).join(" • ");
    body.innerHTML = `<div class="text-xs text-secondary">Bu formu yalnızca kişinin kendisi ve panel yöneticileri (owner) görebilir.</div><div id="cf-modal-form" class="flex flex-col gap-4"></div>`;
    cfRender($("#cf-modal-form"), sch, d.answers, { readonly: true, prefix: "cfm", progress: d.progress });
  } catch (err) { body.innerHTML = `<div class="status-line error">Hata: ${esc(err.message)}</div>`; }
}
(function initCfModal() {
  const m = $("#cf-modal"); if (!m) return;
  const close = () => { m.style.display = "none"; };
  $("#cf-modal-close").addEventListener("click", close);
  m.addEventListener("click", (e) => { if (e.target === m) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && m.style.display === "flex") close(); });
})();

// --- Yetenek Haritası (Ekip Yönetimi sekmesi, yalnızca owner) ---------------
const skState = { team: "all", field: "", min: "" };
async function skLoad() {
  const st = $("#tm-status"); st.textContent = "yükleniyor…"; st.className = "status-line mt-4 loading";
  const params = new URLSearchParams({ team: skState.team || "all" });
  if (skState.field) params.set("field", skState.field);
  if (skState.min) params.set("min_level", skState.min);
  try {
    const d = await pfApi(`/api/skills/map?${params}`);
    skRender(d);
    st.textContent = ""; st.className = "status-line mt-4";
  } catch (err) { st.textContent = `Hata: ${err.message}`; st.className = "status-line mt-4 error"; }
}
function skRender(d) {
  // filtre seçenekleri (seçimi koru)
  $("#sk-team").innerHTML = `<option value="all">Tüm ekipler</option>` + d.teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("") + `<option value="none">Ekip dışı</option>`;
  $("#sk-team").value = skState.team;
  $("#sk-field").innerHTML = `<option value="">Tüm alanlar</option>` + d.sections.map(s => `<optgroup label="${esc(String(s.no).padStart(2, "0") + " · " + s.title)}">
      <option value="s:${esc(s.key)}">— ${esc(s.title)} (bölümün tümü)</option>
      ${d.all_fields.filter(f => f.section_key === s.key).map(f => `<option value="${esc(f.key)}">${esc(f.label)}</option>`).join("")}</optgroup>`).join("");
  $("#sk-field").value = skState.field;
  $("#sk-min").value = skState.min;
  $("#sk-legend").innerHTML = Object.entries(d.levels).map(([n, l]) => `<span class="inline-flex items-center gap-1"><span class="lv lv-${n}">${n}</span>${esc(l)}</span>`).join("");
  $("#sk-count").textContent = `· ${fmtNum(d.rows.length)} kişi`;
  const min = d.filters.min_level;
  const head = `<thead><tr><th class="l sk-name">Kişi</th>${d.fields.map(f => `<th class="sk-f" title="${esc(f.section_title + " — " + f.label)}">${esc(f.label)}</th>`).join("")}</tr></thead>`;
  const rows = d.rows.map(r => `<tr><td class="l sk-name"><button type="button" class="sk-open text-left font-medium text-primary hover:underline break-words" data-id="${esc(r.id)}">${esc(r.name)}</button>
      ${r.title ? `<div class="text-[11px] text-primary truncate" title="${esc(r.title)}">${esc(r.title)}</div>` : ""}
      <div class="text-[11px] text-secondary truncate" title="${esc(r.teams.join(", "))}">${esc(r.teams.join(", ") || "Ekip dışı")}</div></td>
      ${d.fields.map(f => { const n = r.levels[f.key]; return `<td class="${min && (n || 0) < min ? "sk-dim" : ""}"><span class="lv lv-${n || 0}" title="${esc(f.label)}: ${n ? n + " · " + esc(d.levels[n]) : "boş"}">${n || "—"}</span></td>`; }).join("")}</tr>`).join("");
  $("#sk-table").innerHTML = head + `<tbody>${rows || `<tr><td class="l muted !py-6" colspan="${d.fields.length + 1}">Filtreye uyan, formunu göndermiş kişi yok.</td></tr>`}</tbody>`;
  $("#sk-pending-count").textContent = `· ${fmtNum(d.pending.length)} kişi`;
  $("#sk-pending").innerHTML = d.pending.length ? d.pending.map(p => `<div class="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0"><button type="button" class="sk-open text-left font-medium text-primary hover:underline break-words" data-id="${esc(p.id)}">${esc(p.name)}</button>
        <div class="text-[11px] text-secondary">${esc(p.teams.join(", ") || "Ekip dışı")}</div></div>
      <span class="chip ${p.status === "draft" ? "warn" : "na"}">${p.status === "draft" ? `Taslak · ${p.progress.done}/${p.progress.total} bölüm` : "Başlamadı"}</span></div>`).join("")
    : `<div class="px-5 py-6 text-sm text-secondary">Bu filtrede herkes formunu göndermiş.</div>`;
  $$("#tg-pane-skills .sk-open").forEach(b => b.addEventListener("click", () => openCompetencyModal(Number(b.dataset.id))));
}
(function initSkills() {
  if (!$("#sk-filters")) return;
  $("#sk-team").addEventListener("change", (e) => { skState.team = e.target.value; skLoad(); });
  $("#sk-field").addEventListener("change", (e) => { skState.field = e.target.value; skLoad(); });
  $("#sk-min").addEventListener("change", (e) => { skState.min = e.target.value; skLoad(); });
})();

// ===========================================================================
// TOPLULUK & FORUM — giriş yapmış herkes. MCP çağrısı YOK. Görünürlük kuralları SUNUCUDA
// ("Sadece ekip üyeleri" başlıkları ekip dışına hiçbir uçta dönmez). Metin düz metin:
// her parça esc() ile kaçırılır, yalnızca http/https linkleri <a rel="noopener noreferrer nofollow"> olur.
// ===========================================================================
const fmState = { tab: "all", saved: false, cat: null, tag: null, q: "", page: 1, meta: null, current: null, editing: null, timer: null,
                  focusReply: null, edAnalysis: null, edPicker: null };
const FM_KIND_CLASS = { question: "na", discussion: "warn", bulletin: "ok" };
const FM_URL_RE = /(https?:\/\/[^\s<>"'`]+)/g;

/** Düz metni güvenli HTML'e çevirir: kaçırma + otomatik bağlantı (yalnızca http/https). */
// --- Forum metni: sunucu DÜZ METİN saklar; burada her parça esc() ile kaçırılıp küçük bir biçim alt kümesi
// uygulanır: http/https bağlantı, @kullanıcıadı, **kalın**, `kod`, ``` kod bloğu ```, "- " / "1. " listeler.
// HTML ya da javascript: bağlantısı asla üretilmez.
const FM_MENTION_RE = /(?<![\w@./])@([a-z0-9][a-z0-9._-]{1,28}[a-z0-9])/gi;
function fmLink(part) {
  const m = part.match(/^(.*?)([.,;:!?)\]]*)$/);   // cümle sonu noktalaması linke dahil olmasın
  const url = m[1], tail = m[2];
  let ok = false;
  try { const u = new URL(url); ok = u.protocol === "http:" || u.protocol === "https:"; } catch { ok = false; }
  return ok ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow" class="text-primary underline break-all">${esc(url)}</a>${esc(tail)}` : esc(part);
}
function forumText(text) {   // satır içi: `kod` parçaları dokunulmadan, diğerlerinde bağlantı / kalın / bahsetme
  return String(text ?? "").split(/(`[^`\n]+`)/g).map((seg, i) => {
    if (i % 2 === 1) return `<code class="fm-code">${esc(seg.slice(1, -1))}</code>`;
    return seg.split(FM_URL_RE).map((part, j) => {
      if (j % 2 === 1) return fmLink(part);
      return esc(part).replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "<strong>$1</strong>")
        .replace(FM_MENTION_RE, '<span class="fm-mention">@$1</span>');
    }).join("");
  }).join("");
}
function forumRich(text) {
  const out = [], lines = String(text ?? "").split("\n");
  let para = [], list = null, code = null;
  const flushPara = () => { if (para.length) { out.push(`<div class="fm-p">${para.map(forumText).join("\n")}</div>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag} class="fm-${list.tag}">${list.items.map(x => `<li>${forumText(x)}</li>`).join("")}</${list.tag}>`); list = null; } };
  for (const line of lines) {
    if (code) {
      if (/^\s*```\s*$/.test(line)) { out.push(`<pre class="fm-pre"><code>${esc(code.join("\n"))}</code></pre>`); code = null; }
      else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flushPara(); flushList(); code = []; continue; }
    const ul = line.match(/^\s*[-*•]\s+(.*)$/), ol = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/);
    if (ul || ol) {
      const tag = ul ? "ul" : "ol";
      flushPara();
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push((ul || ol)[1]);
      continue;
    }
    flushList();
    para.push(line);
  }
  if (code) out.push(`<pre class="fm-pre"><code>${esc(code.join("\n"))}</code></pre>`);   // kapanmamış blok
  flushPara(); flushList();
  return out.join("");
}
/** Kart/özet metni: biçim işaretlerini at (önizlemede ** ve ``` görünmesin) */
const fmPlain = (s) => String(s ?? "").replace(/```/g, "").replace(/\*\*/g, "").replace(/`/g, "");

// --- Görseller: GET /api/forum/images/{id} yetkili istek ister → blob URL (önbellekli) ---
const fmImgCache = new Map();
async function fmImgUrl(id) {
  if (!fmImgCache.has(id)) {
    fmImgCache.set(id, (async () => {
      const r = await apiFetch(`${API_BASE}/api/forum/images/${encodeURIComponent(id)}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return URL.createObjectURL(await r.blob());
    })().catch(err => { fmImgCache.delete(id); throw err; }));
  }
  return fmImgCache.get(id);
}
const fmImagesHtml = (ids) => ids?.length ? `<div class="fm-imgs">${ids.map(id => `<button type="button" class="fm-img-open" data-img="${esc(id)}" aria-label="Görseli büyüt"><img class="fm-img" data-fm-img="${esc(id)}" alt=""></button>`).join("")}</div>` : "";
function fmHydrateImages(root) {
  $$("img[data-fm-img]", root).forEach(img => {
    fmImgUrl(Number(img.dataset.fmImg)).then(u => { img.src = u; }).catch(() => { img.alt = "görsel yüklenemedi"; });
  });
  $$(".fm-img-open", root).forEach(b => b.addEventListener("click", async () => {
    try {
      const u = await fmImgUrl(Number(b.dataset.img));
      const lb = document.createElement("div");
      lb.className = "fm-lightbox"; lb.setAttribute("role", "dialog"); lb.innerHTML = `<img src="${esc(u)}" alt="">`;
      const close = () => { lb.remove(); document.removeEventListener("keydown", onKey); };
      const onKey = (e) => { if (e.key === "Escape") close(); };
      lb.addEventListener("click", close); document.addEventListener("keydown", onKey);
      document.body.appendChild(lb);
    } catch { /* görsel yüklenemedi */ }
  }));
}

/** Görsel seçici: istemcide küçültür (en fazla 1600 px, WebP/JPEG), POST /api/forum/images, kimlikleri tutar. */
const FM_IMG_MAX_SIDE = 1600;
async function fmCompress(file, maxBytes) {
  if (file.type === "image/gif" && file.size <= maxBytes) return file;   // hareketli GIF'i bozma
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, FM_IMG_MAX_SIDE / Math.max(bmp.width, bmp.height));
  const cv = document.createElement("canvas");
  cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
  cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
  for (const q of [0.85, 0.72, 0.6, 0.45]) {
    let blob = await new Promise(res => cv.toBlob(res, "image/webp", q));
    if (!blob || blob.type !== "image/webp") blob = await new Promise(res => cv.toBlob(res, "image/jpeg", q));
    if (blob && blob.size <= maxBytes) return blob;
  }
  throw new Error("Görsel çok büyük — daha küçük bir görsel deneyin.");
}
const fmToDataUrl = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
function fmImagePicker(box, initialIds = []) {
  const lim = fmState.meta?.limits || { images_per_post: 4, image_max_bytes: 1500000 };
  let ids = [...initialIds], busy = 0;
  const render = () => {
    box.innerHTML = `<div class="flex flex-wrap items-center gap-2">
      ${ids.map(id => `<div class="fm-thumb"><img class="fm-img !w-24 !h-[72px]" data-fm-img="${esc(id)}" alt=""><button type="button" class="fm-img-rm" data-id="${esc(id)}" aria-label="Görseli kaldır"><span class="material-symbols-outlined !text-[14px]">close</span></button></div>`).join("")}
      ${ids.length < lim.images_per_post ? `<label class="btn btn-outline btn-sm cursor-pointer"><span class="material-symbols-outlined">add_photo_alternate</span>${busy ? "yükleniyor…" : "Görsel ekle"}
        <input type="file" class="hidden" accept="image/png,image/jpeg,image/gif,image/webp" multiple></label>` : ""}
      <span class="fm-img-msg text-[11px] text-error"></span></div>`;
    $$("img[data-fm-img]", box).forEach(img => fmImgUrl(Number(img.dataset.fmImg)).then(u => { img.src = u; }).catch(() => {}));
    $$(".fm-img-rm", box).forEach(b => b.addEventListener("click", () => { ids = ids.filter(x => x !== Number(b.dataset.id)); render(); }));
    box.querySelector("input[type=file]")?.addEventListener("change", (e) => { add([...e.target.files]); });
  };
  const add = async (files) => {
    const msg = () => box.querySelector(".fm-img-msg");
    for (const f of files.filter(f => /^image\/(png|jpeg|gif|webp)$/.test(f.type))) {
      if (ids.length + busy >= lim.images_per_post) { if (msg()) msg().textContent = `En fazla ${lim.images_per_post} görsel.`; break; }
      busy++; render();
      try {
        const blob = await fmCompress(f, lim.image_max_bytes);
        const r = await fmApi("/api/forum/images", { method: "POST", body: JSON.stringify({ data: await fmToDataUrl(blob) }) });
        ids.push(r.id);
      } catch (err) { busy--; render(); if (msg()) msg().textContent = err.message; continue; }
      busy--; render();
    }
  };
  render();
  return { ids: () => [...ids], add, busy: () => busy > 0 };
}

/** @bahsetme önerisi (GET /api/forum/people). Yazı imlecinden önceki "@parça" ile tetiklenir; ok/Enter/Tab/Esc. */
function fmMentionAttach(ta, picker = null) {
  const host = ta.parentElement;
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  let pop = null, items = [], active = 0, seq = 0, timer = null;
  const close = () => { pop?.remove(); pop = null; items = []; };
  const query = () => { const m = ta.value.slice(0, ta.selectionStart).match(/(?:^|[\s(])@([a-z0-9._-]{0,30})$/i); return m ? m[1] : null; };
  const pick = (u) => {
    const pos = ta.selectionStart, before = ta.value.slice(0, pos).replace(/@[a-z0-9._-]{0,30}$/i, `@${u} `);
    ta.value = before + ta.value.slice(pos); ta.selectionStart = ta.selectionEnd = before.length;
    close(); ta.focus(); ta.dispatchEvent(new Event("input"));
  };
  const draw = () => {
    if (!items.length) { close(); return; }
    if (!pop) { pop = document.createElement("div"); pop.className = "fm-mention-pop"; host.appendChild(pop); }
    pop.style.top = `${ta.offsetTop + ta.offsetHeight + 4}px`; pop.style.left = `${ta.offsetLeft}px`;
    pop.innerHTML = items.map((p, i) => `<button type="button" class="${i === active ? "active" : ""}" data-u="${esc(p.username)}"><b>@${esc(p.username)}</b> <span class="text-secondary">· ${esc(p.name)}</span></button>`).join("");
    $$("button", pop).forEach(b => b.addEventListener("mousedown", (e) => { e.preventDefault(); pick(b.dataset.u); }));
  };
  ta.addEventListener("input", () => {
    const q = query();
    if (q === null) { close(); return; }
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const my = ++seq;
      try { const d = await fmApi(`/api/forum/people?q=${encodeURIComponent(q)}`); if (my !== seq) return; items = d.people; active = 0; draw(); }
      catch { close(); }
    }, 180);
  });
  ta.addEventListener("keydown", (e) => {
    if (!pop) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); active = (active + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; draw(); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(items[active].username); }
    else if (e.key === "Escape") { e.stopPropagation(); close(); }
  });
  ta.addEventListener("blur", () => setTimeout(close, 150));
  if (picker) ta.addEventListener("paste", (e) => {   // panodan görsel yapıştırma
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); picker.add(files); }
  });
}
const fmUsernameHint = () => fmState.meta && !fmState.meta.has_username
  ? `<span class="text-[11px] text-secondary">Senden bahsedilebilmesi için <button type="button" class="text-primary hover:underline fm-go-profile">Profilim</button>'den kullanıcı adı belirle.</span>` : "";
function fmAgo(ts) {
  if (!ts) return "";
  const d = Math.max(0, Date.now() / 1000 - ts);
  if (d < 60) return "az önce";
  if (d < 3600) return `${Math.floor(d / 60)} dk önce`;
  if (d < 86400) return `${Math.floor(d / 3600)} saat önce`;
  if (d < 2 * 86400) return "dün";
  if (d < 7 * 86400) return `${Math.floor(d / 86400)} gün önce`;
  return fmtDay(ts);
}
function fmAuthorHtml(a, ts, extra = "") {
  return `<div class="flex items-center gap-2.5 min-w-0">
    <span class="pf-avatar !w-9 !h-9 !text-[12px] shrink-0">${esc(initials(a.name))}</span>
    <div class="min-w-0"><div class="flex flex-wrap items-center gap-1.5"><span class="font-semibold text-[14px] break-words">${esc(a.name)}</span>${a.title ? `<span class="chip ok !text-[10px] max-w-[200px] truncate" title="${esc(a.title)}">${esc(a.title)}</span>` : ""}</div>
      <div class="text-[11px] text-secondary">${esc(fmAgo(ts))}${extra}</div></div></div>`;
}
function fmBadges(t) {
  return [
    t.pinned ? `<span class="chip warn !text-[10px]"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">push_pin</span>Sabit</span>` : "",
    t.locked ? `<span class="chip na !text-[10px]"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">lock</span>Kilitli</span>` : "",
    t.visibility === "team" ? `<span class="chip na !text-[10px]" title="Hiçbir ekipte olmayanlar göremez">Sadece ekip</span>` : "",
    t.solved ? `<span class="chip ok !text-[10px]"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">check_circle</span>Çözüldü</span>`
      : `<span class="chip ${FM_KIND_CLASS[t.kind] || "na"} !text-[10px]">${esc(t.kind_label)}</span>`,
  ].join("");
}
const fmTagsHtml = (tags) => tags.length ? `<div class="flex flex-wrap gap-1.5">${tags.map(g => `<button type="button" class="chip na !text-[11px] fm-tag" data-tag="${esc(g)}">#${esc(g)}</button>`).join("")}</div>` : "";

async function fmApi(url, opts = {}) { return pfApi(url, opts); }
function fmSetStatus(el, text, cls = "") { el.textContent = text; el.className = `status-line ${cls}`.trim(); }

async function loadForum() {
  const logged = !!currentUser.role;
  $("#fm-guest").style.display = logged ? "none" : "block";
  $("#fm-body").style.display = logged ? "block" : "none";
  if (!logged) return;
  const m = location.hash.match(/^#forum\/(\d+)$/);
  const pending = fmState.pendingOpen; fmState.pendingOpen = null;
  await fmLoadMeta();
  if (pending) return fmOpen(pending.id, true, pending.reply);
  if (m) return fmOpen(Number(m[1]), false);
  fmShowList();
  await fmLoadList();
}

async function fmLoadMeta() {
  try { fmState.meta = await fmApi("/api/forum/meta"); fmRenderMeta(); }
  catch (err) { fmSetStatus($("#fm-status"), `Hata: ${err.message}`, "error"); }
}

function fmRenderMeta() {
  const m = fmState.meta;
  $("#fm-stat-total").textContent = fmtNum(m.stats.total);
  $("#fm-stat-solved").textContent = fmtNum(m.stats.solved);
  $("#fm-bulletins").innerHTML = m.bulletins.length ? m.bulletins.map(b => `
    <button type="button" class="text-left rounded-xl border border-hairline p-3 hover:bg-surface-container-low fm-open min-w-0" data-id="${esc(b.id)}">
      <div class="eyebrow text-primary truncate">${esc(b.category.name)}</div>
      <div class="text-[13px] font-semibold mt-1 line-clamp-2 break-words">${esc(b.title)}</div>
      <div class="text-[11px] text-secondary mt-1">${fmtNum(b.reply_count)} cevap • ${esc(fmAgo(b.created_at))}</div></button>`).join("")
    : `<div class="text-sm text-secondary md:col-span-3">Henüz bülten yok. Güncel bir bilgiyi "Bülten" türünde paylaşabilirsin.</div>`;
  const total = m.categories.reduce((a, c) => a + c.count, 0);
  $("#fm-cats").innerHTML = `<button type="button" class="chip ${fmState.cat ? "na" : "ok"} !text-[12px] whitespace-nowrap fm-cat" data-cat="">Tümü (${fmtNum(total)})</button>` +
    m.categories.map(c => `<button type="button" class="chip ${fmState.cat === c.id ? "ok" : "na"} !text-[12px] whitespace-nowrap fm-cat" data-cat="${esc(c.id)}">${esc(c.name)} (${fmtNum(c.count)})</button>`).join("");
  $("#fm-contrib").innerHTML = m.contributors.length ? m.contributors.map((c, i) => `
    <div class="flex items-center gap-2.5 min-w-0"><span class="text-xs text-secondary w-4">${i + 1}</span><span class="pf-avatar !w-8 !h-8 !text-[11px]">${esc(initials(c.author.name))}</span>
      <div class="min-w-0 flex-1"><div class="text-[13px] font-medium truncate">${esc(c.author.name)}</div><div class="text-[11px] text-secondary truncate">${esc(c.author.title || "")}</div></div>
      <div class="text-right text-[11px] text-secondary shrink-0"><div><b class="text-on-surface">${fmtNum(c.replies)}</b> cevap</div><div><b class="text-on-surface">${fmtNum(c.solutions)}</b> çözüm</div></div></div>`).join("")
    : `<div class="text-xs text-secondary">Son 7 günde cevap yok.</div>`;
  $("#fm-tags").innerHTML = m.tags.length ? m.tags.map(t => `<button type="button" class="chip na !text-[11px] fm-tag" data-tag="${esc(t.tag)}">#${esc(t.tag)} <span class="text-secondary">${fmtNum(t.count)}</span></button>`).join("")
    : `<div class="text-xs text-secondary">Henüz etiket yok.</div>`;
  $("#fm-cat-admin").style.display = m.is_owner ? "" : "none";
  if (m.is_owner) fmRenderCatAdmin();
  $("#fm-unans-count").textContent = m.unanswered ? fmtNum(m.unanswered) : "";
  $("#fm-unread-count").textContent = m.unread ? fmtNum(m.unread) : "";
  $("#fm-mod-card").style.display = m.is_staff ? "" : "none";
  if (m.is_staff) {
    $("#fm-stale-count").textContent = fmtNum(m.stale_unanswered || 0);
    $("#fm-rep-count").textContent = fmtNum(m.open_reports || 0);
    $("#fm-rep-count").className = `chip ${m.open_reports ? "bad" : "na"} !text-[10px]`;
    fmLoadReports();
  }
}

async function fmLoadReports() {
  const box = $("#fm-reports");
  try {
    const d = await fmApi("/api/forum/reports");
    box.innerHTML = d.items.length ? d.items.map(r => `<div class="rounded-lg border border-hairline p-2.5 text-[12px] min-w-0">
        <button type="button" class="fm-open text-left font-semibold text-primary hover:underline break-words" data-id="${esc(r.thread_id)}" data-reply="${r.target_type === "reply" ? esc(r.target_id) : ""}">${esc(r.thread_title)}</button>
        <div class="text-secondary mt-0.5">${r.target_type === "reply" ? "Cevap" : "Başlık"} · ${esc(r.reporter)} · ${esc(fmAgo(r.created_at))}</div>
        <div class="mt-1 break-words"><b>Gerekçe:</b> ${esc(r.reason)}</div>
        ${r.excerpt ? `<div class="mt-1 text-secondary line-clamp-2 break-words">${esc(fmPlain(r.excerpt))}</div>` : ""}
        <button type="button" class="btn btn-outline btn-sm mt-2 fm-rep-done" data-id="${esc(r.id)}">İncelendi</button></div>`).join("")
      : `<div class="text-xs text-secondary">Açık bildirim yok.</div>`;
    $$(".fm-rep-done", box).forEach(b => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await fmApi(`/api/forum/reports/${b.dataset.id}/resolve`, { method: "POST" }); await fmLoadMeta(); } catch (err) { b.disabled = false; alert(err.message); }
    }));
  } catch (err) { box.innerHTML = `<div class="text-xs text-error">${esc(err.message)}</div>`; }
}

function fmRenderFilters() {
  const f = [];
  if (fmState.saved) f.push(`<button type="button" class="chip ok !text-[11px]" data-clear="saved">Takip edilen başlıklar ✕</button>`);
  if (fmState.tag) f.push(`<button type="button" class="chip ok !text-[11px]" data-clear="tag">#${esc(fmState.tag)} ✕</button>`);
  if (fmState.q) f.push(`<button type="button" class="chip ok !text-[11px]" data-clear="q">"${esc(fmState.q)}" ✕</button>`);
  $("#fm-filters").innerHTML = f.join("");
  $$("#fm-tabs .tab-btn").forEach(b => b.classList.toggle("active", !fmState.saved && b.dataset.tab === fmState.tab));
  $$("#fm-cats .fm-cat").forEach(b => { const on = String(fmState.cat || "") === b.dataset.cat; b.className = `chip ${on ? "ok" : "na"} !text-[12px] whitespace-nowrap fm-cat`; });
}

async function fmLoadList() {
  fmRenderFilters();
  const st = $("#fm-status");
  fmSetStatus(st, "yükleniyor…", "loading");
  const p = new URLSearchParams({ tab: fmState.saved ? "saved" : fmState.tab, page: fmState.page });
  if (fmState.cat) p.set("category", fmState.cat);
  if (fmState.tag) p.set("tag", fmState.tag);
  if (fmState.q) p.set("q", fmState.q);
  try {
    const d = await fmApi(`/api/forum/threads?${p}`);
    fmState.page = d.page;
    $("#fm-list").innerHTML = d.items.length ? d.items.map(fmCardHtml).join("")
      : `<div class="card card-pad text-sm text-secondary text-center py-10">${fmState.saved ? "Takip ettiğin başlık yok." : fmState.tab === "unanswered" ? "Cevapsız soru yok — harika!" : fmState.tab === "unread" ? "Okunmamış başlık yok." : "Bu filtrede başlık yok."}</div>`;
    const from = d.total ? (d.page - 1) * d.page_size + 1 : 0, to = Math.min(d.total, d.page * d.page_size);
    $("#fm-pager").innerHTML = d.pages > 1 || d.total ? `<span class="text-xs text-secondary">${fmtNum(d.total)} başlıktan ${fmtNum(from)}–${fmtNum(to)} arası</span>
      <div class="flex gap-1.5">${d.page > 1 ? `<button type="button" class="btn btn-outline btn-sm fm-page" data-page="${d.page - 1}">Önceki</button>` : ""}
        <span class="chip na">${d.page} / ${d.pages}</span>${d.page < d.pages ? `<button type="button" class="btn btn-outline btn-sm fm-page" data-page="${d.page + 1}">Sonraki</button>` : ""}</div>` : "";
    fmSetStatus(st, "");
  } catch (err) { fmSetStatus(st, `Hata: ${err.message}`, "error"); }
}

function fmUnreadChips(t) {
  return (t.is_new ? `<span class="chip warn !text-[10px]">Yeni</span>` : "")
    + (t.new_replies ? `<span class="chip warn !text-[10px]">${fmtNum(t.new_replies)} yeni cevap</span>` : "");
}
function fmCardHtml(t) {
  return `<article class="card card-pad flex flex-col gap-3 min-w-0 ${t.is_new || t.new_replies ? "fm-new-reply" : ""}">
    <div class="flex flex-wrap items-start justify-between gap-2">${fmAuthorHtml(t.author, t.created_at, ` • ${esc(t.category.name)}`)}<div class="flex flex-wrap gap-1 justify-end">${fmUnreadChips(t)}${fmBadges(t)}</div></div>
    <button type="button" class="text-left fm-open" data-id="${esc(t.id)}"><h3 class="font-display text-[18px] font-semibold leading-snug break-words hover:text-primary">${esc(t.title)}</h3></button>
    ${t.analysis || t.lesson_id ? `<div class="flex flex-wrap gap-1.5">${t.analysis ? `<span class="chip ok !text-[10px]"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">monitoring</span>Analiz: ${esc(t.analysis.brief?.label || t.analysis.key)} · ${esc(t.analysis.marketplace || "")}</span>` : ""}${t.lesson_id ? `<span class="chip na !text-[10px]"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">school</span>Ders soru-cevap</span>` : ""}</div>` : ""}
    <p class="text-[13.5px] text-on-surface-variant leading-relaxed break-words">${esc(fmPlain(t.excerpt))}</p>
    ${fmTagsHtml(t.tags)}
    ${t.solution ? `<div class="rounded-xl border border-primary/30 fm-sol p-3"><div class="flex flex-wrap items-center gap-1.5 text-[12px]"><span class="material-symbols-outlined text-primary !text-[16px]" aria-hidden="true">verified</span><b class="text-primary">Çözüm</b><span class="text-secondary">• ${esc(t.solution.author.name)}${t.solution.author.title ? ` (${esc(t.solution.author.title)})` : ""}</span></div>
      <p class="text-[13px] mt-1 break-words">${esc(fmPlain(t.solution.excerpt))}</p></div>` : ""}
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-secondary pt-2 border-t border-hairline">
      <span>${fmtNum(t.reply_count)} cevap</span><span>${fmtNum(t.views)} görüntülenme</span><span>${fmtNum(t.useful)} faydalı</span>
      <span class="ml-auto flex gap-1">${t.saved ? '<span class="chip ok !text-[10px]">Takipte</span>' : ""}<button type="button" class="btn btn-outline btn-sm fm-open" data-id="${esc(t.id)}">Aç</button></span></div>
  </article>`;
}

// --- Başlık detayı ---
function fmShowList() {
  $("#fm-list-mode").style.display = ""; $("#fm-detail-mode").style.display = "none";
  if (/^#forum\//.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
}
async function fmOpen(id, push = true, focusReply = null) {
  fmState.focusReply = focusReply;
  $("#fm-list-mode").style.display = "none"; $("#fm-detail-mode").style.display = "";
  if (push) history.pushState(null, "", `#forum/${id}`);
  const st = $("#fm-detail-status"); fmSetStatus(st, "yükleniyor…", "loading");
  $("#fm-detail").innerHTML = "";
  try {
    fmState.current = await fmApi(`/api/forum/threads/${encodeURIComponent(id)}`);
    fmRenderDetail(); fmSetStatus(st, "");
    ntPoll();   // başlığı açınca o başlığın bildirimleri okundu sayılır
    if (fmState.focusReply) {
      const el = document.getElementById(`fm-r-${fmState.focusReply}`);
      if (el) { setTimeout(() => { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.classList.add("fm-hl"); }, 50); fmState.focusReply = null; return; }
    }
  } catch (err) {
    fmSetStatus(st, err.status === 404 ? "Başlık bulunamadı ya da görme yetkin yok." : `Hata: ${err.message}`, "error");
  }
  if (!fmState.focusReply) window.scrollTo({ top: 0 });
  fmState.focusReply = null;
}

function fmAnalysisHtml(a) {
  if (!a) return "";
  const b = a.brief || {}, v = b.values || {};
  const cell = (label, val) => `<div><div class="text-secondary">${label}</div><div class="font-semibold text-sm tabular mt-0.5">${val}</div></div>`;
  const vcls = { "Uygun": "ok", "Sınırda": "warn", "Elenmiş": "bad" }[b.verdict] || "na";
  return `<div class="rounded-xl border border-primary/30 bg-surface-container-low p-4 flex flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0"><div class="eyebrow text-primary">Bağlı analiz · ${esc(a.marketplace || "")}${b.mode === "asin" ? " · ASIN" : ""}</div>
        <div class="font-semibold break-words mt-0.5">${esc(b.label || a.key)}</div>
        ${b.category ? `<div class="text-[11px] text-secondary break-words">${esc(String(b.category).replace(/\s*\([^()]*\)\s*$/, ""))}</div>` : ""}</div>
      <div class="flex items-center gap-2">${b.verdict ? `<span class="chip ${vcls}">Ön öneri: ${esc(b.verdict)}</span>` : ""}
        <button type="button" class="btn btn-outline btn-sm fm-run-analysis"><span class="material-symbols-outlined">monitoring</span>Analizi aç</button></div>
    </div>
    <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
      ${cell("Aylık arama", v.searches != null ? fmtNum(v.searches) : "n/a")}${cell("Ort. fiyat", v.price != null ? fmtUsd(v.price) : "n/a")}
      ${cell("İlk 10 rakip cirosu", v.top10_revenue != null ? fmtUsd(v.top10_revenue) : "n/a")}${cell("Ort. yorum", v.reviews != null ? fmtNum(v.reviews) : "n/a")}
      ${cell("İlk 3 marka payı", v.top3_share != null ? "%" + (v.top3_share * 100).toFixed(1) : "n/a")}${cell("Güçlü yeni marka", v.new_brands != null ? fmtNum(v.new_brands) : "n/a")}
    </div>
    <div class="text-[11px] text-secondary">Başlık açıldığı andaki analiz özeti${b.fetched_at ? ` (veri: ${esc(fmtStamp(b.fetched_at))})` : ""}. "Analizi aç" son 30 günde çekildiyse kayıtlı veriyi gösterir (MCP kotası harcanmaz).</div>
  </div>`;
}

function fmRenderDetail() {
  const t = fmState.current;
  const sol = t.replies.find(r => r.is_solution);
  const replyHtml = (r) => `<article class="card card-pad flex flex-col gap-2 min-w-0 ${r.is_solution ? "!border-primary border-2" : ""} ${r.is_new ? "fm-new-reply" : ""}" id="fm-r-${esc(r.id)}" data-rid="${esc(r.id)}">
      <div class="flex flex-wrap items-start justify-between gap-2">${fmAuthorHtml(r.author, r.created_at, r.edited_at ? " • düzenlendi" : "")}
        <div class="flex flex-wrap gap-1">${r.is_new ? `<span class="chip warn !text-[10px]">Yeni</span>` : ""}${r.is_solution ? `<span class="chip ok !text-[10px]"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">verified</span>Çözüm</span>` : ""}</div></div>
      <div class="fm-rbody text-[14px] leading-relaxed fm-rich">${forumRich(r.body)}${fmImagesHtml(r.image_ids)}</div>
      <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-hairline">
        <button type="button" class="btn btn-outline btn-sm fm-rvote ${r.voted ? "!border-primary !text-primary" : ""}" ${r.is_mine ? 'disabled title="Kendi cevabına oy veremezsin"' : ""}><span class="material-symbols-outlined">thumb_up</span>Faydalı · ${fmtNum(r.useful)}</button>
        ${t.can_mark_solution ? `<button type="button" class="btn btn-outline btn-sm fm-rsol">${r.is_solution ? "Çözümü kaldır" : "Çözüm olarak işaretle"}</button>` : ""}
        ${r.can_edit ? `<button type="button" class="btn btn-outline btn-sm fm-redit">Düzenle</button>` : ""}
        ${r.can_delete ? `<button type="button" class="btn btn-danger fm-rdel">Sil</button>` : ""}
        ${!r.is_mine ? `<button type="button" class="btn btn-outline btn-sm fm-rreport ml-auto" ${r.reported ? "disabled" : ""} title="Uygunsuz içeriği owner/admin'e bildir"><span class="material-symbols-outlined">flag</span>${r.reported ? "Bildirildi" : "Bildir"}</button>` : ""}
        <span class="fm-rmsg text-[11px] text-error"></span></div></article>`;
  $("#fm-detail").innerHTML = `
    <article class="card card-pad flex flex-col gap-3 min-w-0">
      <div class="flex flex-wrap items-start justify-between gap-2">${fmAuthorHtml(t.author, t.created_at, ` • ${esc(t.category.name)}${t.edited_at ? " • düzenlendi" : ""}`)}<div class="flex flex-wrap gap-1 justify-end">${fmBadges(t)}</div></div>
      <h1 class="font-display text-[22px] sm:text-[26px] font-semibold leading-tight break-words">${esc(t.title)}</h1>
      ${t.lesson_id ? `<div class="flex flex-wrap items-center gap-2 text-xs"><span class="chip na"><span class="material-symbols-outlined !text-[12px]" aria-hidden="true">school</span>Ders soru-cevap başlığı</span><button type="button" id="fm-go-lesson" class="text-primary hover:underline">Eğitim sayfasına git</button></div>` : ""}
      ${fmAnalysisHtml(t.analysis)}
      <div class="text-[14.5px] leading-relaxed fm-rich">${forumRich(t.body)}</div>
      ${fmImagesHtml(t.image_ids)}
      ${fmTagsHtml(t.tags)}
      <div class="flex flex-wrap items-center gap-2 pt-3 border-t border-hairline">
        <button type="button" id="fm-vote" class="btn btn-outline btn-sm ${t.voted ? "!border-primary !text-primary" : ""}" ${t.is_mine ? 'disabled title="Kendi başlığına oy veremezsin"' : ""}><span class="material-symbols-outlined">thumb_up</span>Faydalı · ${fmtNum(t.useful)}</button>
        <button type="button" id="fm-save" class="btn btn-outline btn-sm"><span class="material-symbols-outlined">${t.saved ? "bookmark_remove" : "bookmark_add"}</span>${t.saved ? "Takipten çık" : "Takip et"}</button>
        <button type="button" id="fm-copy" class="btn btn-outline btn-sm"><span class="material-symbols-outlined">link</span>Bağlantıyı kopyala</button>
        ${t.can_edit ? `<button type="button" id="fm-edit" class="btn btn-outline btn-sm">Düzenle</button>` : ""}
        ${t.can_moderate ? `<button type="button" id="fm-pin" class="btn btn-outline btn-sm">${t.pinned ? "Sabitlemeyi kaldır" : "Sabitle"}</button>
          <button type="button" id="fm-lock" class="btn btn-outline btn-sm">${t.locked ? "Kilidi aç" : "Kilitle"}</button>` : ""}
        ${t.can_delete ? `<button type="button" id="fm-del" class="btn btn-danger">Başlığı sil</button>` : ""}
        ${!t.is_mine ? `<button type="button" id="fm-report" class="btn btn-outline btn-sm" ${t.reported ? "disabled" : ""} title="Uygunsuz içeriği owner/admin'e bildir"><span class="material-symbols-outlined">flag</span>${t.reported ? "Bildirildi" : "Bildir"}</button>` : ""}
        <span class="text-xs text-secondary ml-auto">${fmtNum(t.views)} görüntülenme</span>
      </div>
      <div id="fm-act-msg" class="text-xs text-error empty:hidden"></div>
    </article>
    ${sol ? `<a href="#fm-r-${esc(sol.id)}" class="card card-pad block border-l-4 !border-l-primary fm-goto-sol"><div class="flex items-center gap-1.5 text-[12px]"><span class="material-symbols-outlined text-primary !text-[16px]" aria-hidden="true">verified</span><b class="text-primary">Öne çıkan çözüm</b><span class="text-secondary">• ${esc(sol.author.name)}</span></div>
      <div class="text-[13.5px] mt-1.5 fm-rich">${forumRich(sol.body)}</div></a>` : ""}
    <h3 class="section-title mt-2">${fmtNum(t.replies.length)} cevap</h3>
    ${t.replies.map(replyHtml).join("")}
    ${t.can_reply ? `<form id="fm-reply" class="card card-pad flex flex-col gap-2" novalidate><label class="eyebrow" for="fm-reply-body">Cevap yaz</label>
        <div><textarea id="fm-reply-body" class="field w-full !h-28 py-2" maxlength="${fmState.meta?.limits.reply_max || 5000}" placeholder="Cevabını yaz… @kullanıcıadı ile birinden bahsedebilirsin."></textarea></div>
        <span class="text-[11px] text-secondary">**kalın** · \`kod\` · \`\`\` kod bloğu \`\`\` · satır başında - liste · görsel yapıştırabilirsin</span>${fmUsernameHint()}
        <div id="fm-reply-images"></div>
        <div class="flex flex-wrap items-center gap-2"><button type="submit" class="btn btn-primary"><span class="material-symbols-outlined">send</span>Cevapla</button><span id="fm-reply-msg" class="text-xs text-error"></span></div></form>`
      : `<div class="card card-pad text-sm text-secondary flex items-center gap-2"><span class="material-symbols-outlined" aria-hidden="true">lock</span>Bu başlık kilitli — yeni cevap yazılamaz.</div>`}`;
  fmBindDetail();
  fmHydrateImages($("#fm-detail"));
}

function fmBindDetail() {
  const t = fmState.current, msg = $("#fm-act-msg");
  const reload = () => fmOpen(t.id, false);
  const act = async (fn) => { msg.textContent = ""; try { await fn(); await reload(); } catch (err) { msg.textContent = err.message; } };
  $("#fm-vote")?.addEventListener("click", () => act(() => fmApi(`/api/forum/threads/${t.id}/vote`, { method: t.voted ? "DELETE" : "POST" })));
  $("#fm-save").addEventListener("click", () => act(() => fmApi(`/api/forum/threads/${t.id}/save`, { method: t.saved ? "DELETE" : "POST" })));
  $("#fm-copy").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}#forum/${t.id}`;
    try { await navigator.clipboard.writeText(url); msg.className = "text-xs text-primary"; msg.textContent = "Bağlantı kopyalandı."; }
    catch { msg.className = "text-xs text-secondary"; msg.textContent = url; }
  });
  $("#fm-edit")?.addEventListener("click", () => fmOpenEditor(t));
  $("#fm-go-lesson")?.addEventListener("click", () => showView("training"));
  $("#fm-detail .fm-run-analysis")?.addEventListener("click", () => { showView("search"); runAnalysis(t.analysis.key, t.analysis.marketplace); });
  $("#fm-detail .fm-go-profile")?.addEventListener("click", () => showView("profile"));
  $("#fm-report")?.addEventListener("click", () => fmReport(`/api/forum/threads/${t.id}/report`, act));
  $("#fm-pin")?.addEventListener("click", () => act(() => fmApi(`/api/forum/threads/${t.id}/pin`, { method: "POST", body: JSON.stringify({ value: !t.pinned }) })));
  $("#fm-lock")?.addEventListener("click", () => act(() => fmApi(`/api/forum/threads/${t.id}/lock`, { method: "POST", body: JSON.stringify({ value: !t.locked }) })));
  $("#fm-del")?.addEventListener("click", async () => {
    if (!confirm(`"${t.title}" başlığı ve tüm cevapları kalıcı olarak silinsin mi?`)) return;
    try { await fmApi(`/api/forum/threads/${t.id}`, { method: "DELETE" }); fmShowList(); await fmLoadMeta(); await fmLoadList(); }
    catch (err) { msg.textContent = err.message; }
  });
  $$("#fm-detail [data-rid]").forEach(card => {
    const rid = Number(card.dataset.rid), r = t.replies.find(x => x.id === rid), rmsg = card.querySelector(".fm-rmsg");
    const ract = async (fn) => { rmsg.textContent = ""; try { await fn(); await reload(); } catch (err) { rmsg.textContent = err.message; } };
    card.querySelector(".fm-rvote")?.addEventListener("click", () => ract(() => fmApi(`/api/forum/replies/${rid}/vote`, { method: r.voted ? "DELETE" : "POST" })));
    card.querySelector(".fm-rsol")?.addEventListener("click", () => ract(() => fmApi(`/api/forum/threads/${t.id}/solution`, { method: "POST", body: JSON.stringify({ reply_id: r.is_solution ? null : rid }) })));
    card.querySelector(".fm-rdel")?.addEventListener("click", () => { if (confirm("Cevap silinsin mi?")) ract(() => fmApi(`/api/forum/replies/${rid}`, { method: "DELETE" })); });
    card.querySelector(".fm-rreport")?.addEventListener("click", () => fmReport(`/api/forum/replies/${rid}/report`, ract));
    card.querySelector(".fm-redit")?.addEventListener("click", () => {
      const body = card.querySelector(".fm-rbody");
      body.outerHTML = `<form class="fm-redit-form flex flex-col gap-2"><div><textarea class="field w-full !h-28 py-2" maxlength="${fmState.meta?.limits.reply_max || 5000}" aria-label="Cevabı düzenle"></textarea></div>
        <div class="fm-redit-images"></div>
        <div class="flex gap-2"><button type="submit" class="btn btn-primary btn-sm">Kaydet</button><button type="button" class="btn btn-outline btn-sm fm-redit-cancel">Vazgeç</button></div></form>`;
      const f = card.querySelector(".fm-redit-form"), ta = f.querySelector("textarea");
      const picker = fmImagePicker(f.querySelector(".fm-redit-images"), r.image_ids);
      fmMentionAttach(ta, picker);
      ta.value = r.body; ta.focus();
      f.querySelector(".fm-redit-cancel").addEventListener("click", () => fmRenderDetail());
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        if (picker.busy()) { rmsg.textContent = "Görsel yükleniyor, bekleyin…"; return; }
        ract(() => fmApi(`/api/forum/replies/${rid}`, { method: "PUT", body: JSON.stringify({ body: ta.value, image_ids: picker.ids() }) }));
      });
    });
  });
  const replyPicker = $("#fm-reply-images") ? fmImagePicker($("#fm-reply-images")) : null;
  if ($("#fm-reply-body")) fmMentionAttach($("#fm-reply-body"), replyPicker);
  $("#fm-reply")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = $("#fm-reply-body").value, rm = $("#fm-reply-msg");
    if (!body.trim()) { rm.textContent = "Cevap boş olamaz."; return; }
    if (replyPicker?.busy()) { rm.textContent = "Görsel yükleniyor, bekleyin…"; return; }
    const btn = e.submitter || $("#fm-reply button[type=submit]"); btn.disabled = true;
    try {
      const r = await fmApi(`/api/forum/threads/${t.id}/replies`, { method: "POST", body: JSON.stringify({ body, image_ids: replyPicker ? replyPicker.ids() : [] }) });
      await fmOpen(t.id, false, r.id);
    }
    catch (err) { rm.textContent = err.message; btn.disabled = false; }
  });
  $$("#fm-detail .fm-tag").forEach(b => b.addEventListener("click", () => { fmState.tag = b.dataset.tag; fmState.page = 1; fmShowList(); fmLoadList(); }));
}

// --- Başlık editörü (yeni / düzenle) ---
async function fmReport(url, run) {
  const reason = prompt("Bu içeriği neden bildiriyorsun? (owner/admin görecek, en az 5 karakter)");
  if (reason === null) return;
  run(() => fmApi(url, { method: "POST", body: JSON.stringify({ reason }) }));
}

/** opts.analysis = {key, marketplace, label} → "Forumda tartış" (özet sunucuda kayıttan alınır) */
function fmOpenEditor(t = null, opts = {}) {
  const m = fmState.meta; if (!m) return;
  fmState.editing = t ? t.id : null;
  fmState.edAnalysis = !t && opts.analysis ? opts.analysis : null;
  const an = $("#fm-ed-analysis");
  an.style.display = fmState.edAnalysis ? "flex" : "none";
  if (fmState.edAnalysis) {
    an.innerHTML = `<span class="material-symbols-outlined text-primary" aria-hidden="true">monitoring</span>
      <span class="text-sm min-w-0 flex-1 break-words">Bağlı analiz: <b>${esc(fmState.edAnalysis.label || fmState.edAnalysis.key)}</b> · ${esc(fmState.edAnalysis.marketplace)}<span class="block text-[11px] text-secondary">Ön öneri ve ana metrikler başlığa özet olarak eklenir.</span></span>
      <button type="button" id="fm-ed-an-rm" class="btn btn-outline btn-sm">Kaldır</button>`;
    $("#fm-ed-an-rm").addEventListener("click", () => { fmState.edAnalysis = null; an.style.display = "none"; });
  }
  $$("#fm-qt-subject, #fm-qt-tried, #fm-qt-expect").forEach(i => { i.value = ""; });
  $("#fm-qt-market").value = "";
  fmState.edPicker = fmImagePicker($("#fm-ed-images"), t ? t.image_ids || [] : []);
  $("#fm-ed-title").textContent = t ? "Başlığı düzenle" : "Yeni soru / başlık";
  $("#fm-ed-cat").innerHTML = m.categories.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
  $("#fm-ed-cat").value = t ? t.category.id : (fmState.cat || m.categories.find(c => c.name === "Genel")?.id || m.categories[0]?.id);
  $("#fm-ed-name").value = t ? t.title : ""; $("#fm-ed-body").value = t ? t.body : "";
  $("#fm-ed-tags").value = t ? t.tags.map(x => "#" + x).join(" ") : "";
  $$('input[name="fm-kind"]').forEach(r => { r.checked = r.value === (t ? t.kind : (fmState.tab === "bulletins" ? "bulletin" : "question")); });
  const teamOk = m.can_post_team;
  const teamInput = $('#fm-ed-vis-team input');
  teamInput.disabled = !teamOk;
  $$('input[name="fm-vis"]').forEach(r => { r.checked = r.value === (t ? t.visibility : "public"); });
  $("#fm-ed-vis-note").textContent = teamOk ? "\"Sadece ekip üyeleri\" başlıklarını hiçbir ekipte olmayan kullanıcılar göremez."
    : "Bir ekibe üye olmadığın için yalnızca herkese açık başlık açabilirsin.";
  $("#fm-ed-error").textContent = "";
  $("#fm-ed-save").innerHTML = `<span class="material-symbols-outlined">send</span>${t ? "Kaydet" : "Yayınla"}`;
  if (!t && opts.title) $("#fm-ed-name").value = opts.title;
  if (!t && opts.body) $("#fm-ed-body").value = opts.body;
  if (!t && opts.kind) $$('input[name="fm-kind"]').forEach(r => { r.checked = r.value === opts.kind; });
  if (!t && opts.categoryName) { const c = m.categories.find(x => x.name === opts.categoryName); if (c) $("#fm-ed-cat").value = c.id; }
  fmSyncQuestionTemplate();
  $("#fm-editor").style.display = "flex";
  setTimeout(() => $("#fm-ed-name").focus(), 0);
}
function fmCloseEditor() { $("#fm-editor").style.display = "none"; }
/** Soru şablonu yalnızca YENİ "Soru" başlığında (düzenlemede metin zaten şablonu içerir) */
function fmSyncQuestionTemplate() {
  const kind = $('input[name="fm-kind"]:checked')?.value;
  $("#fm-ed-qt").style.display = !fmState.editing && kind === "question" ? "" : "none";
}
function fmQuestionPrefix() {
  if ($("#fm-ed-qt").style.display === "none") return "";
  const rows = [["ASIN / Keyword", $("#fm-qt-subject").value], ["Pazar", $("#fm-qt-market").value],
                ["Ne denedim", $("#fm-qt-tried").value], ["Ne bekliyordum / ne oldu", $("#fm-qt-expect").value]]
    .map(([k, v]) => [k, v.trim()]).filter(([, v]) => v);
  return rows.length ? rows.map(([k, v]) => `**${k}:** ${v}`).join("\n") + "\n\n" : "";
}

// --- Kategori yönetimi (owner) ---
function fmRenderCatAdmin() {
  const box = $("#fm-cat-list");
  box.innerHTML = fmState.meta.categories.map(c => `<form class="flex gap-1.5 fm-cat-row" data-id="${esc(c.id)}" novalidate>
      <input type="text" class="field !h-8 text-xs flex-1 min-w-0" maxlength="60" value="${esc(c.name)}" aria-label="Kategori adı">
      <button type="submit" class="btn btn-outline btn-sm !h-8" title="Kaydet">Kaydet</button>
      <button type="button" class="btn btn-danger !h-8 fm-cat-del" ${c.count ? `disabled title="İçinde ${c.count} başlık var"` : ""}>Sil</button></form>`).join("");
  const msg = $("#fm-cat-msg");
  const done = async (p) => { msg.textContent = ""; try { await p; await fmLoadMeta(); msg.className = "text-[11px] mt-1 text-primary"; msg.textContent = "Kaydedildi."; } catch (err) { msg.className = "text-[11px] mt-1 text-error"; msg.textContent = err.message; } };
  $$(".fm-cat-row", box).forEach(f => {
    f.addEventListener("submit", (e) => { e.preventDefault(); done(fmApi(`/api/forum/categories/${f.dataset.id}`, { method: "PUT", body: JSON.stringify({ name: f.querySelector("input").value }) })); });
    f.querySelector(".fm-cat-del").addEventListener("click", () => { if (confirm("Kategori silinsin mi?")) done(fmApi(`/api/forum/categories/${f.dataset.id}`, { method: "DELETE" })); });
  });
}

(function initForum() {
  if (!$("#view-forum")) return;
  $("#fm-new").addEventListener("click", () => fmOpenEditor());
  $("#fm-saved-btn").addEventListener("click", () => { fmState.saved = !fmState.saved; fmState.page = 1; fmLoadList(); });
  $("#fm-back").addEventListener("click", async () => { fmShowList(); await fmLoadMeta(); fmLoadList(); });
  $$("#fm-tabs .tab-btn").forEach(b => b.addEventListener("click", () => { fmState.tab = b.dataset.tab; fmState.saved = false; fmState.page = 1; fmLoadList(); }));
  $("#fm-search").addEventListener("submit", (e) => { e.preventDefault(); fmState.q = $("#fm-q").value.trim(); fmState.page = 1; fmLoadList(); });
  $("#fm-q").addEventListener("input", () => { clearTimeout(fmState.timer); fmState.timer = setTimeout(() => { fmState.q = $("#fm-q").value.trim(); fmState.page = 1; fmLoadList(); }, 350); });
  $("#fm-filters").addEventListener("click", (e) => {
    const k = e.target.closest("[data-clear]")?.dataset.clear; if (!k) return;
    if (k === "saved") fmState.saved = false; if (k === "tag") fmState.tag = null; if (k === "q") { fmState.q = ""; $("#fm-q").value = ""; }
    fmState.page = 1; fmLoadList();
  });
  $("#view-forum").addEventListener("click", (e) => {
    const open = e.target.closest(".fm-open"); if (open) { fmOpen(Number(open.dataset.id), true, open.dataset.reply ? Number(open.dataset.reply) : null); return; }
    const cat = e.target.closest(".fm-cat"); if (cat) { fmState.cat = cat.dataset.cat ? Number(cat.dataset.cat) : null; fmState.page = 1; fmLoadList(); return; }
    const tag = e.target.closest("#fm-list-mode .fm-tag"); if (tag) { fmState.tag = tag.dataset.tag; fmState.page = 1; fmLoadList(); return; }
    const pg = e.target.closest(".fm-page"); if (pg) { fmState.page = Number(pg.dataset.page); fmLoadList(); window.scrollTo({ top: 0 }); }
  });
  $("#fm-cat-add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#fm-cat-msg");
    try { await fmApi("/api/forum/categories", { method: "POST", body: JSON.stringify({ name: $("#fm-cat-new").value }) }); $("#fm-cat-new").value = ""; await fmLoadMeta(); }
    catch (err) { msg.className = "text-[11px] mt-1 text-error"; msg.textContent = err.message; }
  });
  $("#fm-read-all").addEventListener("click", async () => {
    try { await fmApi("/api/forum/read-all", { method: "POST" }); await fmLoadMeta(); await fmLoadList(); } catch (err) { fmSetStatus($("#fm-status"), `Hata: ${err.message}`, "error"); }
  });
  $("#fm-stale").addEventListener("click", () => { fmState.tab = "unanswered"; fmState.saved = false; fmState.page = 1; fmLoadList(); });
  $$('input[name="fm-kind"]').forEach(r => r.addEventListener("change", fmSyncQuestionTemplate));
  fmMentionAttach($("#fm-ed-body"), { add: (f) => fmState.edPicker?.add(f) });
  $("#fm-ed-close").addEventListener("click", fmCloseEditor);
  $("#fm-ed-cancel").addEventListener("click", fmCloseEditor);
  $("#fm-editor").addEventListener("click", (e) => { if (e.target.id === "fm-editor") fmCloseEditor(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#fm-editor").style.display === "flex") fmCloseEditor(); });
  $("#fm-ed-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#fm-ed-error");
    const body = {
      title: $("#fm-ed-name").value, body: fmQuestionPrefix() + $("#fm-ed-body").value,
      kind: $('input[name="fm-kind"]:checked').value, visibility: $('input[name="fm-vis"]:checked').value,
      category_id: Number($("#fm-ed-cat").value), tags: $("#fm-ed-tags").value.split(/[,\s]+/).map(x => x.trim()).filter(Boolean),
    };
    if (body.title.trim().length < (fmState.meta.limits.title_min)) { err.textContent = `Başlık en az ${fmState.meta.limits.title_min} karakter olmalı.`; return; }
    if (!body.body.trim()) { err.textContent = "Metin boş olamaz."; return; }
    if (body.tags.length > fmState.meta.limits.max_tags) { err.textContent = `En fazla ${fmState.meta.limits.max_tags} etiket.`; return; }
    if (fmState.edPicker?.busy()) { err.textContent = "Görsel yükleniyor, bekleyin…"; return; }
    body.image_ids = fmState.edPicker ? fmState.edPicker.ids() : [];
    if (fmState.edAnalysis && !fmState.editing) body.analysis = { key: fmState.edAnalysis.key, marketplace: fmState.edAnalysis.marketplace };
    $("#fm-ed-save").disabled = true;
    try {
      const id = fmState.editing;
      const r = await fmApi(`/api/forum/threads${id ? "/" + id : ""}`, { method: id ? "PUT" : "POST", body: JSON.stringify(body) });
      fmCloseEditor(); await fmLoadMeta(); await fmOpen(id || r.id);
    } catch (ex) { err.textContent = ex.message; }
    finally { $("#fm-ed-save").disabled = false; }
  });
  window.addEventListener("popstate", () => {
    if (!$("#view-forum").classList.contains("active")) return;
    const m = location.hash.match(/^#forum\/(\d+)$/);
    if (m) fmOpen(Number(m[1]), false); else { fmShowList(); fmLoadList(); }
  });
})();

// ===========================================================================
// EKİP PERFORMANSI (yalnızca owner; sunucu /api/team/performance → require_owner, diğerleri 403)
// Salt okunur, MCP çağrısı YOK. Tüm sayılar sunucuda (api/team_perf.py) panelin kendi kayıtlarından hesaplanır;
// burada yalnızca görselleştirme. Kişiye tıklamak yan paneli açar (son kayıtlar /api/team/activity'den).
// ===========================================================================
const tpState = { period: "7", data: null, filter: "all", q: "", sort: { key: "analyses", dir: -1 }, chart: null, req: 0 };
const TP_DECISION_COLORS = { "Uygun": "#0f766e", "Sınırda": "#c98a4b", "Elenmiş": "#ba1a1a" };
const TP_AVATAR_COLORS = ["#005c55", "#3f6fb0", "#a15600", "#0f9488", "#6b5fb5", "#b0476b", "#4d7c0f", "#565e74"];
const TP_DAYS = ["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"];
const TP_DAYS_LONG = ["Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar"];
const TP_STATUS = { active: ["ok", "Aktif"], quiet: ["na", "Sessiz"], attention: ["warn", "İlgi gerekiyor"] };

const tpColor = (id) => TP_AVATAR_COLORS[Math.abs(Number(id) || 0) % TP_AVATAR_COLORS.length];
const tpAvatar = (p, size = "") => `<span class="tp-av ${size}" style="background:${tpColor(p.user_id)}" aria-hidden="true">${esc(initials(p.name))}</span>`;
const tpPct = (v, digits = 0) => v == null ? "—" : `%${(v * 100).toLocaleString("tr-TR", { maximumFractionDigits: digits })}`;
const tpYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Seçili dönemin yerel gün sınırları (until = bitiş gününün ertesi 00:00). */
function tpRange() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const end = new Date(today); end.setDate(end.getDate() + 1);
  let start;
  if (tpState.period === "month") start = new Date(today.getFullYear(), today.getMonth(), 1);
  else if (tpState.period === "custom") {
    const f = $("#tp-from").value, t = $("#tp-to").value;
    if (!f || !t) return null;
    const [fy, fm, fd] = f.split("-").map(Number), [ty, tm, td] = t.split("-").map(Number);
    start = new Date(fy, fm - 1, fd);
    const e = new Date(ty, tm - 1, td); e.setDate(e.getDate() + 1);
    if (e <= start) return null;
    return { since: Math.floor(start / 1000), until: Math.floor(e / 1000) };
  } else { start = new Date(today); start.setDate(start.getDate() - Number(tpState.period) + 1); }
  return { since: Math.floor(start / 1000), until: Math.floor(end / 1000) };
}

function tpStatus(text, cls = "") { const el = $("#tp-status"); el.textContent = text; el.className = `status-line mt-4 ${cls}`.trim(); }

async function loadPerf() {
  const owner = currentUser.role === "owner";
  $("#tp-guest").style.display = owner ? "none" : "block";
  $("#tp-body").style.display = owner && tpState.data ? "block" : "none";
  if (!owner) { tpStatus(""); return; }
  const rng = tpRange();
  if (!rng) { tpStatus("Geçerli bir başlangıç ve bitiş tarihi seçin.", "error"); return; }
  const params = new URLSearchParams({ since: rng.since, until: rng.until, tz: String(-new Date().getTimezoneOffset()) });
  const tid = $("#tp-team").value; if (tid) params.set("team_id", tid);
  const req = ++tpState.req;
  tpStatus("yükleniyor…", "loading");
  try {
    const r = await apiFetch(`${API_BASE}/api/team/performance?${params}`);
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(apiErrorText(b, r.status));
    if (req !== tpState.req) return;   // daha yeni bir istek var
    tpState.data = b;
    $("#tp-body").style.display = "block";
    renderPerf();
    tpStatus("");
  } catch (err) { if (req === tpState.req) tpStatus(`Hata: ${err.message}`, "error"); }
}

/** Önceki döneme göre değişim rozeti. */
function tpDelta(cur, prev, { invert = false, unit = "" } = {}) {
  if (!cur && !prev) return `<span class="tp-delta flat">önceki dönemle aynı</span>`;
  if (!prev) return `<span class="tp-delta up"><span class="material-symbols-outlined">north_east</span>yeni hareket</span>`;
  const ch = (cur - prev) / prev;
  if (Math.abs(ch) < 0.005) return `<span class="tp-delta flat"><span class="material-symbols-outlined">east</span>önceki dönemle aynı</span>`;
  const good = invert ? ch < 0 : ch > 0;
  const arrow = ch > 0 ? "north_east" : "south_east";
  return `<span class="tp-delta ${good ? "up" : "down"}"><span class="material-symbols-outlined">${arrow}</span>${ch > 0 ? "+" : "−"}%${Math.abs(Math.round(ch * 100)).toLocaleString("tr-TR")}${unit} önceki döneme göre</span>`;
}
function tpDeltaShort(cur, prev) {
  if (!cur && !prev) return "";
  if (!prev) return `<span class="tp-delta up">yeni</span>`;
  const ch = (cur - prev) / prev;
  if (Math.abs(ch) < 0.005) return `<span class="tp-delta flat">=</span>`;
  return `<span class="tp-delta ${ch > 0 ? "up" : "down"}">${ch > 0 ? "▲" : "▼"} %${Math.abs(Math.round(ch * 100))}</span>`;
}

function renderPerf() {
  const b = tpState.data; if (!b) return;
  const tsel = $("#tp-team"), tcur = tsel.value;
  tsel.innerHTML = `<option value="">Tüm ekipler</option>` + (b.teams || []).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
  tsel.value = (b.teams || []).some(t => String(t.id) === tcur) ? tcur : "";
  const f = new Date(b.range.since * 1000), l = new Date((b.range.until - 1) * 1000);
  const fmt = (d) => d.toLocaleDateString("tr-TR", { day: "numeric", month: "short" });
  $("#tp-range-chip").textContent = `${fmt(f)} – ${fmt(l)} · ${b.range.days} gün`;
  $("#tp-rules").textContent = `"İlgi gerekiyor": son tarihi geçmiş tamamlanmamış ders, ${b.rules.quiet_days}+ gündür hiçbir etkinlik (analiz, karar, kontrol listesi, eğitim, forum) ya da ${b.rules.stale_list_days}+ gündür güncellenmeyen açık kontrol listesi. "Sessiz": bu dönemde etkinliği yok. Eğitim oranı tüm zamanlar (atanan derslere göre); diğer sayılar seçili dönem. Yalnızca şu an en az bir ekipte olan kişiler.`;
  tpRenderKpis(b); tpRenderDaily(b); tpRenderFunnel(b); tpRenderHeat(b); tpRenderMix(b); tpRenderSpot(b); tpRenderAttention(b); tpRenderTable();
}

function tpRenderKpis(b) {
  const t = b.totals, pv = b.prev;
  const actives = b.people.filter(p => p.active_days).slice(0, 6);
  const mixTotal = Object.values(b.mix).reduce((a, c) => a + c, 0);
  const mixBar = mixTotal ? Object.entries(b.mix).map(([k, v]) => `<span style="width:${v / mixTotal * 100}%;background:${TP_DECISION_COLORS[k]}" title="${esc(k)}: ${v}"></span>`).join("") : "";
  const cards = [
    { icon: "groups", label: "Aktif üye", accent: "#3f6fb0",
      val: `${fmtNum(t.active_members)}<small>/ ${fmtNum(t.members)}</small>`,
      extra: tpDelta(t.active_members, pv.active_members),
      sub: actives.length ? `<div class="tp-avatars">${actives.map(p => `<span style="background:${tpColor(p.user_id)}" title="${esc(p.name)}">${esc(initials(p.name))}</span>`).join("")}</div>` : "Bu dönem kimse etkinlik göstermedi" },
    { icon: "query_stats", label: "Analiz", accent: "#005c55",
      val: fmtNum(t.analyses), extra: tpDelta(t.analyses, pv.analyses),
      sub: `${fmtNum(t.products)} tekil ürün / keyword` },
    { icon: "gavel", label: "Pazar kararı", accent: "#a15600",
      val: fmtNum(t.decisions), extra: tpDelta(t.decisions, pv.decisions),
      sub: mixBar ? `<div class="tp-kpi-bar">${mixBar}</div>` : "Bu dönem karar yok" },
    { icon: "conversion_path", label: "Karar dönüşümü", accent: "#0f9488",
      val: tpPct(t.conversion), extra: "",
      sub: `Analiz edilen ürünlerin karara bağlanan payı${t.conversion != null ? `<div class="tp-kpi-bar"><span style="width:${t.conversion * 100}%;background:#0f9488"></span></div>` : ""}` },
    { icon: "task_alt", label: "Onaylanan liste", accent: "#6b5fb5",
      val: fmtNum(t.lists_approved), extra: "",
      sub: `${fmtNum(t.lists_started)} yeni liste · ${fmtNum(t.lists_open)} açık${t.lists_stale ? ` · <b class="tp-warn-text">${fmtNum(t.lists_stale)} bekliyor</b>` : ""}` },
    { icon: "school", label: "Eğitim tamamlama", accent: t.lessons_overdue ? "#a15600" : "#4d7c0f",
      val: tpPct(t.training_rate), extra: "",
      sub: `${fmtNum(t.lessons_done)}/${fmtNum(t.lessons_assigned)} ders${t.lessons_overdue ? ` · <b class="tp-warn-text">${fmtNum(t.lessons_overdue)} gecikmiş</b>` : ""} · bu dönem ${fmtNum(t.lessons_done_period)}
        ${t.training_rate != null ? `<div class="tp-kpi-bar"><span style="width:${t.training_rate * 100}%;background:${t.lessons_overdue ? "#a15600" : "#4d7c0f"}"></span></div>` : ""}` },
  ];
  $("#tp-kpis").innerHTML = cards.map(c => `
    <div class="tp-kpi" style="--tp-accent:${c.accent}">
      <div class="tp-kpi-top"><span class="eyebrow">${c.label}</span><span class="material-symbols-outlined" aria-hidden="true">${c.icon}</span></div>
      <div class="tp-kpi-val">${c.val}</div>${c.extra}
      <div class="tp-kpi-sub">${c.sub}</div>
    </div>`).join("");
}

function tpRenderDaily(b) {
  const canvas = $("#tp-daily-chart");
  if (tpState.chart) { tpState.chart.destroy(); tpState.chart = null; }
  const fb = $("#tp-daily-fallback"); if (fb) fb.remove();
  if (!window.Chart) {
    canvas.insertAdjacentHTML("afterend", `<div id="tp-daily-fallback" class="text-sm text-secondary py-10 text-center">Grafik kütüphanesi yüklenemedi — sayfayı yenileyin.</div>`);
    return;
  }
  const labels = b.daily.map(d => { const [y, m, dd] = d.date.split("-").map(Number); return new Date(y, m - 1, dd).toLocaleDateString("tr-TR", { day: "numeric", month: "short" }); });
  const weekdays = b.daily.map(d => { const [y, m, dd] = d.date.split("-").map(Number); return TP_DAYS_LONG[(new Date(y, m - 1, dd).getDay() + 6) % 7]; });
  tpState.chart = new Chart(canvas, {
    data: {
      labels,
      datasets: [
        { type: "bar", label: "Analiz", data: b.daily.map(d => d.analyses), backgroundColor: "#005c55", borderRadius: 4, stack: "a", maxBarThickness: 26, order: 2 },
        { type: "bar", label: "Karar", data: b.daily.map(d => d.decisions), backgroundColor: "#c98a4b", borderRadius: 4, stack: "a", maxBarThickness: 26, order: 2 },
        { type: "line", label: "Aktif kişi", data: b.daily.map(d => d.active), borderColor: "#3f6fb0", backgroundColor: "rgba(63,111,176,.08)", yAxisID: "y2",
          tension: .35, pointRadius: b.daily.length > 31 ? 0 : 2.5, pointHoverRadius: 4, borderWidth: 2, fill: true, order: 1 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false },
        tooltip: { callbacks: { title: (items) => `${items[0].label} · ${weekdays[items[0].dataIndex]}`,
          afterBody: (items) => { const d = b.daily[items[0].dataIndex]; return d.posts ? `Forum katkısı: ${d.posts}` : ""; } } } },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { color: CHART_TICK, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } },
        y: { stacked: true, beginAtZero: true, grid: { color: CHART_GRID }, ticks: { color: CHART_TICK, precision: 0 } },
        y2: { position: "right", beginAtZero: true, grid: { display: false }, ticks: { color: "#3f6fb0", precision: 0 },
              suggestedMax: Math.max(2, b.totals.members) },
      },
    },
  });
}

function tpRenderFunnel(b) {
  const steps = ["Analiz edilen ürün", "Karar verilen", "Son kararı Uygun", "Kontrol listesi açılan", "Onaylanan liste"];
  const colors = ["#005c55", "#0f766e", "#0f9488", "#3aa597", "#6b5fb5"];
  const top = b.funnel[0] || 0;
  $("#tp-funnel").innerHTML = top ? steps.map((s, i) => {
    const v = b.funnel[i], w = top ? Math.max(v ? 4 : 0, v / top * 100) : 0;
    const conv = i ? (b.funnel[i - 1] ? `%${Math.round(v / b.funnel[i - 1] * 100)} önceki adımdan` : "—") : "başlangıç";
    return `<div class="tp-fstep"><span class="tp-flabel">${s}</span><span class="tp-fconv">${conv}</span>
      <div class="tp-fbar"><span style="width:${w}%;background:${colors[i]};opacity:${v ? 0.22 + 0.13 * (5 - i) : 0}"></span><b>${fmtNum(v)}</b></div></div>`;
  }).join("") : `<div class="text-sm text-secondary py-8 text-center">Bu dönemde analiz yok.</div>`;
}

function tpRenderHeat(b) {
  const max = Math.max(0, ...b.heatmap.flat());
  let html = `<span></span>` + Array.from({ length: 24 }, (_, h) => `<span class="hr">${h % 3 === 0 ? h : ""}</span>`).join("");
  b.heatmap.forEach((row, d) => {
    html += `<span class="lbl">${TP_DAYS[d]}</span>` + row.map((v, h) => {
      const lvl = v && max ? Math.max(1, Math.ceil(v / max * 5)) : 0;
      return `<span class="c ${lvl ? "l" + lvl : ""}" title="${TP_DAYS_LONG[d]} ${String(h).padStart(2, "0")}:00 — ${v} işlem"></span>`;
    }).join("");
  });
  $("#tp-heat").innerHTML = html;
  let peak = null;
  b.heatmap.forEach((row, d) => row.forEach((v, h) => { if (v && (!peak || v > peak.v)) peak = { v, d, h }; }));
  // Gün toplamları: en yoğun gün
  const dayTot = b.heatmap.map(r => r.reduce((a, c) => a + c, 0));
  const bestDay = dayTot.indexOf(Math.max(...dayTot));
  $("#tp-heat-peak").innerHTML = peak
    ? `En yoğun saat: <b>${TP_DAYS_LONG[peak.d]} ${String(peak.h).padStart(2, "0")}:00</b> · En yoğun gün: <b>${TP_DAYS_LONG[bestDay]}</b>`
    : "Bu dönemde kayıt yok";
  const scale = ["", "l1", "l2", "l3", "l4", "l5"].map(c => `<i class="${c}" style="background:${{ "": "#eff4ff", l1: "#cdeee9", l2: "#8fd3c9", l3: "#3aa597", l4: "#0f766e", l5: "#004a44" }[c]}"></i>`).join("");
  const old = $("#tp-heat-scale"); if (old) old.remove();
  $("#tp-heat").insertAdjacentHTML("afterend", `<div id="tp-heat-scale" class="tp-heat-scale">az ${scale} çok · analiz + karar + forum (yerel saat)</div>`);
}

function tpRenderMix(b) {
  const entries = Object.entries(b.mix), total = entries.reduce((a, [, v]) => a + v, 0);
  const R = 15.915;   // çevre ≈ 100 → dasharray doğrudan yüzde
  let off = 0;
  const arcs = total ? entries.filter(([, v]) => v).map(([k, v]) => {
    const len = v / total * 100, gap = entries.filter(([, x]) => x).length > 1 ? 0.8 : 0;
    const s = `<circle r="${R}" cx="21" cy="21" fill="none" stroke="${TP_DECISION_COLORS[k]}" stroke-width="5.5" stroke-dasharray="${Math.max(0, len - gap)} ${100 - Math.max(0, len - gap)}" stroke-dashoffset="${-off}"><title>${k}: ${v}</title></circle>`;
    off += len; return s;
  }).join("") : "";
  const t = b.totals;
  $("#tp-mix").innerHTML = `
    <div class="tp-donut"><svg viewBox="0 0 42 42" aria-hidden="true"><circle r="${R}" cx="21" cy="21" fill="none" stroke="#eff4ff" stroke-width="5.5"></circle>${arcs}</svg>
      <div class="tp-donut-c"><b>${fmtNum(total)}</b><span>karar</span></div></div>
    <div class="tp-mix-rows">${entries.map(([k, v]) => `<div class="tp-mix-row"><i style="background:${TP_DECISION_COLORS[k]}"></i>${esc(k)}<b>${fmtNum(v)}${total ? ` <span class="text-secondary font-normal">· %${Math.round(v / total * 100)}</span>` : ""}</b></div>`).join("")}</div>
    <div class="tp-agree">${t.agreement_n
      ? `<b>${tpPct(t.agreement)}</b> öneriyle uyum — ${fmtNum(t.agreement_n)} kararın kaçı panelin ön önerisiyle aynı çıktı. Düşük uyum kötü değildir: ekibin veriye kendi yorumunu kattığını gösterir.`
      : "Ön öneriyle karşılaştırılabilecek karar yok."}</div>`;
}

function tpRenderSpot(b) {
  const ppl = b.people;
  const best = (fn, min = 1) => { let top = null; ppl.forEach(p => { const v = fn(p); if (v >= min && (!top || v > top.v)) top = { p, v }; }); return top; };
  const items = [
    { t: "Analiz lideri", icon: "query_stats", tint: "#e3f7f4", ink: "#005c55", pick: best(p => p.analyses), unit: "analiz" },
    { t: "Karar ustası", icon: "gavel", tint: "#ffecdc", ink: "#7d4200", pick: best(p => p.decisions), unit: "karar" },
    { t: "İstikrar", icon: "local_fire_department", tint: "#ffe9e4", ink: "#b0476b", pick: best(p => p.active_days), unit: `/ ${b.range.days} gün aktif` },
    { t: "En büyük ivme", icon: "rocket_launch", tint: "#e7edff", ink: "#3f6fb0",
      pick: best(p => (p.analyses + p.decisions) - (p.prev.analyses + p.prev.decisions)), unit: "işlem artış", plus: true },
    { t: "Öğrenme", icon: "school", tint: "#ecf6dd", ink: "#4d7c0f", pick: best(p => p.lessons_done_period), unit: "ders bitirdi" },
    { t: "Topluluk yardımı", icon: "volunteer_activism", tint: "#efeafe", ink: "#6b5fb5", pick: best(p => p.replies + p.solutions * 1000), unit: "",
      fmt: (p) => `${fmtNum(p.replies)}<small>cevap${p.solutions ? ` · ${p.solutions} çözüm` : ""}</small>` },
  ].filter(x => x.pick);
  $("#tp-spot").innerHTML = items.length ? items.map(x => {
    const p = x.pick.p;
    return `<button type="button" class="tp-spotc" data-uid="${esc(p.user_id)}" style="--tp-tint:${x.tint};--tp-ink:${x.ink}">
      <span class="t"><span class="material-symbols-outlined" aria-hidden="true">${x.icon}</span>${x.t}</span>
      <span class="who">${tpAvatar(p, "sm")}<div><div class="nm">${esc(p.name)}</div><div class="ti">${esc(p.title || p.teams.join(", ") || "—")}</div></div></span>
      <span class="v">${x.fmt ? x.fmt(p) : `${x.plus ? "+" : ""}${fmtNum(x.pick.v)}<small>${x.unit}</small>`}</span></button>`;
  }).join("") : `<div class="tp-spot-empty">Bu dönemde öne çıkacak etkinlik yok.</div>`;
  $$("#tp-spot .tp-spotc").forEach(el => el.addEventListener("click", () => tpOpenDrawer(Number(el.dataset.uid))));
}

function tpRenderAttention(b) {
  const list = b.people.filter(p => p.status === "attention");
  $("#tp-attn-card").style.display = list.length ? "" : "none";
  $("#tp-attn").innerHTML = list.map(p => `
    <button type="button" class="tp-attn-item" data-uid="${esc(p.user_id)}">${tpAvatar(p, "sm")}
      <div class="min-w-0"><div class="nm">${esc(p.name)}</div>
        <div class="text-[11px] text-secondary">Son etkinlik: ${esc(fmtAgo(p.last_active))}</div>
        <div class="fl">${p.flags.map(f => `<span class="chip warn !text-[10px]">${esc(f)}</span>`).join("")}</div></div></button>`).join("");
  $$("#tp-attn .tp-attn-item").forEach(el => el.addEventListener("click", () => tpOpenDrawer(Number(el.dataset.uid))));
}

/** Küçük çizgi grafik (gün sayısı çoksa ~30 kovaya toplanır). */
function tpSpark(series, w = 92, h = 26) {
  let s = series.slice();
  if (s.length > 30) { const k = Math.ceil(s.length / 30), out = []; for (let i = 0; i < s.length; i += k) out.push(s.slice(i, i + k).reduce((a, c) => a + c, 0)); s = out; }
  if (s.length < 2) s = [s[0] || 0, s[0] || 0];
  const max = Math.max(1, ...s), step = w / (s.length - 1);
  const pts = s.map((v, i) => [i * step, h - 3 - (v / max) * (h - 6)]);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
  const area = `${line}L${w},${h}L0,${h}Z`;
  const flat = s.every(v => !v);
  const col = flat ? "#bdc9c6" : "#0f766e";
  return `<svg class="tp-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="${area}" fill="${flat ? "none" : "rgba(15,118,110,.10)"}"/><path d="${line}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>${flat ? "" : `<circle cx="${pts[pts.length - 1][0].toFixed(1)}" cy="${pts[pts.length - 1][1].toFixed(1)}" r="2.2" fill="${col}"/>`}</svg>`;
}

const TP_COLS = [
  { key: "name", label: "Kişi", l: true },
  { key: "analyses", label: "Analiz" },
  { key: "decisions", label: "Karar" },
  { key: "conversion", label: "Dönüşüm", title: "Dönemde analiz edilen ürünlerin karara bağlanan payı" },
  { key: "lists_approved", label: "Listeler", title: "Bu dönem onaylanan / şu an açık kontrol listesi" },
  { key: "training", label: "Eğitim", title: "Tamamlanan / atanan ders (tüm zamanlar)" },
  { key: "forum", label: "Forum", title: "Bu dönem açılan başlık + cevap" },
  { key: "active_days", label: "Aktif gün" },
  { key: "trend", label: "Günlük trend", nosort: true },
  { key: "last_active", label: "Son etkinlik" },
  { key: "status", label: "Durum" },
];
function tpSortVal(p, key) {
  if (key === "name") return p.name.toLocaleLowerCase("tr-TR");
  if (key === "training") return p.lessons_assigned ? p.lessons_done / p.lessons_assigned : -1;
  if (key === "forum") return p.threads + p.replies;
  if (key === "status") return { attention: 2, quiet: 1, active: 0 }[p.status];
  const v = p[key]; return v == null ? -1 : v;
}

function tpRenderTable() {
  const b = tpState.data; if (!b) return;
  const counts = { all: b.people.length, active: 0, quiet: 0, attention: 0 };
  b.people.forEach(p => counts[p.status]++);
  const flt = [["all", "Tümü"], ["active", "Aktif"], ["quiet", "Sessiz"], ["attention", "İlgi gerekiyor"]];
  $("#tp-filter").innerHTML = flt.map(([k, l]) => `<button type="button" data-f="${k}" class="${tpState.filter === k ? "active" : ""}">${l} (${counts[k]})</button>`).join("");
  $$("#tp-filter button").forEach(btn => btn.addEventListener("click", () => { tpState.filter = btn.dataset.f; tpRenderTable(); }));

  const { key, dir } = tpState.sort;
  $("#tp-table thead").innerHTML = `<tr>${TP_COLS.map(c => `<th class="${c.l ? "l" : ""} ${c.key === key ? "sorted" : ""}" data-k="${c.key}" ${c.title ? `title="${esc(c.title)}"` : ""} ${c.nosort ? 'style="cursor:default"' : ""}>${c.label}${c.key === key ? `<span class="material-symbols-outlined">${dir > 0 ? "arrow_upward" : "arrow_downward"}</span>` : ""}</th>`).join("")}</tr>`;
  $$("#tp-table th").forEach(th => {
    const c = TP_COLS.find(x => x.key === th.dataset.k); if (c.nosort) return;
    th.addEventListener("click", () => {
      tpState.sort = tpState.sort.key === c.key ? { key: c.key, dir: -tpState.sort.dir } : { key: c.key, dir: c.key === "name" ? 1 : -1 };
      tpRenderTable();
    });
  });

  const needle = tpState.q.trim().toLocaleLowerCase("tr-TR");
  const rows = b.people
    .filter(p => tpState.filter === "all" || p.status === tpState.filter)
    .filter(p => !needle || [p.name, p.title, ...p.teams].join(" ").toLocaleLowerCase("tr-TR").includes(needle))
    .sort((a, c) => { const x = tpSortVal(a, key), y = tpSortVal(c, key); return (x < y ? -1 : x > y ? 1 : 0) * dir || a.name.localeCompare(c.name, "tr"); });

  $("#tp-table tbody").innerHTML = rows.length ? rows.map(p => {
    const mt = p.decisions;
    const mix = mt ? `<div class="tp-mixbar">${Object.entries(p.mix).map(([k, v]) => v ? `<span style="width:${v / mt * 100}%;background:${TP_DECISION_COLORS[k]}" title="${esc(k)}: ${v}"></span>` : "").join("")}</div>` : "";
    const tr = p.lessons_assigned ? p.lessons_done / p.lessons_assigned : null;
    const [scls, slabel] = TP_STATUS[p.status];
    return `<tr data-uid="${esc(p.user_id)}" tabindex="0">
      <td class="l"><div class="tp-person">${tpAvatar(p)}<div class="min-w-0"><div class="nm">${esc(p.name)}</div>${p.title ? `<div class="ti">${esc(p.title)}</div>` : ""}<div class="tm" title="${esc(p.teams.join(", "))}">${esc(p.teams.join(" · ") || "—")}</div></div></div></td>
      <td class="tp-num"><b>${fmtNum(p.analyses)}</b>${tpDeltaShort(p.analyses, p.prev.analyses)}</td>
      <td class="tp-num"><b>${fmtNum(p.decisions)}</b>${mix}</td>
      <td>${p.products ? `<b>${tpPct(p.conversion)}</b><div class="text-[10.5px] text-secondary">${p.decided_products}/${p.products} ürün</div>` : "—"}</td>
      <td><b>${fmtNum(p.lists_approved)}</b> <span class="text-secondary">/ ${fmtNum(p.lists_open)} açık</span>${p.lists_stale ? `<div class="text-[10.5px] tp-warn-text">${p.lists_stale} bekliyor</div>` : ""}</td>
      <td>${tr == null ? `<span class="text-secondary">atama yok</span>` : `<div class="tp-prog"><div class="tx"><b>${p.lessons_done}/${p.lessons_assigned}</b><span>${p.lessons_overdue.length ? `<span class="tp-warn-text">${p.lessons_overdue.length} gecikmiş</span>` : tpPct(tr)}</span></div><div class="bar"><span class="${p.lessons_overdue.length ? "warn" : ""}" style="width:${tr * 100}%"></span></div></div>`}</td>
      <td>${fmtNum(p.threads + p.replies)}${p.solutions ? `<div class="text-[10.5px] text-primary">${p.solutions} çözüm</div>` : ""}</td>
      <td><b>${fmtNum(p.active_days)}</b><span class="text-secondary">/${b.range.days}</span></td>
      <td>${tpSpark(p.series)}</td>
      <td class="whitespace-nowrap text-secondary">${esc(fmtAgo(p.last_active))}</td>
      <td><span class="chip chip-dot ${scls}" ${p.flags.length ? `title="${esc(p.flags.join(" · "))}"` : ""}>${slabel}</span></td>
    </tr>`;
  }).join("") : `<tr><td colspan="${TP_COLS.length}" class="tp-empty">Bu filtrede kişi yok.</td></tr>`;
  $$("#tp-table tbody tr[data-uid]").forEach(tr => {
    const go = () => tpOpenDrawer(Number(tr.dataset.uid));
    tr.addEventListener("click", go);
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}

function tpCloseDrawer() {
  const d = document.getElementById("tp-drawer");
  if (!d || !d.classList.contains("open")) return;
  d.classList.remove("open"); d.setAttribute("aria-hidden", "true");
}

async function tpOpenDrawer(uid) {
  const b = tpState.data; if (!b) return;
  const p = b.people.find(x => x.user_id === uid); if (!p) return;
  const [scls, slabel] = TP_STATUS[p.status];
  const max = Math.max(1, ...p.series);
  const bars = p.series.map((v, i) => `<span class="${v ? "" : "z"}" style="height:${v ? Math.max(6, v / max * 100) : 4}%" title="${esc(b.daily[i]?.date || "")}: ${v}"></span>`).join("");
  const stat = (k, v, sub = "") => `<div class="tp-d-stat"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="text-[11px] text-secondary mt-0.5">${sub}</div>` : ""}</div>`;
  $("#tp-drawer-body").innerHTML = `
    <div class="tp-d-head">${tpAvatar(p, "lg")}<div class="min-w-0">
      <div id="tp-d-name" class="font-display text-xl font-semibold leading-tight">${esc(p.name)}</div>
      ${p.title ? `<div class="text-sm text-primary">${esc(p.title)}</div>` : ""}
      <div class="flex flex-wrap gap-1 mt-1.5">${p.role ? ROLE_CHIP(p.role) : ""}<span class="chip chip-dot ${scls}">${slabel}</span>${p.teams.map(t => `<span class="chip na">${esc(t)}</span>`).join("")}</div>
    </div></div>
    ${p.flags.length ? `<div class="flex flex-wrap gap-1 mt-3">${p.flags.map(f => `<span class="chip warn">${esc(f)}</span>`).join("")}</div>` : ""}
    <div class="tp-d-grid">
      ${stat("Analiz", fmtNum(p.analyses), tpDeltaShort(p.analyses, p.prev.analyses) || "&nbsp;")}
      ${stat("Karar", fmtNum(p.decisions), tpDeltaShort(p.decisions, p.prev.decisions) || "&nbsp;")}
      ${stat("Dönüşüm", tpPct(p.conversion), p.products ? `${p.decided_products}/${p.products} ürün` : "&nbsp;")}
      ${stat("Öneriyle uyum", tpPct(p.agreement), p.agreement_n ? `${p.agreement_n} karar` : "&nbsp;")}
      ${stat("Liste", `${fmtNum(p.lists_approved)}<span class="text-sm text-secondary"> onay</span>`, `${p.lists_started} yeni · ${p.lists_open} açık`)}
      ${stat("Eğitim", p.lessons_assigned ? `${p.lessons_done}/${p.lessons_assigned}` : "—", p.lessons_done_period ? `bu dönem ${p.lessons_done_period}` : "&nbsp;")}
      ${stat("Forum", fmtNum(p.threads + p.replies), p.solutions ? `${p.solutions} çözüm` : `${p.threads} başlık · ${p.replies} cevap`)}
      ${stat("Aktif gün", `${p.active_days}<span class="text-sm text-secondary">/${b.range.days}</span>`, `önceki: ${p.prev.active_days}`)}
      ${stat("Son etkinlik", `<span class="text-base">${esc(fmtAgo(p.last_active))}</span>`)}
    </div>
    <div class="tp-d-sec"><h4>Günlük analiz + karar</h4><div class="tp-d-bars">${bars}</div></div>
    ${p.lessons_overdue.length ? `<div class="tp-d-sec"><h4>Gecikmiş dersler</h4><div class="tp-d-list">${p.lessons_overdue.map(l => `<div><span class="kw">${esc(l.title)}</span><span class="meta tp-warn-text">son tarih ${esc(l.due_date.split("-").reverse().join("."))}</span></div>`).join("")}</div></div>` : ""}
    <div class="tp-d-sec"><h4>Bu dönemin son kayıtları</h4><div id="tp-d-recent" class="status-line loading">yükleniyor…</div></div>`;
  const d = $("#tp-drawer"); d.classList.add("open"); d.setAttribute("aria-hidden", "false");
  $(".tp-drawer-x", d).focus();

  try {
    const params = new URLSearchParams({ user_id: uid, since: b.range.since, until: b.range.until });
    const r = await apiFetch(`${API_BASE}/api/team/activity?${params}`);
    const a = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(apiErrorText(a, r.status));
    const el = $("#tp-d-recent"); if (!el) return;
    const items = [
      ...(a.queries || []).map(q => ({ at: q.at, kw: q.keyword, mp: q.marketplace, chip: q.verdict ? `<span class="chip ${TM_VERDICT_CLASS[q.verdict] || "na"} !text-[10px]" title="Analizin ön önerisi">Öneri: ${esc(q.verdict)}</span>` : "", kind: "Analiz" })),
      ...(a.decisions || []).map(q => ({ at: q.at, kw: q.keyword, mp: q.marketplace, chip: `<span class="chip ${TM_VERDICT_CLASS[q.decision] || "na"} !text-[10px]">Karar: ${esc(q.decision)}</span>`, kind: "Karar" })),
    ].sort((x, y) => y.at - x.at).slice(0, 12);
    el.className = "";
    el.innerHTML = items.length ? `<div class="tp-d-list">${items.map(it => `
      <div class="cursor-pointer tp-d-rec" data-kw="${esc(it.kw)}" data-mp="${esc(it.mp)}" title="Analizi aç">
        <span class="kw">${tmKeywordHtml(it.kw)} <span class="text-[11px] text-secondary">${esc(it.mp)}</span></span>
        <span class="flex items-center gap-1.5">${it.chip}<span class="meta">${esc(fmtAgo(it.at))}</span></span></div>`).join("")}</div>
      <p class="tp-foot">Kayda tıklamak analizi açar (son 30 günde çekildiyse kayıtlı veri). Tüm kayıtlar Ekip Yönetimi → Aktivite'de.</p>`
      : `<div class="text-sm text-secondary">Bu dönemde analiz ya da karar kaydı yok.</div>`;
    $$("#tp-d-recent .tp-d-rec").forEach(row => row.addEventListener("click", () => { tpCloseDrawer(); tmReanalyze(row.dataset.kw, row.dataset.mp); }));
  } catch (err) {
    const el = $("#tp-d-recent"); if (el) { el.className = "status-line error"; el.textContent = `Hata: ${err.message}`; }
  }
}

(function initPerf() {
  if (!$("#view-perf")) return;
  $$("#tp-period button").forEach(btn => btn.addEventListener("click", () => {
    tpState.period = btn.dataset.p;
    $$("#tp-period button").forEach(x => x.classList.toggle("active", x === btn));
    $("#tp-custom").style.display = tpState.period === "custom" ? "" : "none";
    if (tpState.period === "custom") {
      if (!$("#tp-from").value) { const s = new Date(); s.setDate(s.getDate() - 13); $("#tp-from").value = tpYmd(s); }
      if (!$("#tp-to").value) $("#tp-to").value = tpYmd(new Date());
    }
    loadPerf();
  }));
  ["#tp-from", "#tp-to", "#tp-team"].forEach(sel => $(sel).addEventListener("change", loadPerf));
  $("#tp-refresh").addEventListener("click", loadPerf);
  $("#tp-trello").addEventListener("click", trOpen);
  $("#tr-close").addEventListener("click", trClose);
  $("#tr-modal").addEventListener("click", (e) => { if (e.target.id === "tr-modal") trClose(); });
  $("#tp-q").addEventListener("input", (e) => { tpState.q = e.target.value; tpRenderTable(); });
  $$("#tp-drawer [data-close]").forEach(el => el.addEventListener("click", tpCloseDrawer));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { tpCloseDrawer(); trClose(); } });
})();

// --- Trello aktarımı (Ekip Performansı → Trello; yalnızca owner, tek yönlü) ---
const trState = { status: null, boards: null, lists: {} };
function trClose() { $("#tr-modal").style.display = "none"; }
async function trOpen() {
  $("#tr-modal").style.display = "flex";
  const body = $("#tr-body");
  body.innerHTML = `<div class="status-line loading">yükleniyor…</div>`;
  try {
    trState.status = await pfApi("/api/trello/status");
    if (!trState.status.enabled) { trRenderSetup(); return; }
    if (!trState.boards) trState.boards = (await pfApi("/api/trello/boards")).boards;
    await trRenderForm();
  } catch (err) { body.innerHTML = `<div class="status-line error">Hata: ${esc(err.message)}</div>`; }
}
function trRenderSetup() {
  $("#tr-body").innerHTML = `
    <p class="text-sm">Trello henüz bağlı değil. Bir kez yapılacak kurulum:</p>
    <ol class="text-sm list-decimal pl-5 flex flex-col gap-2 leading-relaxed">
      <li>Trello'da kartların düşeceği panoyu ve listeleri oluşturun (ör. "Ekip Performansı" ve "Kişiler").</li>
      <li><a class="text-primary underline" href="https://trello.com/power-ups/admin" target="_blank" rel="noopener noreferrer">trello.com/power-ups/admin</a> → <b>New</b> ile bir entegrasyon oluşturun → <b>API key</b> sekmesinde anahtarı üretin.</li>
      <li>Aynı sayfadaki <b>Token</b> bağlantısına tıklayıp izin verin; çıkan izin kodunu kopyalayın.</li>
      <li>Vercel → proje → Settings → Environment Variables'a <code>TRELLO_API_KEY</code> ve <code>TRELLO_TOKEN</code> olarak ekleyin (Production), ardından yeniden deploy edin.</li>
      <li>Bu pencereyi tekrar açın: pano ve listeleri seçip kaydedin.</li>
    </ol>
    <p class="text-xs text-secondary">Anahtar ve izin kodunu panele ya da sohbete yazmayın; yalnızca Vercel'e girin. Kartlar bu izin kodunun sahibi Trello hesabı adına açılır.</p>`;
}
async function trLoadLists(boardId) {
  if (!boardId) return [];
  if (!trState.lists[boardId]) trState.lists[boardId] = (await pfApi(`/api/trello/boards/${encodeURIComponent(boardId)}/lists`)).lists;
  return trState.lists[boardId];
}
async function trRenderForm() {
  const cfg = trState.status.settings || {};
  const boards = trState.boards || [];
  const boardId = cfg.board_id && boards.some(b => b.id === cfg.board_id) ? cfg.board_id : (boards[0] || {}).id || "";
  const ls = cfg.last_sync;
  const chk = (id, on, text, hint = "") => `<label class="flex items-start gap-2 text-sm"><input type="checkbox" id="${id}" class="mt-1" ${on ? "checked" : ""}><span>${text}${hint ? `<span class="block text-xs text-secondary">${hint}</span>` : ""}</span></label>`;
  $("#tr-body").innerHTML = `
    ${boards.length ? "" : `<div class="status-line error">Bağlı Trello hesabında açık pano yok — önce Trello'da bir pano oluşturun.</div>`}
    <div class="text-xs font-semibold uppercase tracking-wide text-secondary">Nereye</div>
    <label class="flex flex-col gap-1 text-sm">Pano<select id="tr-board" class="field">${boards.map(b => `<option value="${esc(b.id)}" ${b.id === boardId ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>
    <label class="flex flex-col gap-1 text-sm">Özet kartları (haftalık / aylık / elle) hangi listeye?<select id="tr-summary" class="field"></select></label>
    <label class="flex flex-col gap-1 text-sm">Kişi kartları hangi listeye?<span class="text-xs text-secondary">Her kişiye tek kalıcı kart: kapakta kişisel performans panosu, durum etiketi, kartın yüzünde sayılar, günlük ayrıntı yorumları.</span><select id="tr-people" class="field"></select></label>
    <div class="text-xs font-semibold uppercase tracking-wide text-secondary mt-1">Ne zaman</div>
    ${chk("tr-auto", (cfg.auto ?? cfg.auto_weekly) !== false, "Her sabah otomatik aktar", "Haftanın özet kartı güncellenir; kişi kartlarına dünün ayrıntısı yorum olarak eklenir.")}
    ${chk("tr-monthly", cfg.monthly !== false, "Her ayın 1'inde aylık rapor kartı", "Geçen ayın tamamı için ayrı bir özet kartı (\"Aylık rapor\" etiketiyle).")}
    <label class="flex flex-col gap-1 text-sm">Otomatik aktarımda ekip<select id="tr-team" class="field">${$("#tp-team").innerHTML}</select></label>
    <div class="text-xs font-semibold uppercase tracking-wide text-secondary mt-1">Kişi kartları</div>
    ${chk("tr-cf", cfg.custom_fields !== false, "Kartın yüzünde sayılar (Analiz · Karar · Aktif gün)", "Trello özel alanları olarak eklenir; pano görünümünde kartı açmadan okunur.")}
    <div class="flex flex-col gap-2">
      <div class="text-sm">Kişi ↔ Trello üyesi <span class="text-xs text-secondary block">Eşleşen üye kendi kartına atanır; günlük yorumlar ona Trello bildirimi olarak da gider. Ad birebir tutanlar önerildi — kontrol edip kaydedin.</span></div>
      <div id="tr-members" class="flex flex-col gap-1.5 max-h-64 overflow-y-auto pr-1"><div class="status-line loading">yükleniyor…</div></div>
    </div>
    <div class="flex flex-wrap gap-2 border-t border-hairline pt-4"><button type="button" id="tr-save" class="btn btn-primary">Kaydet</button>
      <button type="button" id="tr-send" class="btn btn-outline" ${cfg.summary_list_id ? "" : "disabled"}><span class="material-symbols-outlined">send</span>Seçili dönemi şimdi gönder</button></div>
    <div id="tr-msg" class="text-xs"></div>
    ${ls ? `<div class="text-xs text-secondary border-t border-hairline pt-3">Son aktarım${ls.auto ? " (otomatik)" : ""}${ls.monthly ? " — aylık rapor" : ""}: ${esc(new Date(ls.at * 1000).toLocaleString("tr-TR"))} · ${esc(ls.period)} · ${esc(ls.team)} · ${esc(ls.people)} kişi kartı${ls.card_url && /^https:\/\/trello\.com\//.test(ls.card_url) ? ` · <a class="text-primary underline" href="${esc(ls.card_url)}" target="_blank" rel="noopener noreferrer">kartı aç</a>` : ""}${ls.errors ? `<details class="mt-1"><summary class="text-error cursor-pointer">${esc(ls.errors)} uyarı (kartlar gitti, bazı ekler/ayrıntılar eksik)</summary><ul class="list-disc pl-5 mt-1">${(ls.error_samples || []).map(e => `<li>${esc(e)}</li>`).join("")}</ul></details>` : ""}</div>` : ""}`;
  $("#tr-team").value = cfg.team_id ? String(cfg.team_id) : "";
  const fillLists = async () => {
    const lists = await trLoadLists($("#tr-board").value).catch(err => { $("#tr-msg").textContent = `Hata: ${err.message}`; return []; });
    const opt = (sel) => lists.map(l => `<option value="${esc(l.id)}" ${l.id === sel ? "selected" : ""}>${esc(l.name)}</option>`).join("");
    $("#tr-summary").innerHTML = opt(cfg.summary_list_id);
    $("#tr-people").innerHTML = `<option value="">Kişi kartı açma</option>` + opt(cfg.people_list_id);
  };
  const fillMembers = async () => {
    const box = $("#tr-members"), bid = $("#tr-board").value;
    if (!bid) { box.innerHTML = ""; return; }
    try {
      const d = await pfApi(`/api/trello/boards/${encodeURIComponent(bid)}/members`);
      const saved = bid === cfg.board_id ? (cfg.members || {}) : {};
      if (!d.people.length) { box.innerHTML = `<div class="text-xs text-secondary">Ekipte kişi yok.</div>`; return; }
      const few = d.members.length < d.people.length;
      const hint = `<div class="text-xs rounded-lg p-2.5 ${few ? "bg-amber-50 text-amber-900" : "text-secondary"}">Listede yalnızca bu Trello panosunun üyeleri çıkar — şu an <b>${esc(d.members.length)}</b> üye: ${d.members.map(m => esc(m.name)).join(", ") || "—"}.${few ? " Diğer ekip arkadaşlarını eşleştirmek için önce Trello'da panoya davet edin (pano → Paylaş → e-posta ile davet), sonra bu pencereyi yeniden açın. Trello hesabı olmayan kişiyi \"eşleştirme yok\" bırakın — kartı yine açılır, yalnızca karta atanmaz." : ""}</div>`;
      box.innerHTML = hint + d.people.map(p => {
        const cur = saved[String(p.id)] ?? d.suggested[String(p.id)] ?? "";
        const sug = !saved[String(p.id)] && d.suggested[String(p.id)];
        return `<div class="flex items-center gap-2 text-sm"><span class="flex-1 min-w-0 truncate">${esc(p.name)}${p.title ? ` <span class="text-xs text-secondary">${esc(p.title)}</span>` : ""}</span>
          <select class="field !py-1 text-sm max-w-[55%]" data-uid="${esc(p.id)}"><option value="">— eşleştirme yok —</option>${d.members.map(m => `<option value="${esc(m.id)}" ${m.id === cur ? "selected" : ""}>${esc(m.name)}${m.username ? ` (@${esc(m.username)})` : ""}</option>`).join("")}</select>
          ${sug ? `<span class="chip ok" title="Ada göre önerildi">öneri</span>` : ""}</div>`;
      }).join("");
    } catch (err) { box.innerHTML = `<div class="text-xs text-error">Üyeler alınamadı: ${esc(err.message)}</div>`; }
  };
  $("#tr-board").addEventListener("change", () => { fillLists(); fillMembers(); });
  await fillLists();
  fillMembers();
  $("#tr-save").addEventListener("click", trSave);
  $("#tr-send").addEventListener("click", trSend);
}
async function trSave() {
  const msg = $("#tr-msg"); msg.className = "text-xs"; msg.textContent = "kaydediliyor…";
  try {
    const team = $("#tr-team").value;
    const members = {};
    $$("#tr-members select[data-uid]").forEach(s => { if (s.value) members[s.dataset.uid] = s.value; });
    const r = await pfApi("/api/trello/settings", { method: "PUT", body: JSON.stringify({
      board_id: $("#tr-board").value, summary_list_id: $("#tr-summary").value, people_list_id: $("#tr-people").value || null,
      auto: $("#tr-auto").checked, monthly: $("#tr-monthly").checked, custom_fields: $("#tr-cf").checked,
      team_id: team ? Number(team) : null, tz: -new Date().getTimezoneOffset(), members }) });
    trState.status.settings = r.settings;
    msg.className = "text-xs text-primary"; msg.textContent = `Kaydedildi${Object.keys(members).length ? ` · ${Object.keys(members).length} kişi Trello üyesiyle eşleşti` : ""}.`;
    $("#tr-send").disabled = false;
  } catch (err) { msg.className = "text-xs text-error"; msg.textContent = `Hata: ${err.message}`; }
}
async function trSend() {
  const msg = $("#tr-msg"), btn = $("#tr-send");
  const rng = tpRange();
  if (!rng) { msg.className = "text-xs text-error"; msg.textContent = "Önce sayfada geçerli bir dönem seçin."; return; }
  const team = $("#tp-team").value;
  btn.disabled = true; msg.className = "text-xs"; msg.textContent = "Trello'ya gönderiliyor…";
  try {
    const r = await pfApi("/api/trello/sync/performance", { method: "POST", body: JSON.stringify({
      since: rng.since, until: rng.until, team_id: team ? Number(team) : null, tz: -new Date().getTimezoneOffset() }) });
    msg.className = "text-xs text-primary";
    msg.innerHTML = `${r.card_created ? "Kart oluşturuldu" : "Kart güncellendi"} (${esc(r.period)} · ${esc(r.team)})${r.people ? ` · ${esc(r.people)} kişi kartı` : ""}` +
      (r.warnings ? ` · <span class="text-error">${esc(r.warnings)} uyarı — ayrıntı aşağıda</span>` : "") +
      (/^https:\/\/trello\.com\//.test(r.card_url || "") ? ` · <a class="text-primary underline" href="${esc(r.card_url)}" target="_blank" rel="noopener noreferrer">Trello'da aç</a>` : "");
    trState.status = await pfApi("/api/trello/status");
    const keep = msg.innerHTML;
    await trRenderForm();
    $("#tr-msg").className = "text-xs text-primary"; $("#tr-msg").innerHTML = keep;
  } catch (err) { msg.className = "text-xs text-error"; msg.textContent = `Hata: ${err.message}`; }
  finally { const b = $("#tr-send"); if (b) b.disabled = false; }
}

// --- Slack (Ekip Yönetimi → Slack; yalnızca owner) — bildirim DM'leri, kanal paylaşımları, Slack'ten forum cevabı ---
const slState = { status: null, channels: null, people: null };
function slClose() { $("#sl-modal").style.display = "none"; }
async function slOpen() {
  $("#sl-modal").style.display = "flex";
  $("#sl-body").innerHTML = `<div class="status-line loading">yükleniyor…</div>`;
  try {
    slState.status = await pfApi("/api/slack/status");
    if (!slState.status.enabled) { slRenderSetup(); return; }
    if (slState.status.error) { $("#sl-body").innerHTML = `<div class="status-line error">${esc(slState.status.error)}</div>` + slSetupHtml(true); slBindCopy(); return; }
    slState.channels = (await pfApi("/api/slack/channels")).channels;
    slRenderForm();
  } catch (err) { $("#sl-body").innerHTML = `<div class="status-line error">Hata: ${esc(err.message)}</div>`; }
}
function slSetupHtml(collapsed) {
  const st = slState.status || {};
  const manifest = JSON.stringify(st.manifest || {}, null, 2);
  const steps = `
    <ol class="text-sm list-decimal pl-5 flex flex-col gap-2 leading-relaxed">
      ${st.base_url_set ? "" : `<li class="text-error">Önce Vercel'e <code>APP_BASE_URL</code> (panelin https adresi) girin — Slack'teki bağlantılar ve yanıt adresi buradan kurulur.</li>`}
      <li><a class="text-primary underline" href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noopener noreferrer">api.slack.com/apps</a> → <b>Create New App</b> → <b>From a manifest</b> → çalışma alanını seçin → aşağıdaki bildirimi (JSON) yapıştırıp <b>Create</b>.</li>
      <li><b>Install to Workspace</b> → izin verin. <b>OAuth &amp; Permissions</b> sayfasındaki <b>Bot User OAuth Token</b>'ı (xoxb-…) kopyalayın.</li>
      <li><b>Basic Information</b> → <b>Signing Secret</b>'ı kopyalayın (Slack'ten yanıt yazabilmek için).</li>
      <li>Vercel → proje → Settings → Environment Variables'a <code>SLACK_BOT_TOKEN</code> ve <code>SLACK_SIGNING_SECRET</code> olarak ekleyin (Production), ardından yeniden deploy edin.</li>
      <li>Slack'te bildirimlerin düşeceği kanalı açın (özel kanalsa içinde <code>/invite @Hercules</code> yazın), sonra bu pencereyi tekrar açıp kanalı seçin.</li>
      <li>Slack <b>Event Subscriptions</b> sayfasında adres "Verified" görünmüyorsa <b>Retry</b>'a basın.</li>
    </ol>
    ${st.events_url ? `<div class="text-xs text-secondary">Yanıt adresi (Request URL): <code class="break-all">${esc(st.events_url)}</code></div>` : ""}
    <div class="flex flex-col gap-1.5"><div class="flex items-center justify-between gap-2"><span class="text-xs font-semibold uppercase tracking-wide text-secondary">Uygulama bildirimi (manifest)</span>
      <button type="button" id="sl-copy" class="btn btn-outline !py-1 text-xs"><span class="material-symbols-outlined">content_copy</span>Kopyala</button></div>
      <textarea id="sl-manifest" class="field font-mono text-[11px] h-40" readonly>${esc(manifest)}</textarea></div>
    <p class="text-xs text-secondary">Token ve secret'ı panele ya da sohbete yazmayın; yalnızca Vercel'e girin. Mesajlar "Hercules" botu adına gider.</p>`;
  return collapsed ? `<details class="border-t border-hairline pt-3"><summary class="text-sm cursor-pointer text-secondary">Kurulum adımları ve uygulama bildirimi</summary><div class="flex flex-col gap-3 mt-3">${steps}</div></details>` : steps;
}
function slBindCopy() {
  const b = $("#sl-copy"); if (!b) return;
  b.addEventListener("click", async () => {
    const ta = $("#sl-manifest");
    try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand("copy"); }
    b.innerHTML = `<span class="material-symbols-outlined">check</span>Kopyalandı`;
  });
}
function slRenderSetup() {
  $("#sl-body").innerHTML = `<p class="text-sm">Slack henüz bağlı değil. Bir kez yapılacak kurulum:</p>` + slSetupHtml(false);
  slBindCopy();
}
function slRenderForm() {
  const st = slState.status, cfg = st.settings || {}, ev = cfg.events || {}, ws = st.workspace || {};
  const chans = slState.channels || [];
  const chk = (id, on, text, hint = "") => `<label class="flex items-start gap-2 text-sm"><input type="checkbox" id="${id}" class="mt-1" ${on ? "checked" : ""}><span>${text}${hint ? `<span class="block text-xs text-secondary">${hint}</span>` : ""}</span></label>`;
  const lr = cfg.last_reminder;
  $("#sl-body").innerHTML = `
    <div class="text-sm">Bağlı çalışma alanı: <b>${esc(ws.team || "—")}</b></div>
    ${st.two_way ? "" : `<div class="text-xs rounded-lg p-2.5 bg-amber-50 text-amber-900">Slack'ten yanıt yazma kapalı: Vercel'e <code>SLACK_SIGNING_SECRET</code> ekleyin. Bildirimler yine gider.</div>`}
    ${st.base_url_set ? "" : `<div class="text-xs rounded-lg p-2.5 bg-amber-50 text-amber-900"><code>APP_BASE_URL</code> tanımlı değil — Slack mesajlarında panele bağlantı olmaz.</div>`}
    <div class="text-xs font-semibold uppercase tracking-wide text-secondary">Kanal</div>
    <label class="flex flex-col gap-1 text-sm">Paylaşımlar hangi kanala?<select id="sl-channel" class="field"><option value="">— kanala paylaşma —</option>${chans.map(c => `<option value="${esc(c.id)}" ${c.id === cfg.channel_id ? "selected" : ""}>${c.private ? "🔒" : "#"} ${esc(c.name)}${c.is_member ? "" : (c.private ? " (bot üye değil)" : "")}</option>`).join("")}</select>
      <span class="text-xs text-secondary">Özel kanal listede yoksa Slack'te kanalda <code>/invite @Hercules</code> yazıp pencereyi yeniden açın.</span></label>
    ${chk("sl-ev-forum", ev.forum !== false, "Forumdaki yeni başlıklar ve bültenler", "Her başlık kanala bir mesaj olarak düşer; altına yazılan yanıt panelde cevap olur.")}
    ${chk("sl-ev-replies", ev.replies !== false, "Başlıklara gelen cevaplar", "Başlığın kanal mesajının altına (thread) eklenir.")}
    ${chk("sl-ev-lessons", ev.lessons !== false, "Yeni dersler / görevler")}
    ${chk("sl-ev-due", ev.due !== false, "Ders/görev son tarih hatırlatmaları", "Her sabah: son tarihi yaklaşan, bugün olan ve geçen (7 güne kadar) dersler, kaç kişinin tamamladığıyla.")}
    <label class="flex items-center gap-2 text-sm">Son tarihten kaç gün önce hatırlatılsın?<input type="number" id="sl-due-days" class="field !w-20 !py-1" min="0" max="14" value="${esc(cfg.due_days ?? 2)}"></label>
    ${chk("sl-team", cfg.team_threads !== false, "\"Sadece ekip\" başlıkları da kanala gitsin", "Kanalda ekip dışından kişi varsa kapatın — o başlıklar yalnızca panelde ve ekip üyelerinin DM'lerinde kalır.")}
    <div class="text-xs font-semibold uppercase tracking-wide text-secondary mt-1">Kişiye özel mesaj (DM)</div>
    ${chk("sl-dm", cfg.dm !== false, "Panel bildirimleri kişilere Slack DM'i olarak da gitsin", "Başlığına cevap, bahsetme, çözüm, faydalı oy, ders ataması ve tamamlamadığı derslerin son tarihi. Her kişi Profilim → Bildirim Ayarları'ndan kendi DM'lerini kapatabilir.")}
    <div class="flex flex-wrap gap-2 border-t border-hairline pt-4"><button type="button" id="sl-save" class="btn btn-primary">Kaydet</button>
      <button type="button" id="sl-test" class="btn btn-outline" ${cfg.channel_id ? "" : "disabled"}><span class="material-symbols-outlined">send</span>Kanala deneme mesajı</button></div>
    <div id="sl-msg" class="text-xs"></div>
    ${lr ? `<div class="text-xs text-secondary">Son hatırlatma taraması: ${esc(new Date(lr.at * 1000).toLocaleString("tr-TR"))} · ${esc(lr.lessons)} ders · kanala ${esc(lr.channel)} · ${esc(lr.dms)} kişiye DM</div>` : ""}
    <div class="border-t border-hairline pt-4 flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2"><div class="text-sm">Kişi ↔ Slack hesabı <span class="text-xs text-secondary block">Doğrulanmış panel e-postası Slack'teki e-postayla aynı olan kişiler otomatik eşleşir. Farklıysa elle seçin.</span></div>
        <button type="button" id="sl-rematch" class="btn btn-outline !py-1 text-xs shrink-0">Yeniden eşleştir</button></div>
      <div id="sl-people" class="flex flex-col gap-1.5 max-h-72 overflow-y-auto pr-1"><div class="status-line loading">yükleniyor…</div></div>
    </div>
    ${slSetupHtml(true)}`;
  slBindCopy();
  $("#sl-save").addEventListener("click", slSave);
  $("#sl-test").addEventListener("click", slTest);
  $("#sl-rematch").addEventListener("click", () => slLoadPeople(true));
  slLoadPeople(false);
}
async function slLoadPeople(force) {
  const box = $("#sl-people");
  box.innerHTML = `<div class="status-line loading">${force ? "eşleştiriliyor…" : "yükleniyor…"}</div>`;
  try {
    slState.people = await pfApi(`/api/slack/people${force ? "?force=true" : ""}`);
    slRenderPeople();
  } catch (err) { box.innerHTML = `<div class="text-xs text-error">Kişiler alınamadı: ${esc(err.message)}</div>`; }
}
function slRenderPeople() {
  const d = slState.people, box = $("#sl-people");
  if (!d.people.length) { box.innerHTML = `<div class="text-xs text-secondary">Kullanıcı yok.</div>`; return; }
  box.innerHTML = `<div class="text-xs text-secondary">${esc(d.linked)} / ${esc(d.people.length)} kişi eşleşti.</div>` + d.people.map(p => {
    const val = p.mode === "off" ? "off" : p.mode === "manual" ? p.slack_user_id : "auto";
    const state = p.mode === "off" ? `<span class="chip na">kapalı</span>`
      : p.slack_user_id ? `<span class="chip ok" title="${esc(p.slack_name || "")}">eşleşti</span>`
      : `<span class="chip warn" title="${p.email_verified ? "Slack'te bu e-postayla kimse yok" : "panel e-postası doğrulanmamış"}">${p.email_verified ? "eşleşmedi" : "e-posta doğrulanmadı"}</span>`;
    return `<div class="flex items-center gap-2 text-sm"><span class="flex-1 min-w-0 truncate" title="${esc(p.email)}">${esc(p.name)}${p.title ? ` <span class="text-xs text-secondary">${esc(p.title)}</span>` : ""}${p.mode === "auto" && p.slack_name ? ` <span class="text-xs text-secondary">→ ${esc(p.slack_name)}</span>` : ""}</span>
      <select class="field !py-1 text-sm max-w-[50%]" data-uid="${esc(p.id)}">
        <option value="auto" ${val === "auto" ? "selected" : ""}>Otomatik (e-posta)</option>
        ${d.slack_users.map(u => `<option value="${esc(u.id)}" ${val === u.id ? "selected" : ""}>${esc(u.name)}${u.handle ? ` (@${esc(u.handle)})` : ""}</option>`).join("")}
        <option value="off" ${val === "off" ? "selected" : ""}>Slack kapalı</option>
      </select>${state}</div>`;
  }).join("");
  $$("#sl-people select[data-uid]").forEach(sel => sel.addEventListener("change", async () => {
    const v = sel.value, mode = v === "auto" || v === "off" ? v : "manual";
    sel.disabled = true;
    try {
      await pfApi(`/api/slack/people/${encodeURIComponent(sel.dataset.uid)}`, { method: "PUT", body: JSON.stringify({ mode, slack_user_id: mode === "manual" ? v : null }) });
      await slLoadPeople(false);
    } catch (err) { sel.disabled = false; $("#sl-msg").className = "text-xs text-error"; $("#sl-msg").textContent = `Hata: ${err.message}`; }
  }));
}
async function slSave() {
  const msg = $("#sl-msg"); msg.className = "text-xs"; msg.textContent = "kaydediliyor…";
  try {
    const r = await pfApi("/api/slack/settings", { method: "PUT", body: JSON.stringify({
      channel_id: $("#sl-channel").value || null,
      events: { forum: $("#sl-ev-forum").checked, replies: $("#sl-ev-replies").checked, lessons: $("#sl-ev-lessons").checked, due: $("#sl-ev-due").checked },
      team_threads: $("#sl-team").checked, due_days: Math.max(0, Math.min(14, Number($("#sl-due-days").value) || 0)),
      dm: $("#sl-dm").checked, tz: -new Date().getTimezoneOffset() }) });
    slState.status.settings = r.settings;
    msg.className = "text-xs text-primary"; msg.textContent = r.settings.channel_name ? `Kaydedildi · #${r.settings.channel_name}` : "Kaydedildi.";
    $("#sl-test").disabled = !r.settings.channel_id;
  } catch (err) { msg.className = "text-xs text-error"; msg.textContent = `Hata: ${err.message}`; }
}
async function slTest() {
  const msg = $("#sl-msg"); msg.className = "text-xs"; msg.textContent = "gönderiliyor…";
  try { await pfApi("/api/slack/test", { method: "POST" }); msg.className = "text-xs text-primary"; msg.textContent = "Deneme mesajı kanala gönderildi."; }
  catch (err) { msg.className = "text-xs text-error"; msg.textContent = `Hata: ${err.message}`; }
}
(function initSlack() {
  if (!$("#sl-modal")) return;
  $("#tg-slack").addEventListener("click", slOpen);
  $("#sl-close").addEventListener("click", slClose);
  $("#sl-modal").addEventListener("click", (e) => { if (e.target.id === "sl-modal") slClose(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") slClose(); });
})();
