# Bot Auto-Trading Binance Futures TESTNET

Bot scalping sederhana untuk **Binance Futures TESTNET** — tempat latihan
trading dengan **uang palsu**. Bot ini **TIDAK PERNAH** menyentuh akun Binance
real, **TIDAK PERNAH** memakai API key real, dan **TIDAK** menghasilkan uang
real. Semua profit/rugi di sini hanya angka latihan.

> ⚠️ **TESTNET = UANG PALSU.** Saldo USDT di testnet tidak ada nilainya dan
> tidak bisa ditarik. Kalau ada yang menjanjikan profit real dari bot ini,
> itu bohong.

## Cara kerja

Bot dijalankan **sekali jalan** (bukan server always-on) — idealnya dipanggil
cron tiap 30 menit. Satu proses = satu evaluasi:

1. **Cek posisi terbuka** — kalau ada posisi, bot memeriksa candle 1 menit
   sejak posisi dibuka: apakah SL atau TP1 sudah tersentuh wick? Kalau ya,
   posisi ditutup di catatan dan PnL dicatat.
2. **Stop harian** — kalau rugi harian (testnet) sudah −0,30 USDT, bot
   berhenti buka posisi baru hari itu.
3. **Screening** — cari USDT perpetual yang volatil: volume futures 24 jam
   memadai, range 24 jam ≥ 8%, lalu pergerakan 1 jam ≥ 0,5%. Momentum 1 jam
   dan 24 jam yang searah didahulukan.
4. **Level** — dari mark price live: notional ~14,50 USDT, SL −1,45%,
   TP1 +2% (menutup **seluruh** posisi, gaya Dika), TP2 +4% (info).
   Maksimal **1 posisi terbuka**.
5. **Eksekusi**:
   - **Dry-run (default):** hanya menulis sinyal + level ke log dan stdout.
     Tidak ada order yang dikirim. Posisi dicatat sebagai *simulasi* di
     `state.json` supaya run berikutnya bisa mensimulasikan SL/TP.
   - **Live-testnet:** kirim market order + pasang order SL dan TP1 di
     testnet. Hanya aktif kalau `BINANCE_TESTNET_LIVE=true` **DAN** API key
     testnet tersedia. Tanpa key, bot berhenti tanpa order.

Semua kejadian dicatat di `logs/bot-YYYY-MM-DD.jsonl` (satu baris JSON per
kejadian), dan state posisi + PnL harian disimpan di `state.json`.

## Prasyarat

- Node.js 22+ (bot memakai `fetch` bawaan Node dan `crypto` untuk HMAC —
  tanpa dependensi eksternal, tidak perlu `npm install`).
- Akun testnet Binance Futures (gratis, tanpa KTP): https://testnet.binancefuture.com

## 1. Buat API key testnet (Dika yang buat sendiri)

> Key ini **hanya untuk testnet**. Jangan pernah memakai API key akun
> Binance real di bot ini, dan jangan pernah membagikan key/secret ke siapa
> pun — termasuk di chat.

1. Buka https://testnet.binancefuture.com di browser (HP bisa).
2. Login dengan akun testnet — kalau belum punya, klik **Register** dan buat
   akun testnet baru (email + password, khusus testnet).
3. Setelah login, saldo awal biasanya sudah ada **USDT testnet** (faucet).
   Kalau saldo kosong, cari menu **Faucet** di halaman testnet dan klaim.
4. Buat API key: buka menu akun / **API Management** (di halaman testnet),
   klik **Create API**, beri nama mis. `bot-latichan`, selesaikan verifikasi.
5. Salin **API Key** dan **Secret Key** yang muncul. Secret hanya tampil
   sekali — simpan baik-baik.

## 2. Simpan key di file secrets lokal (JANGAN di repo)

Buat file di luar repo, permission 0600:

```bash
mkdir -p ~/.config/binance-testnet
nano ~/.config/binance-testnet/.env
```

Isi file:

```env
BINANCE_TESTNET_API_KEY=isi_api_key_testnet_kamu
BINANCE_TESTNET_API_SECRET=isi_secret_testnet_kamu
```

Lalu kunci permission-nya:

```bash
chmod 600 ~/.config/binance-testnet/.env
```

Alternatif: isi sebagai environment variable saat menjalankan bot:

