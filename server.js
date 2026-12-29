// =============================================================================
// Oyuncu paneli sunucusu (TEK DOSYA). Bu klasör bot klasörünün İÇİNDE olmalı:
//   bot/  (index.js, config.json, data/)
//     site/  (server.js, config.json, package.json, index.html)   <- burası
// Çalıştırma:  npm install  ->  npm start
// Site botun data/*.json dosyalarını SADECE OKUR, hiçbir şeyi değiştirmez.
// =============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieSession = require('cookie-session');

// ---------------------------------------------------------------- AYARLAR ----
// Site Vercel'de, bot Katabump'ta. Veri botun "Site API"sinden çekilir (siteApi.js).
function jsonOku(yol, varsayilan = {}) {
  try { return JSON.parse(fs.readFileSync(yol, 'utf8')); } catch (_) { return varsayilan; }
}
const c = jsonOku(path.join(__dirname, 'config.json'), {}); // sadece gizli OLMAYAN ayarlar (örn. discordClientId)
const env = process.env;
const dolu = (v) => v && !String(v).startsWith('BURAYA');

const CLIENT_ID = env.DISCORD_CLIENT_ID || (dolu(c.discordClientId) ? c.discordClientId : '');
const CLIENT_SECRET = env.DISCORD_CLIENT_SECRET;
const SESSION_SECRET = env.SESSION_SECRET;
const BOT_API_URL = String(env.BOT_API_URL || c.botApiUrl || '').replace(/\/+$/, '');
const BOT_API_KEY = env.BOT_API_KEY;
const SITE_URL = String(env.SITE_URL || c.siteUrl || (env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + env.VERCEL_PROJECT_PRODUCTION_URL : 'http://localhost:3001')).replace(/\/+$/, '');
const REDIRECT_URI = `${SITE_URL}/auth/callback`;
const PORT = Number(env.PORT || c.port) || 3001;
const PROD = SITE_URL.startsWith('https://');

const EKSIK = Object.entries({ DISCORD_CLIENT_ID: CLIENT_ID, DISCORD_CLIENT_SECRET: CLIENT_SECRET, SESSION_SECRET, BOT_API_URL, BOT_API_KEY })
  .filter(([, v]) => !dolu(v)).map(([k]) => k);
if (EKSIK.length) console.error('Eksik ayar:', EKSIK.join(', '));

// ------------------------------------------------------------ BOT VERİSİ ----
async function botApi(yol) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(BOT_API_URL + yol, { headers: { 'x-api-key': BOT_API_KEY, 'ngrok-skip-browser-warning': 'true' }, signal: ctrl.signal });
    if (!r.ok) throw new Error('bot api ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// Bota JSON POST (para transferi). 4xx cevaplarını fırlatmaz, {status, json} döndürür; ağ/zaman aşımında fırlatır.
async function botApiPost(yol, govde) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(BOT_API_URL + yol, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'x-api-key': BOT_API_KEY, 'content-type': 'application/json', 'ngrok-skip-browser-warning': 'true' },
      body: JSON.stringify(govde),
    });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  } finally { clearTimeout(t); }
}

// Bota GET; 4xx cevaplarını fırlatmaz, {status, json} döndürür.
async function botApiDurum(yol) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch(BOT_API_URL + yol, { headers: { 'x-api-key': BOT_API_KEY, 'ngrok-skip-browser-warning': 'true' }, signal: ctrl.signal });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  } finally { clearTimeout(t); }
}

let ayarOnbellek = { t: 0, v: null };
const VARSAYILAN_AYAR = { siteAdi: 'Roleplay', davet: null, varsayilanSlot: 10, banEsik: 100, erlc: {} };
async function siteAyarlari() {
  if (ayarOnbellek.v && Date.now() - ayarOnbellek.t < 60000) return ayarOnbellek.v;
  try { ayarOnbellek = { t: Date.now(), v: { ...VARSAYILAN_AYAR, ...(await botApi('/site-api/ayar')) } }; }
  catch (err) { console.error('[ayar]', err.message); if (!ayarOnbellek.v) return VARSAYILAN_AYAR; }
  return ayarOnbellek.v;
}

// ---------------------------------------------------------------- ROBLOX ----
const avatarCache = new Map(), idCache = new Map();
async function robloxJson(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try { const r = await fetch(url, { ...opts, signal: ctrl.signal }); return r.ok ? await r.json() : null; }
  catch (_) { return null; } finally { clearTimeout(t); }
}
async function robloxAvatar(id) {
  if (!id) return null;
  const k = avatarCache.get(id);
  if (k && Date.now() - k.t < 600000) return k.url;
  const j = await robloxJson(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${encodeURIComponent(id)}&size=420x420&format=Png&isCircular=false`);
  const url = j && j.data && j.data[0] && j.data[0].state === 'Completed' ? j.data[0].imageUrl : null;
  if (url) avatarCache.set(id, { url, t: Date.now() });
  return url || (k ? k.url : null);
}
async function robloxId(kullaniciAdi) {
  if (!kullaniciAdi) return null;
  const a = kullaniciAdi.toLowerCase(), k = idCache.get(a);
  if (k && Date.now() - k.t < 3600000) return k.id;
  const j = await robloxJson('https://users.roblox.com/v1/usernames/users', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usernames: [kullaniciAdi], excludeBannedUsers: false }),
  });
  const id = j && j.data && j.data[0] ? j.data[0].id : null;
  if (id) idCache.set(a, { id, t: Date.now() });
  return id;
}

// ----------------------------------------------------------------- PROFİL ----
function adSoyad(tam) {
  const p = String(tam || '').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return { ad: '-', soyad: '-' };
  if (p.length === 1) return { ad: p[0], soyad: '-' };
  return { ad: p.slice(0, -1).join(' '), soyad: p[p.length - 1] };
}
function karakterBicimle(k, aktif, slot, ayar) {
  if (!k) return null;
  const nakit = Number(k.nakit) || 0, banka = Number(k.banka) || 0;
  const env = Array.isArray(k.envanter) ? k.envanter : [];
  const say = {}; for (const e of env) say[e] = (say[e] || 0) + 1;
  return {
    slot, aktif, tamAd: k.karakterAdi || '-', ...adSoyad(k.karakterAdi),
    yas: k.karakterYasi || '-', hikaye: k.karakterHikayesi || '',
    nakit, banka, karaPara: Number(k.karaPara) || 0, toplam: nakit + banka,
    ehliyet: !!k.ehliyet,
    araclar: Array.isArray(k.araclar) ? k.araclar.map(String) : [],
    envanter: Object.entries(say).map(([ad, adet]) => ({ ad, adet })),
    envanterDolu: env.length, envanterKapasite: Number(k.maxSlot) || ayar.varsayilanSlot,
    olusturma: k.tarih || null,
  };
}
async function profilGetir(id) {
  const ayar = await siteAyarlari();
  const v = await botApi('/site-api/profil/' + encodeURIComponent(id)); // bota ulaşılamazsa hata fırlatır
  const aktif = v.aktif || null, slotlar = v.slotlar || null, kayit = v.kayit || null, verify = v.verify || null;
  const uyarilar = Array.isArray(v.uyarilar) ? v.uyarilar : [];

  if (!aktif && !(kayit && kayit.durum === 'onaylandi')) return { durum: 'kayitsiz' };

  const karakterler = [];
  if (slotlar && (slotlar.slot1 || slotlar.slot2)) {
    const aktifSlot = slotlar.aktifSlot || 1;
    for (const n of [1, 2]) {
      const k = karakterBicimle(n === aktifSlot ? aktif : slotlar['slot' + n], n === aktifSlot, n, ayar);
      if (k) karakterler.push(k);
    }
  } else if (aktif) karakterler.push(karakterBicimle(aktif, true, 1, ayar));

  let rid = verify && verify.robloxId ? verify.robloxId : null;
  const rad = (verify && verify.robloxUsername) || (aktif && aktif.robloxAd) || (kayit && kayit.robloxAd) || null;
  if (!rid && kayit && kayit.robloxLink) { const m = String(kayit.robloxLink).match(/users\/(\d+)/); if (m) rid = Number(m[1]); }
  if (!rid && rad) rid = await robloxId(rad);
  const avatar = (await robloxAvatar(rid)) || (verify && verify.avatarUrl) || (aktif && aktif.avatarUrl) || null;

  return {
    durum: karakterler.length ? 'tamam' : 'sadece_kayit',
    roblox: { kullaniciAdi: rad, id: rid, avatar, profilLink: rid ? `https://www.roblox.com/users/${rid}/profile` : null },
    karakterler,
    uyari: { sayi: uyarilar.length, puan: uyarilar.reduce((t, u) => t + (Number(u.puan) || 0), 0), banEsik: ayar.banEsik },
  };
}

