-- AlterTable
ALTER TABLE `Users` ADD COLUMN `plan` ENUM('free', 'premium') NOT NULL DEFAULT 'free';

-- AlterTable
ALTER TABLE `ExportJob`
    ADD COLUMN `ratio` VARCHAR(10) NULL,
    ADD COLUMN `file_name` VARCHAR(255) NULL,
    ADD COLUMN `watermark` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `error_message` TEXT NULL,
    ADD COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    ADD COLUMN `completed_at` DATETIME(3) NULL,
    ADD COLUMN `expires_at` DATETIME(3) NULL;
