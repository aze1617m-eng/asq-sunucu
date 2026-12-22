# CubeMix SkyBlock co-op – entegrasyon notu

## Tasarlanan hesap kurali
- Dinar mevcut `island_wallet` tablosunda hesap anahtariyla tutulur. Bu nedenle her oyuncunun Dinar bakiyesi ayridir.
- Ada uyeligi `skycoop_members` tablosunda tutulur. Ada sahibi ve uye iliskisi sunucuda dogrulanir.
- Ortak ada kaydi `skycoop_islands` tablosunda ada sahibinin anahtariyla tutulur. Uyeler ayni ada verisini yukleyip kaydedebilir.
- Davet gonderme ve uye cikarma yalnizca ada sahibine aciktir. Daveti kabul etmek uye tarafindan yapilir.
- Azami uye sayisi 8'dir.

## Render kurulumu
1. Render servisinin GitHub deposundaki `server/` klasorunu guncelleyin.
2. Render ayarlarinda Root Directory = `server`, Build Command = `npm install`, Start Command = `npm start` olsun.
3. `DATABASE_URL` ortam degiskenini Render PostgreSQL baglantisina ayarlayin. PostgreSQL olmadan JSON dosya depolamasi kullanilir; kalici disk yoksa ucretsiz/ephemeral servis yeniden baslayinca veri kaybi olabilir.
4. Deploy tamamlandiktan sonra `https://SERVIS-ADRESI/healthz` adresinin `ok` dondugunu kontrol edin.
5. Eski veritabanini silmeyin. Yeni tablolar ilk baslangicta otomatik olusturulur.

## Yeni HTTP API
Tum endpoint'ler POST JSON ve mevcut hesap token'i ister:
- `/skycoop/status` – ada sahibi ve uyeleri dondurur.
- `/skycoop/invite` `{ "player": "oyuncu" }` – yalnizca ada sahibi davet gonderir.
- `/skycoop/accept` – hedef oyuncu bekleyen daveti kabul eder.
- `/skycoop/leave` – uye adadan ayrilir; ada sahibi ayrılamaz.
- `/skycoop/kick` `{ "player": "oyuncu" }` – yalnizca ada sahibi uye cixarir.
- `/skycoop/load` – ortak ada verisini yukler.
- `/skycoop/save` `{ "data": "gzip-base64" }` – ada uyesi ortak ada verisini kaydeder.

## Dürüst entegrasyon durumu
Bu surum server tarafinda uyelik/davet/ortak ada depolama API'sini ve Godot `Auth.skycoop_*` cagri yardimcilarini ekler. Mevcut Godot oyun akisinda bu cagri yardimcilari henuz ada menusu, blok degisiklikleri, sandik envanteri ve market ekranina baglanmamisdir. Bu sebeple bu ZIP'i tam oynanabilir ortak SkyBlock olarak degil, backend entegrasyon beta paketi olarak gorun. Canli Render'e atmadan once test sunucusunda denemek ve Godot UI/oyun akisina cagirilari baglamak gerekir.

Dinar endpoint'leri (`/island/wallet`, `/island/spend`) degistirilmedi; kisiye ozel bakiye davranisi korunur.
