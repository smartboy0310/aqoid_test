-- Urinishlar soni: har bir test uchun talaba necha marta ishlashi mumkin (standart 1).
-- Qayta ishga tushirilsa ham xavfsiz. Mavjud testlar 1 urinish bilan qoladi, natijalar o'zgarmaydi.
BEGIN;

ALTER TABLE tests ADD COLUMN IF NOT EXISTS max_attempts INT NOT NULL DEFAULT 1
  CHECK (max_attempts BETWEEN 1 AND 20);

ALTER TABLE attempts ADD COLUMN IF NOT EXISTS attempt_no INT NOT NULL DEFAULT 1;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS current_pos INT NOT NULL DEFAULT 1;

-- Eski cheklov (bitta talabaga bitta urinish) olib tashlanadi
ALTER TABLE attempts DROP CONSTRAINT IF EXISTS attempts_test_id_user_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS attempts_test_user_no_idx ON attempts (test_id, user_id, attempt_no);
CREATE UNIQUE INDEX IF NOT EXISTS attempts_one_open_idx ON attempts (test_id, user_id) WHERE finished_at IS NULL;

COMMIT;