// ------------------------------------------------------- BOT ÖZELLİKLERİ ----
const para = (n) => '$' + Number(n).toLocaleString('tr-TR');
const aralik = (a, b) => `${para(a)} - ${para(b)}`;
function oyunIci(e) {
  const kargo = e.kargo || {}, posta = e.posta || {}, taksi = e.taksi || {}, kazi = e.kaziKazan || {};
  const kimlik = e.kimlikIste || {}, yardim = e.ilkYardim || {}, tm = e.taksiMesai || {}, km = e.kuryeMesai || {};
  const ak = (o) => !o || o.aktif !== false;
  const biletler = Array.isArray(kazi.biletler) ? kazi.biletler.map(para).join(' / ') : '$20 / $50 / $100';
  const pr = kargo.parseller || [400, 411];
  return [
    { komut: e.webhookIhbarAnahtarKelime || ';ihbar', arguman: '<mesaj>', kategori: 'Acil Durum', aktif: true, ad: 'İhbar',
      aciklama: `Oyun içinden yetkililere ihbar gönderir. İhbar otomatik olarak Discord'daki ihbar kanalına düşer ve oyunda sana "İhbarınız işleme alındı." mesajı gelir. Art arda ihbar için ${e.ihbarCooldownDakika || 3} dakika beklemen gerekir.` },
    { komut: kimlik.komut || ';kimlikiste', kategori: 'Acil Durum', aktif: ak(kimlik), ad: 'Kimlik İste',
      aciklama: `Karşındaki oyuncunun kimliğine bakmak için kullanılır. DM'ine gelen menüden oyuncuyu seçersin, o kişi onaylarsa sadece İsim Soyisim ve Yaş sana gösterilir. Banka, nakit ve envanter asla gösterilmez. Bekleme: ${kimlik.cooldownDakika || 3} dk.` },
    { komut: yardim.komut || ';ilkyardım', kategori: 'Acil Durum', aktif: ak(yardim), ad: 'İlk Yardım',
      aciklama: "DM'ine gelen menüden yaralı oyuncuyu seçersin ve 3 adımlık ilk yardım sorularını doğru cevaplarsın. Hepsi doğruysa hedef oyuncu iyileştirilir." },
    { komut: kargo.alKomut || ';kargoal', kategori: 'Meslekler', aktif: ak(kargo), ad: 'Kargo Al',
      aciklama: `${pr[0]}-${pr[pr.length - 1]}. parsellerdeki bir evin önündeyken yazılır. Bot sana rastgele bir teslimat noktası verir (oyun içi PM + Discord DM).` },
    { komut: kargo.teslimKomut || ';kargoteslim', kategori: 'Meslekler', aktif: ak(kargo), ad: 'Kargo Teslim',
      aciklama: `Teslimat parselindeyken yazılır, konum doğrulanır. Ödül: ${aralik(kargo.minOdul || 500, kargo.maxOdul || 2000)} (nakit). Teslim sonrası ${kargo.cooldownDakika || 3} dk beklenir.` },
    { komut: kargo.iptalKomut || ';kargoiptal', kategori: 'Meslekler', aktif: ak(kargo), ad: 'Kargo İptal', aciklama: 'Aktif kargo görevini iptal eder. İptalde bekleme süresi başlar.' },
    { komut: posta.alKomut || ';postaal', kategori: 'Meslekler', aktif: ak(posta), ad: 'Posta Al',
      aciklama: `Posta parsellerinde yazılır. Birbirinden farklı ${posta.durakSayisi || 3} duraklı bir rota oluşturulur.` },
    { komut: posta.teslimKomut || ';postateslim', kategori: 'Meslekler', aktif: ak(posta), ad: 'Posta Teslim',
      aciklama: `Sıradaki durak parselinde yazılır. Durak başına ${aralik(posta.minOdul || 200, posta.maxOdul || 500)}, rota bitince ek ${para(posta.bonusOdul || 400)} bonus.` },
    { komut: posta.iptalKomut || ';postaiptal', kategori: 'Meslekler', aktif: ak(posta), ad: 'Posta İptal', aciklama: 'Aktif posta rotasını iptal eder. Ara duraklarda kazandığın para kalır, rota bonusu ödenmez.' },
    { komut: km.komut || ';kuryemesai', kategori: 'Meslekler', aktif: ak(km), ad: 'Kurye Mesai', aciklama: 'Kargo ve posta için ortak mesai. Yazdıkça mesaiye girip çıkarsın. Mesaide değilsen kargo/posta alamazsın. Oyundan çıkarsan mesai otomatik kapanır.' },
    { komut: tm.komut || ';taksimesai', kategori: 'Meslekler', aktif: ak(tm), ad: 'Taksi Mesai', aciklama: 'Taksi şoförü mesaisine girer/çıkar. Oyundan çıkarsan mesai otomatik kapanır.' },
    { komut: taksi.musteriAlKomut || ';taksimusterial', kategori: 'Meslekler', aktif: ak(taksi), ad: 'Müşteri Al', aciklama: "Discord'dan /taksi çağrısını kabul ettikten sonra müşterinin parselinde yazılır (konum doğrulanır)." },
    { komut: taksi.musteriBirakKomut || ';taksimusteribirak', kategori: 'Meslekler', aktif: ak(taksi), ad: 'Müşteri Bırak', aciklama: 'Hedef parselde yazılır. Ücret yolcunun nakdinden düşer, vergi kesilip kalanı sana yatar.' },
    { komut: taksi.iptalKomut || ';taksiiptal', kategori: 'Meslekler', aktif: ak(taksi), ad: 'Taksi İptal', aciklama: 'Aktif taksi görevini iptal eder, yolcuya haber gider.' },
    { komut: kazi.komut || ';kazikazan', kategori: 'Eğlence', aktif: ak(kazi), ad: 'Kazı Kazan',
      aciklama: `Sadece mağaza parsellerinde çalışır. DM'ine gelen menüden bilet seçersin (${biletler}). Bilet almak için mağazada olman gerekir.` },
  ];
}
const DISCORD = [
  { kategori: 'Karakter', komutlar: [
    ['/karakterim', 'Karakter(ler)inin profil kartını gösterir.'], ['/karakter-degis', '1. ve 2. karakterin arasında geçiş yaparsın.'],
    ['/karakter-bilgi-dm', "Karakterinin tüm bilgilerini (hikaye dahil) DM'e gönderir."], ['/oyuncu-bilgi', 'Bir oyuncunun karakter bilgilerini gösterir veya arar.'],
    ['/envanter', 'Envanterini gösterir.'], ['/araclarım', 'Sana kayıtlı araçları gösterir.'], ['/stat', 'Sunucu istatistiklerini gösterir.'] ] },
  { kategori: 'Ekonomi', komutlar: [
    ['/bakiye', 'Cüzdanını (nakit, banka) gösterir.'], ['/banka', 'Banka hesabınla ilgili işlemler.'], ['/atm', 'ATM üzerinden para yatırma / çekme.'],
    ['/para-ver', 'Başka bir oyuncuya nakit para verirsin.'], ['/market', 'Marketi görüntüler veya ürün satın alırsın.'], ['/sat', 'Envanterindeki eşyaları satarsın.'],
    ['/craft', 'Envanterindeki malzemelerden eşya/silah üretirsin.'], ['/ceza-öde', 'Kesilen ödenmemiş cezalarını görüp ödersin.'],
    ['/cezalarım', 'MDT üzerinden kesilen cezalarını gösterir.'], ['/ehliyet-sinavi-yap', 'Marketten aldığın sınav kartıyla yazılı ehliyet sınavına girersin.'] ] },
  { kategori: 'İşler ve Aktiviteler', komutlar: [
    ['/taksi', 'Bulunduğun konuma taksi çağırırsın.'], ['/taksi-mesai', 'Taksi mesaisine giriş / çıkış.'],
    ['/kargo', 'Kargo işi durumu ve iptali (oyun içi ;kargoal / ;kargoteslim).'], ['/posta', 'Posta teslimat görevleriyle ilgili işlemler.'],
    ['/balik-tut', 'Balık tutmaya çalışırsın.'], ['/cop-karistir', 'Çöp kutularını karıştırıp eşya bulmaya çalışırsın.'],
    ['/oyunda-mi', 'Bir oyuncunun şu an ER:LC sunucusunda olup olmadığını gösterir.'] ] },
  { kategori: 'Karaborsa', komutlar: [
    ['/kara-para-boz', 'Kara paranı komisyon keserek nakde çevirir.'], ['/kara-para-gonder', 'Başka oyuncuya kara para gönderirsin.'],
    ['/kokain-sistemi', 'Kokain üretim ve satış sistemi.'], ['/gasp', 'Bir oyuncunun envanterindeki eşyayı gasp etmeyi teklif edersin.'],
    ['/darkweb', 'Kimliğin gizlenerek karanlık ağda mesaj paylaşırsın.'] ] },
  { kategori: 'Sosyal', komutlar: [
    ['/tweet', 'Karakterin adına Twitter kanalında tweet atarsın.'], ['/davetler', 'Bir kullanıcının davet bilgilerini gösterir.'],
    ['/sunucu', 'Sunucu hakkında genel bilgiler.'], ['/yardim', 'Botun ne işe yaradığını anlatır.'] ] },
  { kategori: 'Kolluk ve Yetkililer', komutlar: [
    ['/mdt', 'Memur Tableti: GBT, plaka, sabıka, ceza kesme, hapse atma.'], ['/yetkili-degerlendir', 'Bir yetkiliyi değerlendirir / geri bildirim gönderir.'],
    ['/yetkili-siralamasi', 'Yetkililerin aktiflik sıralamasını gösterir.'], ['/gunluk-rapor', 'Bir kullanıcının oyun içi aktif süresini ve istatistiklerini gösterir.'] ] },
];
const SISTEMLER = [
  ['Kayıt ve Whitelist', "Discord'da başvuru paneli ile kayıt olunur, yetkililer onaylar."],
  ['Roblox Doğrulama', 'Roblox hesabın doğrulanır, profil fotoğrafın karakter kartında ve bu sitede görünür.'],
  ['Karakter Sistemi', 'Başvuruyla karakter oluşturulur. 2. karakter hakkı ve /karakter-degis ile geçiş vardır.'],
  ['Ekonomi', 'Nakit, banka, kara para, market, eşya satışı ve üretim (craft).'],
  ['İhbar ve Çağrı Panelleri', 'İhbar, yetkili çağırma, kod desteği ve ticket panelleri.'],
  ['ER:LC Entegrasyonu', 'Oyun içi log takibi, komutlar, RP başlat/durdur duyuruları ve kural hatırlatmaları.'],
  ['Silah Kontrolü', 'Öldüren oyuncunun envanterinde silah yoksa otomatik uyarı ve kick.'],
  ['MDT ve Hapis Takibi', 'Ceza kesme, hapse atma ve otomatik hapis süresi takibi.'],
  ['Yetkili Panelleri', 'Ekip/departman yönetimi, mesai paneli, perm istekleri, uyarı ve ban sistemi.'],
];

