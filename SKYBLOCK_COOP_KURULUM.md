# CubeMix SkyBlock co-op

## Server (əvvəlcə bunu yenilə)
`server/` qovluğunu GitHub-a yüklə və Render-də deploy et (skycoop.js, server.js, islands.js dəyişib). `DATABASE_URL` yoxdursa, server yenidən başlayanda ada itə bilər.

## Necə işləyir
- Hesaba daxil olan oyunçunun adası ilk girişdə serverə köçürülür (lokal ada itmir).
- Dəvət: adada ADA > "Dost dəvət et". Dost öz Skyblock-unda ADA > "Qəbul et" basır, sonra Skyblock-a yenidən girir. Maksimum 8 nəfər.
- Ortaq: bloklar, sandıqlar, daş generatoru, ada puanı və bankı. Şəxsi: inventar.
- Yalnız sahib: dəvət, üzv çıxarma, ayarlar, adanı sıfırlama.
- MARKET: ada bankı ilə al/sat. Öz Dinarını ADA panelindən banka köçürə bilərsən. Qiymətlər: server/skycoop.js > MARKET.
- Hesaba daxil olmayan oyunçu əvvəlki kimi oflayn oynayır (co-op və market yoxdur).

## Məhdudiyyətlər
- Ocaqların içi ortaq deyil və saxlanmır.
- İnventar telefonda hesablanır, server onu yoxlamır (saxta paket göndərən hiylə edə bilər).
- Ortaq adalar admin ZIP yedəyinə daxil deyil.
