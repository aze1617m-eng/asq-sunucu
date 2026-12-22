# Render / GitHub server package

- GitHub'a bu `server/` klasorunun icerigini yukleyin (klasorun kendisini repo kokune koyabilirsiniz).
- Render Root Directory: `server` (repo kokunde server klasoru varsa)
- Build Command: `npm install`
- Start Command: `npm start`
- Environment: `DATABASE_URL` = Render PostgreSQL Internal Database URL; `REQUIRE_LOGIN=1` (mevcut giris zorunlulugu)
- Health Check Path: `/healthz`

`DATABASE_URL` olmadan sunucu JSON dosyalarina yazar. Kalici disk baglanmamis Render servisinde dosya verileri deploy/restart sonrasi kalici olmayabilir. Mevcut veritabanini silmeyin veya sifirlamayin.

SkyBlock co-op endpoint dokumani icin `SKYBLOCK_COOP_KURULUM.md` dosyasina bakin.
