-- "Doim faol" test: ends_at bo'sh (NULL) bo'lishi mumkin. Qayta ishga tushirilsa ham xavfsiz.
-- Mavjud testlar va natijalar o'zgarmaydi.
ALTER TABLE tests ALTER COLUMN ends_at DROP NOT NULL;
