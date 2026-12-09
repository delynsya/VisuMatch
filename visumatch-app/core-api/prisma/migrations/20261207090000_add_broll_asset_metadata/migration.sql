-- AlterTable: metadata + local storage for legal B-Roll sources.
-- All new columns are nullable or defaulted so existing rows stay valid.
ALTER TABLE `External_BRoll`
    MODIFY `source_url` VARCHAR(1000) NOT NULL,
    MODIFY `thumbnail_url` VARCHAR(1000) NULL,
    MODIFY `external_id` VARCHAR(255) NULL,
    ADD COLUMN `title` VARCHAR(255) NULL,
    ADD COLUMN `external_file` VARCHAR(1000) NULL,
    ADD COLUMN `creator` VARCHAR(255) NULL,
    ADD COLUMN `license_name` VARCHAR(100) NULL,
    ADD COLUMN `license_url` VARCHAR(500) NULL,
    ADD COLUMN `source_page_url` VARCHAR(500) NULL,
    ADD COLUMN `attribution_required` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `share_alike` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `public_domain` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `rights_notice` TEXT NULL,
    ADD COLUMN `size_bytes` INTEGER NULL,
    ADD COLUMN `format` VARCHAR(20) NULL,
    ADD COLUMN `mime_type` VARCHAR(100) NULL,
    ADD COLUMN `width` INTEGER NULL,
    ADD COLUMN `height` INTEGER NULL,
    ADD COLUMN `storage_path` VARCHAR(500) NULL,
    ADD COLUMN `preview_path` VARCHAR(500) NULL,
    ADD COLUMN `downloaded_at` DATETIME(0) NULL;

-- CreateIndex
CREATE INDEX `External_BRoll_provider_external_id_idx` ON `External_BRoll`(`provider`, `external_id`);
