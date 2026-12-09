-- AlterTable
ALTER TABLE `timeline_edl` ADD COLUMN `user_clip_id` INTEGER NULL;

-- CreateTable
CREATE TABLE `User_Clips` (
    `clip_id` INTEGER NOT NULL AUTO_INCREMENT,
    `user_id` INTEGER NOT NULL,
    `project_id` INTEGER NOT NULL,
    `original_name` VARCHAR(255) NOT NULL,
    `display_name` VARCHAR(150) NOT NULL,
    `file_path` VARCHAR(500) NOT NULL,
    `thumbnail_path` VARCHAR(500) NULL,
    `mime_type` VARCHAR(50) NOT NULL,
    `size_bytes` INTEGER NOT NULL,
    `duration` DOUBLE NOT NULL,
    `width` INTEGER NULL,
    `height` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `User_Clips_user_id_idx`(`user_id`),
    INDEX `User_Clips_project_id_idx`(`project_id`),
    PRIMARY KEY (`clip_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `User_Clips` ADD CONSTRAINT `User_Clips_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `Users`(`user_id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `User_Clips` ADD CONSTRAINT `User_Clips_project_id_fkey` FOREIGN KEY (`project_id`) REFERENCES `Projects`(`project_id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Timeline_EDL` ADD CONSTRAINT `Timeline_EDL_user_clip_id_fkey` FOREIGN KEY (`user_clip_id`) REFERENCES `User_Clips`(`clip_id`) ON DELETE RESTRICT ON UPDATE CASCADE;