// ------------------------------------------------------------------ SUNUCU ----
const app = express();
app.disable('x-powered-by');
if (PROD) app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: https://cdn.discordapp.com https://*.rbxcdn.com; " +
    "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  next();
});
app.use(cookieSession({ name: 'la_oturum', keys: [SESSION_SECRET], maxAge: 7 * 24 * 3600 * 1000, httpOnly: true, sameSite: 'lax', secure: PROD }));

app.use(express.json({ limit: '24kb' }));

const sayaclar = new Map();
function hizSiniri(limit, pencere) {
  return (req, res, next) => {
    const s = Date.now(), k = sayaclar.get(req.ip) || { n: 0, bitis: s + pencere };
    if (s > k.bitis) { k.n = 0; k.bitis = s + pencere; }
    k.n++; sayaclar.set(req.ip, k);
    if (k.n > limit) return res.status(429).send('Çok fazla deneme. Birkaç dakika sonra tekrar dene.');
    next();
  };
}
setInterval(() => { const s = Date.now(); for (const [k, v] of sayaclar) if (s > v.bitis) sayaclar.delete(k); }, 60000).unref();

const girisGerekli = (req, res, next) =>
  (req.session && req.session.kullanici) ? next() : res.status(401).json({ hata: 'Giriş yapmalısın.' });

// Tüm sayfalar tek dosyadan (index.html) açılır; hangisinin görüneceğine sayfa kendi karar verir.
const INDEX_HTML = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const sayfa = (req, res) => res.type('html').send(INDEX_HTML);

// Ayar eksikse anlaşılır JSON hatası (sayfa yine açılır).
app.use(['/api', '/auth'], (req, res, next) => {
  if (EKSIK.length && req.path !== '/saglik') return res.status(500).json({ hata: 'Eksik ayar: ' + EKSIK.join(', ') });
  next();
});
// Teşhis: tarayıcıda /api/saglik aç -> neyin eksik olduğunu ve bota ulaşılıp ulaşılmadığını gösterir.
app.get('/api/saglik', async (req, res) => {
  let bot = 'denenmedi';
  if (BOT_API_URL && BOT_API_KEY) { try { await botApi('/site-api/ayar'); bot = 'ulasildi'; } catch (e) { bot = 'ULASILAMADI: ' + e.message; } }
  // Harita tanısı: bu satırlar yoksa server.js güncel değildir. haritaGorseli=false ise la-harita.jpg yüklenmemiş/pakete girmemiştir (vercel.json), botHarita güncel değilse botta siteHarita.js yoktur.
  let botHarita = 'denenmedi';
  if (BOT_API_URL && BOT_API_KEY) {
    try { const r = await botApiDurum('/site-api/harita?yapan=100000000000000000'); botHarita = r.status === 200 && Array.isArray(r.json.noktalar) ? 'guncel' : 'BOT GUNCEL DEGIL (siteHarita.js yok ya da bot yeniden baslatilmadi)'; }
    catch (e) { botHarita = 'ULASILAMADI: ' + e.message; }
  }
  res.json({ eksikAyarlar: EKSIK, siteUrl: SITE_URL, redirectUri: REDIRECT_URI, bot, surum: 'harita-v2', haritaGorseli: !!HARITA_BUF, botHarita });
});
app.get(['/', '/profil', '/ozellikler', '/transferler', '/para-gonder', '/mdt', '/sunucu-durumu', '/founder-iletisim', '/founder-formlar', '/yetkili-paneli', '/ban-itiraz', '/ban-itirazlari', '/cezalarim', '/market', '/meslekler', '/harita'], sayfa);