```bash
BINANCE_TESTNET_API_KEY=... BINANCE_TESTNET_API_SECRET=... node bot.mjs --once --live
```

**JANGAN PERNAH:** menulis key di file repo, commit `.env`, kirim key lewat
chat/screenshot, atau memakai key akun real.

## 3. Menjalankan bot

Dari folder repo ini:

```bash
# Dry-run (default, aman — tanpa order):
node bot.mjs --once

# Sama, eksplisit:
node bot.mjs --once --dry-run

# Evaluasi satu simbol tertentu:
node bot.mjs --once --symbol STRKUSDT

# Lihat posisi terbuka & PnL harian:
node bot.mjs --status

# Mode live-testnet (uang palsu, TAPI order beneran terkirim di testnet):
BINANCE_TESTNET_LIVE=true node bot.mjs --once --live
```

Contoh output dry-run:

```
[SINYAL] STRKUSDT LONG — momentum 1 jam & 24 jam searah
  Entry : 0.0395
  Qty   : 367.088 (notional ~14.50 USDT)
  SL    : 0.03893  (estimasi -0.21 USDT)
  TP1   : 0.04029  (estimasi +0.29 USDT)
  TP2   : 0.04108  (estimasi +0.58 USDT)
[DRY-RUN] Sinyal dicatat + posisi SIMULASI dibuka di state.json. TIDAK ada order dikirim.
```

### Cron tiap 30 menit (opsional)

```cron
*/30 * * * * cd /path/ke/binance-testnet-bot && node bot.mjs --once >> logs/cron.log 2>&1
```

Untuk live-testnet, tambahkan `BINANCE_TESTNET_LIVE=true` di depan `node`
dan pastikan file secrets sudah ada. Biarkan default dry-run kalau ragu.

## File-file

| File | Fungsi |
| --- | --- |
| `bot.mjs` | Entry point: alur run, posisi, stop harian, eksekusi |
| `config.mjs` | Konfigurasi + baca key dari env/file secrets lokal |
| `binance.mjs` | Klien REST testnet (publik + signed HMAC-SHA256) |
| `strategy.mjs` | Screening volatilitas + hitung level + cek wick 1 menit |
| `state.mjs` | `state.json` (posisi, PnL harian WIB) + log JSONL |
| `package.json` | Tanpa dependensi, Node ≥ 22 |
| `.env.example` | Contoh nama variabel saja (tanpa nilai) |
| `.gitignore` | Mengecualikan `.env`, `state.json`, `logs/` |

## Batasan & kejujuran

- Sinyal bot **bukan jaminan profit** — ini latihan strategi scalping
  dengan aturan yang sama seperti trading manual Dika. Di testnet pun
  harganya bergerak liar dan SL bisa kena duluan.
- Estimasi PnL **mengabaikan fee** (testnet taker ~0,04%); realisasi selalu
  lebih kecil dari teori.
- **Quirk testnet: `exchangeInfo` testnet mengembalikan filter placeholder**
  (tickSize 0,10 dan minNotional 50 untuk SEMUA simbol). Bot mendeteksi
  tick yang tidak masuk akal dan memakai tick adaptif berdasarkan besar
  harga; MIN_NOTIONAL hanya diberlakukan kalau filternya waras. Kalau
  suatu hari Binance memperbaiki data testnet, bot otomatis memakai filter
  aslinya.
- Volume dan pergerakan di testnet adalah data simulasi — bisa jauh lebih
  ekstrem dari market real (mis. ada simbol −90% dalam 24 jam). Bot
  mengabaikan simbol yang bergerak > 60% dalam 24 jam.
- Bot tidak memasang TP2 sebagai order (TP1 menutup seluruh posisi,
  sesuai gaya Dika). TP2 hanya info.
- Kalau order SL/TP gagal terpasang setelah market order terisi (mode
  live), bot berteriak `[BAHAYA]` di log — cek manual di
  testnet.binancefuture.com dan tutup posisinya.

## Keamanan

- Base URL **hardcode** ke `https://testnet.binancefuture.com`. Bot menolak
  berjalan kalau ada yang mencoba mengarahkannya ke host real.
- Tidak ada seed phrase / private key yang terlibat — ini Binance testnet,
  bukan wallet.
- Key testnet hanya dibaca dari environment/file lokal, tidak pernah ditulis
  ke log atau repo.
