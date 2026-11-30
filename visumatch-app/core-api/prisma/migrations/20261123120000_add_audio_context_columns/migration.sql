-- ============================================================
-- Multimodal Audio-Context B-Roll Matcher
-- Adds song/mood/tempo detection fields to Media_ARoll and
-- mood/thumbnail/duration metadata to External_BRoll so that
-- Timeline_EDL clips can carry the AI mood tag to the frontend.
-- ============================================================

-- AlterTable Media_ARoll
ALTER TABLE `Media_ARoll`
    ADD COLUMN `detected_song_title` VARCHAR(255) NULL,
    ADD COLUMN `detected_mood` VARCHAR(100) NULL,
    ADD COLUMN `bpm_tempo` DOUBLE NULL;

-- AlterTable External_BRoll
ALTER TABLE `External_BRoll`
    ADD COLUMN `mood` VARCHAR(100) NULL,
    ADD COLUMN `thumbnail_url` VARCHAR(500) NULL,
    ADD COLUMN `duration` DOUBLE NULL;

-- Relasi Timeline_EDL -> External_BRoll (b_roll_id) sudah dibuat pada
-- migrasi init. Query berikut bersifat idempotent guard agar relasi tetap
-- sinkron pada database yang dibuat manual.
SET @fk_exists := (
    SELECT COUNT(*)
    FROM information_schema.TABLE_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE()
      AND TABLE_NAME = 'Timeline_EDL'
      AND CONSTRAINT_NAME = 'Timeline_EDL_b_roll_id_fkey'
      AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);

SET @sql := IF(
    @fk_exists = 0,
    'ALTER TABLE `Timeline_EDL` ADD CONSTRAINT `Timeline_EDL_b_roll_id_fkey` FOREIGN KEY (`b_roll_id`) REFERENCES `External_BRoll`(`b_roll_id`) ON DELETE SET NULL ON UPDATE CASCADE',
    'SELECT 1'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
