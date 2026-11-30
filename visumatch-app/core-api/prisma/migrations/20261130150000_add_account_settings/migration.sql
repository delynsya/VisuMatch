-- AlterTable
ALTER TABLE `Users`
    ADD COLUMN `plan_expires_at` DATETIME(0) NULL,
    ADD COLUMN `avatar_path` VARCHAR(255) NULL,
    ADD COLUMN `avatar_updated_at` DATETIME(0) NULL,
    ADD COLUMN `pending_email` VARCHAR(255) NULL,
    ADD COLUMN `token_version` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `is_active` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `deleted_at` DATETIME(0) NULL;