// ---- Discord OAuth2 ----
app.get('/auth/discord', hizSiniri(30, 600000), (req, res) => {
  const state = crypto.randomBytes(24).toString('hex');
  req.session.oauthState = state;
  const url = new URL('https://discord.com/oauth2/authorize');
  url.search = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: 'code', scope: 'identify', state, prompt: 'none' }).toString();
  res.redirect(url.toString());
});
app.get('/auth/callback', hizSiniri(30, 600000), async (req, res) => {
  const { code, state, error } = req.query;
  const beklenen = req.session && req.session.oauthState;
  req.session.oauthState = null;
  if (error) return res.redirect('/?hata=iptal');
  if (!code || !state || !beklenen || state !== beklenen) return res.redirect('/?hata=dogrulama');
  try {
    const t = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'authorization_code', code: String(code), redirect_uri: REDIRECT_URI }),
    });
    if (!t.ok) throw new Error('token ' + t.status);
    const { access_token } = await t.json();
    const m = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bearer ${access_token}` } });
    if (!m.ok) throw new Error('me ' + m.status);
    const me = await m.json();
    req.session = { kullanici: { id: me.id, kullaniciAdi: me.username, gorunenAd: me.global_name || me.username, avatarHash: me.avatar || null } };
    res.redirect('/profil');
  } catch (err) {
    console.error('[oauth]', err.message);
    res.redirect('/?hata=sunucu');
  }
});
app.post('/cikis', (req, res) => { req.session = null; res.redirect('/'); });

// ---- API ----
app.get('/api/site', async (req, res) => { const a = await siteAyarlari(); res.json({ ad: a.siteAdi, davet: a.davet }); });
app.get('/api/ozellikler', async (req, res) => {
  const a = await siteAyarlari();
  res.json({ site: { ad: a.siteAdi }, oyunIci: oyunIci(a.erlc), discord: DISCORD, sistemler: SISTEMLER });
});
// Sadece giriş yapan kişinin KENDİ verisi (ID dışarıdan alınmaz)
app.get('/api/me', girisGerekli, async (req, res) => {
  try {
    const k = req.session.kullanici;
    const profil = await profilGetir(k.id);
    const avatar = k.avatarHash
      ? `https://cdn.discordapp.com/avatars/${k.id}/${k.avatarHash}.png?size=128`
      : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(k.id) >> 22n) % 6n)}.png`;
    const a = await siteAyarlari();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ site: { ad: a.siteAdi, davet: a.davet }, discord: { id: k.id, gorunenAd: k.gorunenAd, avatar }, ...profil });
  } catch (err) {
    console.error('[api/me]', err);
    res.status(500).json({ hata: 'Sunucu hatası.' });
  }
});

// Giriş yapan kişinin KENDİ para transferleri (gönderdiği ve aldığı). Karşı tarafın IC adı gösterilir.
app.get('/api/transferler', girisGerekli, async (req, res) => {
  try {
    const id = req.session.kullanici.id;
    const v = await botApi('/site-api/transferler/' + encodeURIComponent(id));
    const liste = (Array.isArray(v.transferler) ? v.transferler : []).map((t) => {
      const gonderdim = String(t.gonderenId) === String(id);
      return {
        yon: gonderdim ? 'gonderilen' : 'alinan',
        karsiTaraf: (gonderdim ? t.aliciAd : t.gonderenAd) || '-',
        miktar: Number(t.miktar) || 0,
        tur: t.tur === 'karapara' ? 'karapara' : 'nakit',
        tarih: t.tarih || null,
      };
    });
    const topla = (yon) => liste.filter((x) => x.yon === yon).reduce((n, x) => n + x.miktar, 0);
    const a = await siteAyarlari();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ site: { ad: a.siteAdi, davet: a.davet }, toplamGonderilen: topla('gonderilen'), toplamAlinan: topla('alinan'), transferler: liste });
  } catch (err) {
    console.error('[api/transferler]', err.message);
    res.status(500).json({ hata: 'Sunucu hatası.' });
  }
});


// ---- Para gönderme: karakter ara -> seç -> miktar -> gönder ----
// Karşı tarafın Discord ID'si tarayıcıya ASLA gitmez; seçim, sunucuda imzalanmış kısa ömürlü bir jetonla yapılır.
const TRANSFER_ANAHTAR = 'transfer:' + (SESSION_SECRET || '');
function jetonImzala(obj) {
  const p = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return p + '.' + crypto.createHmac('sha256', TRANSFER_ANAHTAR).update(p).digest('base64url');
}
function jetonDogrula(jeton) {
  const [p, s] = String(jeton || '').split('.');
  if (!p || !s) return null;
  const a = Buffer.from(s), b = Buffer.from(crypto.createHmac('sha256', TRANSFER_ANAHTAR).update(p).digest('base64url'));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); return o && o.e > Date.now() ? o : null; } catch (_) { return null; }
}
// Kullanıcı başına, JSON hata dönen hız sınırı
function kullaniciSiniri(limit, pencere) {
  const harita = new Map();
  setInterval(() => { const s = Date.now(); for (const [k, v] of harita) if (s > v.bitis) harita.delete(k); }, 60000).unref();
  return (req, res, next) => {
    const s = Date.now(), id = req.session.kullanici.id, k = harita.get(id) || { n: 0, bitis: s + pencere };
    if (s > k.bitis) { k.n = 0; k.bitis = s + pencere; }
    k.n++; harita.set(id, k);
    if (k.n > limit) return res.status(429).json({ hata: 'Çok fazla deneme. Birkaç dakika sonra tekrar dene.' });
    next();
  };
}
const jsonSart = (req, res, next) => req.is('application/json') ? next() : res.status(415).json({ hata: 'Geçersiz istek.' });
const TRANSFER_HATALARI = {
  kendine: 'Kendi hesabına para gönderemezsin.', gonderen_yok: 'Aktif bir karakterin yok.',
  alici_yok: 'Bu karakter artık bulunamadı. Tekrar ara.', yetersiz: 'Üzerinde yeterli nakit yok.',
  tekrar: 'Bu işlem zaten gerçekleştirildi. Para Transferleri sayfasından kontrol et.', gecersiz: 'Geçersiz istek.',
};
const MAKS_TRANSFER = 1000000000;
const islemde = new Set();

app.post('/api/karakter-ara', girisGerekli, jsonSart, kullaniciSiniri(40, 600000), async (req, res) => {
  try {
    const k = req.session.kullanici;
    const ad = String((req.body && req.body.ad) || '').trim(), soyad = String((req.body && req.body.soyad) || '').trim();
    if (ad.length < 2 || soyad.length < 2 || ad.length > 40 || soyad.length > 40) return res.status(400).json({ hata: 'Ad ve soyad en az 2 harf olmalı.' });
    const v = await botApi(`/site-api/karakter-ara?ad=${encodeURIComponent(ad)}&soyad=${encodeURIComponent(soyad)}&haric=${encodeURIComponent(k.id)}`);
    const bitis = Date.now() + 15 * 60000;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ sonuclar: (Array.isArray(v.sonuclar) ? v.sonuclar : []).slice(0, 10).map((x) => ({
      jeton: jetonImzala({ t: 'para', s: k.id, a: String(x.id), l: Number(x.slot) === 2 ? 2 : 1, e: bitis }),
      tamAd: String(x.tamAd || '-'), yas: String(x.yas || '-'), avatar: x.avatar || null,
    })) });
  } catch (err) {
    console.error('[api/karakter-ara]', err.message);
    res.status(500).json({ hata: 'Arama yapılamadı. Biraz sonra tekrar dene.' });
  }
});

app.post('/api/para-gonder', girisGerekli, jsonSart, kullaniciSiniri(15, 600000), async (req, res) => {
  const k = req.session.kullanici;
  const { jeton, miktar, islemId } = req.body || {};
  const j = jetonDogrula(jeton);
  if (!j || j.t !== 'para' || j.s !== k.id) return res.status(400).json({ hata: 'Seçim süresi doldu. Karakteri tekrar ara.' });
  const m = Number(miktar);
  if (!Number.isInteger(m) || m < 1 || m > MAKS_TRANSFER) return res.status(400).json({ hata: 'Geçerli bir miktar gir (tam sayı, en az $1).' });
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(islemId || ''))) return res.status(400).json({ hata: 'Geçersiz istek.' });
  if (islemde.has(k.id)) return res.status(429).json({ hata: 'Önceki işlem sürüyor, bekle.' });
  islemde.add(k.id);
  try {
    const r = await botApiPost('/site-api/para-gonder', { gonderenId: k.id, aliciId: j.a, aliciSlot: j.l, miktar: m, islemId });
    res.setHeader('Cache-Control', 'no-store');
    if (r.status === 200 && r.json.ok) return res.json({ ok: true, miktar: r.json.miktar, aliciAd: r.json.aliciAd, kalanNakit: r.json.gonderenKalan });
    const kod = r.json && r.json.hata;
    let hata = TRANSFER_HATALARI[kod] || 'Transfer yapılamadı.';
    if (kod === 'yetersiz' && Number.isFinite(r.json.nakit)) hata += ` Nakit bakiyen: ${para(r.json.nakit)}`;
    res.status(r.status >= 400 && r.status < 500 ? r.status : 502).json({ hata });
  } catch (err) {
    console.error('[api/para-gonder]', err.message);
    res.status(504).json({ hata: 'Bota ulaşılamadı. İşlem gerçekleşmiş olabilir; Para Transferleri sayfasından kontrol et.' });
  } finally { islemde.delete(k.id); }
});


// ---- MDT (memur tableti) ----
// Yetki botta (Discord rolü) CANLI kontrol edilir; site sadece 60 sn önbellekler. Kişi seçimi imzalı jetonla yapılır (ID tarayıcıya gitmez).
const mdtYetkiOnbellek = new Map();
// -> { yetkili: sorgu yapabilir mi, islem: ceza/hapis gibi işlem yapabilir mi }
async function mdtYetkiliMi(id) {
  const k = mdtYetkiOnbellek.get(id);
  if (k && Date.now() - k.t < 60000) return k.v;
  const r = await botApiDurum('/site-api/mdt/yetki/' + encodeURIComponent(id));
  const v = r.status === 200 ? { yetkili: r.json.yetkili === true, islem: r.json.islem === true } : { yetkili: false, islem: false };
  mdtYetkiOnbellek.set(id, { t: Date.now(), v });
  return v;
}
const mdtGerekli = async (req, res, next) => {
  try { if (!(await mdtYetkiliMi(req.session.kullanici.id)).yetkili) return res.status(403).json({ hata: 'MDT yetkin yok.' }); next(); }
  catch (err) { console.error('[mdt yetki]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı.' }); }
};
const MDT_HATALARI = {
  yetkisiz: 'MDT yetkin yok.', islem_yetkisiz: 'Bu işlem için yetkin yok. Kamu personeli ve legal unit sadece sorgu yapabilir.', karakter_yok: 'Bu kişinin aktif bir karakteri yok.', tutar: 'Geçerli bir tutar gir (tam sayı).',
  sure: 'Geçerli bir süre gir (dakika, tam sayı).', sebep: 'Sebep en az 3 karakter olmalı.', zaten_aranan: 'Bu kişi zaten aranıyor.',
  aranmiyor: 'Bu kişi zaten aranmıyor.', gecersiz: 'Geçersiz istek.', erlc: 'ER:LC araç listesine ulaşılamadı. Biraz sonra tekrar dene.',
  plaka_yok: 'Bu plakaya sahip araç şu an sunucuda bulunamadı. Araç haritada spawn edilmiş olmalı.',
};
const mdtHata = (res, r) => res.status(r.status >= 400 && r.status < 500 ? r.status : 502).json({ hata: MDT_HATALARI[r.json && r.json.hata] || 'İşlem yapılamadı.' });
const mdtJeton = (uid, hedef) => jetonImzala({ t: 'mdt', s: uid, h: String(hedef), e: Date.now() + 30 * 60000 });
const mdtBot = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { console.error('[api/mdt]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı. Biraz sonra tekrar dene.' }); }
};
const mdtIslemde = new Set();

app.get('/api/mdt/yetki', girisGerekli, async (req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json(await mdtYetkiliMi(req.session.kullanici.id)); }
  catch (_) { res.json({ yetkili: false, islem: false }); }
});
app.post('/api/mdt/ara', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), mdtGerekli, mdtBot(async (req, res) => {
  const ad = String((req.body && req.body.ad) || '').trim(), soyad = String((req.body && req.body.soyad) || '').trim();
  if ((!ad && !soyad) || ad.length > 40 || soyad.length > 40 || (ad && ad.length < 2) || (soyad && soyad.length < 2)) return res.status(400).json({ hata: 'Ad ve/veya soyad yaz (en az 2 harf).' });
  const uid = req.session.kullanici.id;
  const r = await botApiDurum(`/site-api/mdt/ara?yapan=${encodeURIComponent(uid)}&ad=${encodeURIComponent(ad)}&soyad=${encodeURIComponent(soyad)}`);
  if (r.status !== 200) return mdtHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ sonuclar: (r.json.sonuclar || []).slice(0, 15).map((x) => ({ jeton: mdtJeton(uid, x.id), tamAd: String(x.tamAd), yas: String(x.yas), avatar: x.avatar || null })) });
}));
app.post('/api/mdt/aranan', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), mdtGerekli, mdtBot(async (req, res) => {
  const uid = req.session.kullanici.id;
  const r = await botApiDurum('/site-api/mdt/aranan?yapan=' + encodeURIComponent(uid));
  if (r.status !== 200) return mdtHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ sonuclar: (r.json.sonuclar || []).slice(0, 100).map(({ id, ...x }) => ({ ...x, jeton: mdtJeton(uid, id) })) });
}));
app.post('/api/mdt/kisi', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), mdtGerekli, mdtBot(async (req, res) => {
  const uid = req.session.kullanici.id, j = jetonDogrula(req.body && req.body.jeton);
  if (!j || j.t !== 'mdt' || j.s !== uid) return res.status(400).json({ hata: 'Seçim süresi doldu. Kişiyi tekrar ara.' });
  const r = await botApiDurum(`/site-api/mdt/kisi/${encodeURIComponent(j.h)}?yapan=${encodeURIComponent(uid)}`);
  if (r.status !== 200) return mdtHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ kart: r.json.kart, jeton: mdtJeton(uid, j.h) });
}));
app.post('/api/mdt/plaka', girisGerekli, jsonSart, kullaniciSiniri(40, 600000), mdtGerekli, mdtBot(async (req, res) => {
  const uid = req.session.kullanici.id, plaka = String((req.body && req.body.plaka) || '').toUpperCase().trim();
  if (!/^[A-Z0-9 -]{3,12}$/.test(plaka)) return res.status(400).json({ hata: 'Geçerli bir plaka yaz (örn. HHS-628).' });
  const r = await botApiDurum(`/site-api/mdt/plaka?yapan=${encodeURIComponent(uid)}&plaka=${encodeURIComponent(plaka)}`);
  if (r.status !== 200) return mdtHata(res, r);
  const { id, ...v } = r.json;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...v, jeton: id ? mdtJeton(uid, id) : null });
}));
app.post('/api/mdt/islem', girisGerekli, jsonSart, kullaniciSiniri(30, 600000), mdtGerekli, mdtBot(async (req, res) => {
  const uid = req.session.kullanici.id, b = req.body || {}, j = jetonDogrula(b.jeton);
  if (!j || j.t !== 'mdt' || j.s !== uid) return res.status(400).json({ hata: 'Seçim süresi doldu. Kişiyi tekrar ara.' });
  if (!['ceza_kes', 'trafik_men', 'hapse_at', 'aranma_ekle', 'aranma_kaldir'].includes(b.tur)) return res.status(400).json({ hata: 'Geçersiz istek.' });
  if (!(await mdtYetkiliMi(uid)).islem) return res.status(403).json({ hata: MDT_HATALARI.islem_yetkisiz });
  if (mdtIslemde.has(uid)) return res.status(429).json({ hata: 'Önceki işlem sürüyor, bekle.' });
  mdtIslemde.add(uid);
  try {
    const r = await botApiPost('/site-api/mdt/islem', { yapan: uid, hedef: j.h, tur: b.tur, tutar: b.tutar, sure: b.sure, sebep: String(b.sebep || '').slice(0, 300) });
    if (r.status !== 200 || !r.json.ok) return mdtHata(res, r);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, mesaj: r.json.mesaj, kart: r.json.kart, jeton: mdtJeton(uid, j.h) });
  } finally { mdtIslemde.delete(uid); }
}));

// ---- Sunucu durumu (ER:LC canlı) ----
let sunucuDurumOnbellek = { t: 0, v: null };
app.get('/api/sunucu-durumu', girisGerekli, async (req, res) => {
  try {
    if (!sunucuDurumOnbellek.v || Date.now() - sunucuDurumOnbellek.t > 10000) {
      const r = await botApiDurum('/site-api/sunucu-durumu');
      if (r.status !== 200) throw new Error('bot ' + r.status);
      sunucuDurumOnbellek = { t: Date.now(), v: r.json };
    }
    const a = await siteAyarlari();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ site: { ad: a.siteAdi, davet: a.davet }, ...sunucuDurumOnbellek.v });
  } catch (err) {
    console.error('[api/sunucu-durumu]', err.message);
    res.status(502).json({ hata: 'Bota ulaşılamadı.' });
  }
});


// ---- Founder İletişim formları ----
// Formlar botta saklanır (data/founder_formlari.json). Okuma/karar sadece config.founderRoleId rolündekilere açıktır (bot canlı kontrol eder).
const founderOnbellek = new Map();
async function founderMi(id) {
  const k = founderOnbellek.get(id);
  if (k && Date.now() - k.t < 60000) return k.v;
  const r = await botApiDurum('/site-api/founder/yetki/' + encodeURIComponent(id));
  const v = r.status === 200 && r.json.founder === true;
  founderOnbellek.set(id, { t: Date.now(), v });
  return v;
}
const founderGerekli = async (req, res, next) => {
  try { if (!(await founderMi(req.session.kullanici.id))) return res.status(403).json({ hata: 'Bu bölümü sadece Founder Team görebilir.' }); next(); }
  catch (err) { console.error('[founder yetki]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı.' }); }
};
const FOUNDER_HATALARI = {
  konu: 'Konu en az 3 karakter olmalı.', aciklama: 'Açıklama en az 30 karakter olmalı. Durumu detaylı anlat.',
  kanit: 'Kanıt linkleri geçersiz. Her link http:// veya https:// ile başlamalı (en fazla 5 link).',
  cok_bekleyen: 'Zaten 3 bekleyen formun var. Biri sonuçlanınca yenisini gönderebilirsin.', bekle: 'Çok hızlı gönderiyorsun. Bir dakika bekle.',
  yetkisiz: 'Bu işlem için yetkin yok.', form_yok: 'Form bulunamadı.', islenmis: 'Bu form zaten sonuçlandırılmış.',
  sebep: 'Reddederken sebep yazmalısın (en az 3 karakter).', gecersiz: 'Geçersiz istek.',
};
const founderHata = (res, r) => res.status(r.status >= 400 && r.status < 500 ? r.status : 502).json({ hata: FOUNDER_HATALARI[r.json && r.json.hata] || 'İşlem yapılamadı.' });
const founderBot = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { console.error('[api/founder]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı. Biraz sonra tekrar dene.' }); }
};

app.get('/api/founder/yetki', girisGerekli, async (req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json({ founder: await founderMi(req.session.kullanici.id) }); }
  catch (_) { res.json({ founder: false }); }
});
app.post('/api/founder/gonder', girisGerekli, jsonSart, kullaniciSiniri(8, 600000), founderBot(async (req, res) => {
  const k = req.session.kullanici, b = req.body || {};
  if (typeof b.konu !== 'string' || typeof b.aciklama !== 'string' || (b.kanitlar !== undefined && !Array.isArray(b.kanitlar))) return res.status(400).json({ hata: 'Geçersiz istek.' });
  const r = await botApiPost('/site-api/founder/gonder', { yapan: k.id, kullaniciAdi: k.kullaniciAdi, konu: b.konu.slice(0, 200), aciklama: b.aciklama.slice(0, 6000), kanitlar: (b.kanitlar || []).slice(0, 8).map((x) => String(x).slice(0, 400)) });
  if (r.status !== 200 || !r.json.ok) return founderHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, form: r.json.form });
}));
app.get('/api/founder/formlarim', girisGerekli, kullaniciSiniri(120, 600000), founderBot(async (req, res) => {
  const r = await botApiDurum('/site-api/founder/formlarim?yapan=' + encodeURIComponent(req.session.kullanici.id));
  if (r.status !== 200) return founderHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ formlar: r.json.formlar || [] });
}));
app.get('/api/founder/liste', girisGerekli, kullaniciSiniri(120, 600000), founderGerekli, founderBot(async (req, res) => {
  const durum = ['bekliyor', 'kabul', 'red'].includes(req.query.durum) ? req.query.durum : '';
  const r = await botApiDurum(`/site-api/founder/liste?yapan=${encodeURIComponent(req.session.kullanici.id)}&durum=${durum}`);
  if (r.status !== 200) return founderHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ bekleyen: r.json.bekleyen, formlar: r.json.formlar || [] });
}));
app.post('/api/founder/karar', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), founderGerekli, founderBot(async (req, res) => {
  const b = req.body || {};
  if (!/^F-[a-f0-9]{8}$/.test(String(b.id)) || !['kabul', 'red'].includes(b.karar)) return res.status(400).json({ hata: 'Geçersiz istek.' });
  const r = await botApiPost('/site-api/founder/karar', { yapan: req.session.kullanici.id, id: b.id, karar: b.karar, metin: String(b.metin || '').slice(0, 1000) });
  if (r.status !== 200 || !r.json.ok) return founderHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, form: r.json.form });
}));


// ---- Yetkili Paneli (oyuncu arama, uyarı, ban, para ekle/sil) ----
// Yetki botta (Discord rolleri) CANLI kontrol edilir; site 60 sn önbellekler. Para işlemleri sadece ekonomi yetkilisi/Administrator.
const panelOnbellek = new Map();
async function panelYetkisi(id) {
  const k = panelOnbellek.get(id);
  if (k && Date.now() - k.t < 60000) return k.v;
  const r = await botApiDurum('/site-api/panel/yetki/' + encodeURIComponent(id));
  const v = r.status === 200 ? { panel: !!r.json.panel, uyari: !!r.json.uyari, ban: !!r.json.ban, ekonomi: !!r.json.ekonomi } : { panel: false, uyari: false, ban: false, ekonomi: false };
  panelOnbellek.set(id, { t: Date.now(), v });
  return v;
}
const panelGerekli = async (req, res, next) => {
  try { if (!(await panelYetkisi(req.session.kullanici.id)).panel) return res.status(403).json({ hata: 'Yetkili paneli yetkin yok.' }); next(); }
  catch (err) { console.error('[panel yetki]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı.' }); }
};
const PANEL_HATALARI = {
  yetkisiz: 'Yetkili paneli yetkin yok.', islem_yetkisiz: 'Bu işlem için yetkin yok.', ban_yetkisiz: 'Oyunda banlama ve ban kaldırma sadece Yönetim Ekibi yetkisidir.', ekonomi_yetkisiz: 'Para işlemlerini sadece ekonomi yetkilisi yapabilir.',
  kural: 'İhlal edilen kural en az 3 karakter olmalı.', puan: 'Puan 1 ile 100 arasında tam sayı olmalı.', detay: 'Detay en az 3 karakter olmalı.',
  verify_yok: 'Bu kullanıcının doğrulanmış (verify) bir Roblox hesabı yok. Uyarı verebilmek için önce verify yapması gerekir.',
  sebep: 'Sebep en az 3 karakter olmalı.', kendine: 'Kendi hesabına bu işlemi yapamazsın.', korumali: 'Bu hesaba işlem yapılamaz.',
  hiyerarsi: 'Bu kullanıcının rolü seninkine eşit veya daha yüksek, oyunda banlayamazsın.', banlanamaz: 'Bot bu kullanıcıyı banlayamıyor (rol hiyerarşisi veya izinler).',
  ban_hata: 'Ban işlemi başarısız oldu.', gun: 'Ban süresi 1 ile 365 gün arasında tam sayı olmalı.',
  zaten_banli: 'Bu kullanıcı zaten oyunda banlı. Yeniden banlamak için önce banı kaldır.', banli_degil: 'Bu kullanıcının aktif bir oyun banı yok.',
  roblox_yok: 'Bu kullanıcının Roblox hesabı bulunamadı (verify yok), oyunda banlanamaz.', erlc_yok: 'ER:LC bağlantısı yok, oyunda ban uygulanamıyor.',
  erlc_hata: 'ER:LC ban komutunu kabul etmedi. Biraz sonra tekrar dene.', tip: 'Geçersiz para türü.', slot: 'Geçersiz karakter seçimi.', miktar: 'Geçerli bir miktar gir (tam sayı, en az 1).',
  karakter_yok: 'Seçilen karakter bulunamadı.', cok_buyuk: 'Bakiye üst sınırı aşılıyor.', gecersiz: 'Geçersiz istek.',
};
const panelHata = (res, r) => res.status(r.status >= 400 && r.status < 500 ? r.status : 502).json({ hata: PANEL_HATALARI[r.json && r.json.hata] || 'İşlem yapılamadı.' });
const panelJeton = (uid, hedef) => jetonImzala({ t: 'panel', s: uid, h: String(hedef), e: Date.now() + 30 * 60000 });
const panelBot = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { console.error('[api/panel]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı. Biraz sonra tekrar dene.' }); }
};
const panelIslemde = new Set();

app.get('/api/panel/yetki', girisGerekli, async (req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json(await panelYetkisi(req.session.kullanici.id)); }
  catch (_) { res.json({ panel: false, uyari: false, ban: false, ekonomi: false }); }
});
app.post('/api/panel/ara', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), panelGerekli, panelBot(async (req, res) => {
  const uid = req.session.kullanici.id, q = String((req.body && req.body.q) || '').trim();
  if (q.length < 2 || q.length > 60) return res.status(400).json({ hata: 'Karakter adı veya Discord ID yaz (en az 2 karakter).' });
  const r = await botApiDurum(`/site-api/panel/ara?yapan=${encodeURIComponent(uid)}&q=${encodeURIComponent(q)}`);
  if (r.status !== 200) return panelHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ sonuclar: (r.json.sonuclar || []).slice(0, 15).map((x) => ({ jeton: panelJeton(uid, x.id), adlar: x.adlar, yas: x.yas, avatar: x.avatar || null, karaktersiz: !!x.karaktersiz, discordId: x.karaktersiz ? x.id : null })) });
}));
app.post('/api/panel/kisi', girisGerekli, jsonSart, kullaniciSiniri(80, 600000), panelGerekli, panelBot(async (req, res) => {
  const uid = req.session.kullanici.id, j = jetonDogrula(req.body && req.body.jeton);
  if (!j || j.t !== 'panel' || j.s !== uid) return res.status(400).json({ hata: 'Seçim süresi doldu. Kişiyi tekrar ara.' });
  const r = await botApiDurum(`/site-api/panel/kisi/${encodeURIComponent(j.h)}?yapan=${encodeURIComponent(uid)}`);
  if (r.status !== 200) return panelHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ kart: r.json.kart, yetki: r.json.yetki, jeton: panelJeton(uid, j.h) });
}));
app.post('/api/panel/banlilar', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), panelGerekli, panelBot(async (req, res) => {
  const uid = req.session.kullanici.id;
  const r = await botApiDurum('/site-api/panel/banlilar?yapan=' + encodeURIComponent(uid));
  if (r.status !== 200) return panelHata(res, r);
  const y = await panelYetkisi(uid);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ kaldirabilir: y.ban, gecmis: r.json.gecmis || [], aktif: (r.json.aktif || []).map(({ id, ...x }) => ({ ...x, jeton: panelJeton(uid, id) })) });
}));
app.post('/api/panel/islem', girisGerekli, jsonSart, kullaniciSiniri(40, 600000), panelGerekli, panelBot(async (req, res) => {
  const uid = req.session.kullanici.id, b = req.body || {}, j = jetonDogrula(b.jeton);
  if (!j || j.t !== 'panel' || j.s !== uid) return res.status(400).json({ hata: 'Seçim süresi doldu. Kişiyi tekrar ara.' });
  if (!['uyari', 'ban', 'ban_kaldir', 'para_ekle', 'para_sil'].includes(b.tur)) return res.status(400).json({ hata: 'Geçersiz istek.' });
  const y = await panelYetkisi(uid);
  if ((b.tur === 'uyari' && !y.uyari) || ((b.tur === 'ban' || b.tur === 'ban_kaldir') && !y.ban) || (b.tur.startsWith('para_') && !y.ekonomi)) return res.status(403).json({ hata: b.tur.startsWith('para_') ? PANEL_HATALARI.ekonomi_yetkisiz : (b.tur === 'uyari' ? PANEL_HATALARI.islem_yetkisiz : PANEL_HATALARI.ban_yetkisiz) });
  if (panelIslemde.has(uid)) return res.status(429).json({ hata: 'Önceki işlem sürüyor, bekle.' });
  panelIslemde.add(uid);
  try {
    const r = await botApiPost('/site-api/panel/islem', { yapan: uid, hedef: j.h, tur: b.tur, kural: String(b.kural || '').slice(0, 300), puan: b.puan, detay: String(b.detay || '').slice(0, 600),
      eylem: String(b.eylem || '').slice(0, 30), sebep: String(b.sebep || '').slice(0, 400), tip: String(b.tip || '').slice(0, 20), slot: b.slot, miktar: b.miktar, gun: b.gun });
    if (r.status !== 200 || !r.json.ok) return panelHata(res, r);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, mesaj: r.json.mesaj, kart: r.json.kart, jeton: panelJeton(uid, j.h) });
  } finally { panelIslemde.delete(uid); }
}));


// ---- Ban itiraz formları ----
// Oyuncu: kendi aktif oyun banına itiraz eder. Karar: sadece Yönetim Ekibi (banYetkiliRoleId = panelde "ban" yetkisi). Kabul -> ban ER:LC'den kalkar.
const ITIRAZ_HATALARI = {
  ban_yok: 'Şu an aktif bir oyun banın yok, itiraz edemezsin.', mesaj: 'İtiraz metni en az 30 karakter olmalı. Detaylı anlat.',
  kanit: 'Kanıt linkleri geçersiz. Her link http:// veya https:// ile başlamalı (en fazla 5 link).',
  bekleyen_var: 'Bu ban için zaten bekleyen bir itirazın var.', bekle: 'Bu ban için yakın zamanda itiraz ettin. Yeni itiraz için 6 saat beklemelisin.',
  yetkisiz: 'Bu işlem için yetkin yok.', form_yok: 'İtiraz bulunamadı.', islenmis: 'Bu itiraz zaten sonuçlandırılmış.',
  sebep: 'Reddederken sebep yazmalısın (en az 3 karakter).', ban_degisti: 'Kullanıcıya itirazdan sonra yeni bir ban verilmiş. Bu itirazı reddedip yeni itiraz istemelisin.',
  erlc_yok: 'ER:LC bağlantısı yok, ban kaldırılamadı.', erlc_hata: 'ER:LC ban kaldırma komutunu kabul etmedi. Biraz sonra tekrar dene.', gecersiz: 'Geçersiz istek.',
};
const itirazHata = (res, r) => res.status(r.status >= 400 && r.status < 500 ? r.status : 502).json({ hata: ITIRAZ_HATALARI[r.json && r.json.hata] || 'İşlem yapılamadı.' });
const itirazBot = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { console.error('[api/itiraz]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı. Biraz sonra tekrar dene.' }); }
};
const yonetimGerekli = async (req, res, next) => {
  try { if (!(await panelYetkisi(req.session.kullanici.id)).ban) return res.status(403).json({ hata: 'Bu bölümü sadece Yönetim Ekibi görebilir.' }); next(); }
  catch (err) { console.error('[itiraz yetki]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı.' }); }
};
app.get('/api/itiraz/durum', girisGerekli, kullaniciSiniri(120, 600000), itirazBot(async (req, res) => {
  const r = await botApiDurum('/site-api/itiraz/durum?yapan=' + encodeURIComponent(req.session.kullanici.id));
  if (r.status !== 200) return itirazHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ban: r.json.ban || null, formlar: r.json.formlar || [] });
}));
app.post('/api/itiraz/gonder', girisGerekli, jsonSart, kullaniciSiniri(8, 600000), itirazBot(async (req, res) => {
  const k = req.session.kullanici, b = req.body || {};
  if (typeof b.mesaj !== 'string' || (b.kanitlar !== undefined && !Array.isArray(b.kanitlar))) return res.status(400).json({ hata: 'Geçersiz istek.' });
  const r = await botApiPost('/site-api/itiraz/gonder', { yapan: k.id, kullaniciAdi: k.kullaniciAdi, mesaj: b.mesaj.slice(0, 4000), kanitlar: (b.kanitlar || []).slice(0, 8).map((x) => String(x).slice(0, 400)) });
  if (r.status !== 200 || !r.json.ok) return itirazHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, form: r.json.form });
}));
app.get('/api/itiraz/liste', girisGerekli, kullaniciSiniri(120, 600000), yonetimGerekli, itirazBot(async (req, res) => {
  const durum = ['bekliyor', 'kabul', 'red'].includes(req.query.durum) ? req.query.durum : '';
  const r = await botApiDurum(`/site-api/itiraz/liste?yapan=${encodeURIComponent(req.session.kullanici.id)}&durum=${durum}`);
  if (r.status !== 200) return itirazHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ bekleyen: r.json.bekleyen, formlar: r.json.formlar || [] });
}));
app.post('/api/itiraz/karar', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), yonetimGerekli, itirazBot(async (req, res) => {
  const b = req.body || {};
  if (!/^B-[a-f0-9]{8}$/.test(String(b.id)) || !['kabul', 'red'].includes(b.karar)) return res.status(400).json({ hata: 'Geçersiz istek.' });
  const r = await botApiPost('/site-api/itiraz/karar', { yapan: req.session.kullanici.id, id: b.id, karar: b.karar, metin: String(b.metin || '').slice(0, 1000) });
  if (r.status !== 200 || !r.json.ok) return itirazHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, form: r.json.form });
}));


// ---- Cezalarım (ceza öde) + Market ----
// Oyuncu sadece KENDİ aktif karakteri üzerinde işlem yapar; kimlik oturumdan gelir, istekten asla alınmaz.
const OYUNCU_HATALARI = {
  karakter_yok: 'Aktif bir karakterin yok. Önce Discord\'dan karakter oluşturmalısın.', ceza_yok: 'Bu ceza bulunamadı veya zaten ödenmiş.',
  urun_yok: 'Ürün bulunamadı.', adet: 'Geçerli bir adet gir.', ehliyet_var: 'Zaten ehliyetin var, sınav kartı almana gerek yok.',
  envanter_dolu: 'Envanterinde yeterli yer yok.', esya_yok: 'Envanterinde bu eşya yok.', yetersiz_esya: 'Envanterinde bu kadar eşya yok.', gecersiz: 'Geçersiz istek.',
};
function oyuncuHata(res, r) {
  const j = r.json || {}, kod = j.hata;
  let hata = OYUNCU_HATALARI[kod] || 'İşlem yapılamadı.';
  if (kod === 'yetersiz') hata = `Yeterli nakdin yok. Gereken: ${para(j.gereken || 0)}, Nakit bakiyen: ${para(j.nakit || 0)}`;
  if (kod === 'canta_zaten') hata = `Zaten ${j.mevcut} slot veya daha büyük bir çantan var.`;
  if (kod === 'envanter_dolu') hata = `Envanterinde yeterli yer yok. Boş slot: ${j.bos || 0}`;
  if (kod === 'yetersiz_esya') hata = `Envanterinde bu kadar eşya yok. Sende olan: ${j.sahip || 0}`;
  res.status(r.status >= 400 && r.status < 500 ? r.status : 502).json({ hata });
}
const oyuncuBot = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { console.error('[api/oyuncu]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı. Biraz sonra tekrar dene.' }); }
};
const oyuncuIslemde = new Set();
function oyuncuPost(yol, govdeUret, limit) {
  return [girisGerekli, jsonSart, kullaniciSiniri(limit, 600000), oyuncuBot(async (req, res) => {
    const uid = req.session.kullanici.id, govde = govdeUret(req.body || {}, uid);
    if (!govde) return res.status(400).json({ hata: 'Geçersiz istek.' });
    if (oyuncuIslemde.has(uid)) return res.status(429).json({ hata: 'Önceki işlem sürüyor, bekle.' });
    oyuncuIslemde.add(uid);
    try {
      const r = await botApiPost(yol, govde);
      if (r.status !== 200 || !r.json.ok) return oyuncuHata(res, r);
      res.setHeader('Cache-Control', 'no-store');
      res.json(r.json);
    } finally { oyuncuIslemde.delete(uid); }
  })];
}
const tamSayi = (v) => (Number.isInteger(v) ? v : null);
app.get('/api/ceza/liste', girisGerekli, kullaniciSiniri(120, 600000), oyuncuBot(async (req, res) => {
  const r = await botApiDurum('/site-api/ceza/liste?yapan=' + encodeURIComponent(req.session.kullanici.id));
  if (r.status !== 200) return oyuncuHata(res, r);
  res.setHeader('Cache-Control', 'no-store'); res.json({ durum: r.json.durum });
}));
app.post('/api/ceza/ode', ...oyuncuPost('/site-api/ceza/ode', (b, uid) => (b.cezaId === 'hepsi' || (Number.isInteger(b.cezaId) && b.cezaId > 0) ? { yapan: uid, cezaId: b.cezaId } : null), 30));
app.get('/api/market/liste', girisGerekli, kullaniciSiniri(120, 600000), oyuncuBot(async (req, res) => {
  const r = await botApiDurum('/site-api/market/liste?yapan=' + encodeURIComponent(req.session.kullanici.id));
  if (r.status !== 200) return oyuncuHata(res, r);
  res.setHeader('Cache-Control', 'no-store'); res.json({ durum: r.json.durum });
}));
app.post('/api/market/al', ...oyuncuPost('/site-api/market/al', (b, uid) => (tamSayi(b.urunId) !== null && tamSayi(b.adet) !== null ? { yapan: uid, urunId: b.urunId, adet: b.adet } : null), 40));
app.post('/api/market/sat', ...oyuncuPost('/site-api/market/sat', (b, uid) => (typeof b.ad === 'string' && b.ad.length > 0 && b.ad.length <= 80 && tamSayi(b.adet) !== null ? { yapan: uid, ad: b.ad, adet: b.adet } : null), 40));


// ---- Meslekler (bilgi sayfası): veri botun config.json ayarlarından okunur, 5 dk önbelleklenir ----
let meslekOnbellek = { t: 0, v: null };
app.get('/api/meslekler', girisGerekli, kullaniciSiniri(120, 600000), async (req, res) => {
  try {
    if (!meslekOnbellek.v || Date.now() - meslekOnbellek.t > 5 * 60000) {
      const r = await botApiDurum('/site-api/meslekler');
      if (r.status !== 200 || !Array.isArray(r.json.meslekler)) throw new Error('bot ' + r.status);
      meslekOnbellek = { t: Date.now(), v: r.json.meslekler };
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ meslekler: meslekOnbellek.v });
  } catch (err) {
    console.error('[api/meslekler]', err.message);
    res.status(502).json({ hata: 'Bota ulaşılamadı. Biraz sonra tekrar dene.' });
  }
});


// ---- LA Haritası: görsel + işaretli yerler (karakol, hastane, restoran, benzinlik...) ----
// Konumları sadece Founder ve Yönetim Ekibi düzenler; yetki botta Discord rollerinden canlı kontrol edilir.
let HARITA_BUF = null;
try { HARITA_BUF = fs.readFileSync(path.join(__dirname, 'la-harita.jpg')); } catch (_) { /* dosya yok */ }
app.get('/la-harita.jpg', (req, res) => {
  if (!HARITA_BUF) return res.status(404).type('text').send('Harita görseli bulunamadı (la-harita.jpg siteye yüklenmemiş).');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('image/jpeg').send(HARITA_BUF);
});
const HARITA_HATALARI = {
  ad: 'Ad en az 2 karakter olmalı.', kategori: 'Geçersiz kategori.', konum: 'Haritada bir konum seçmelisin.', cok_nokta: 'En fazla 300 nokta eklenebilir.',
  yetkisiz: 'Haritayı sadece Founder ve Yönetim Ekibi düzenleyebilir.', yok: 'Nokta bulunamadı.', gecersiz: 'Geçersiz istek.',
};
const haritaBot = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (err) { console.error('[api/harita]', err.message); res.status(502).json({ hata: 'Bota ulaşılamadı. Biraz sonra tekrar dene.' }); }
};
const haritaHata = (res, r) => res.status(r.status >= 400 && r.status < 500 ? r.status : 502).json({ hata: HARITA_HATALARI[r.json && r.json.hata] || 'İşlem yapılamadı.' });
app.get('/api/harita', girisGerekli, kullaniciSiniri(120, 600000), haritaBot(async (req, res) => {
  const r = await botApiDurum('/site-api/harita?yapan=' + encodeURIComponent(req.session.kullanici.id));
  if (r.status !== 200) return haritaHata(res, r);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ noktalar: r.json.noktalar || [], duzenleyebilir: !!r.json.duzenleyebilir });
}));
app.post('/api/harita/kaydet', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), haritaBot(async (req, res) => {
  const b = req.body || {};
  if (typeof b.ad !== 'string' || typeof b.kat !== 'string' || typeof b.x !== 'number' || typeof b.y !== 'number') return res.status(400).json({ hata: 'Geçersiz istek.' });
  const r = await botApiPost('/site-api/harita/kaydet', { yapan: req.session.kullanici.id, id: typeof b.id === 'string' ? b.id : undefined, ad: b.ad.slice(0, 120), kat: b.kat.slice(0, 20), x: b.x, y: b.y, not: typeof b.not === 'string' ? b.not.slice(0, 400) : '' });
  if (r.status !== 200 || !r.json.ok) return haritaHata(res, r);
  res.setHeader('Cache-Control', 'no-store'); res.json({ ok: true, noktalar: r.json.noktalar });
}));
app.post('/api/harita/sil', girisGerekli, jsonSart, kullaniciSiniri(60, 600000), haritaBot(async (req, res) => {
  const b = req.body || {};
  if (typeof b.id !== 'string' || !/^H-[a-f0-9]{8}$/.test(b.id)) return res.status(400).json({ hata: 'Geçersiz istek.' });
  const r = await botApiPost('/site-api/harita/sil', { yapan: req.session.kullanici.id, id: b.id });
  if (r.status !== 200 || !r.json.ok) return haritaHata(res, r);
  res.setHeader('Cache-Control', 'no-store'); res.json({ ok: true, noktalar: r.json.noktalar });
}));

// /api altında JSON hata (bozuk JSON vb.)
app.use('/api', (err, req, res, next) => res.status(400).json({ hata: 'Geçersiz istek.' }));

app.use((req, res) => res.status(404).send('Sayfa bulunamadı.'));
module.exports = app; // Vercel bunu kullanır
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Site çalışıyor: ${SITE_URL}  (port ${PORT})`);
    console.log(`Discord Redirect URI: ${REDIRECT_URI}`);
  });
}
