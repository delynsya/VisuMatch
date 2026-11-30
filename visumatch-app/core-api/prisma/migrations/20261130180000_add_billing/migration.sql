-- AlterTable
ALTER TABLE `Users`
    ADD COLUMN `auto_renew` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `trial_used_at` DATETIME(0) NULL,
    ADD COLUMN `premium_expiry_notified_at` DATETIME(0) NULL;

-- CreateTable
CREATE TABLE `PaymentTransaction` (
    `transaction_id` INTEGER NOT NULL AUTO_INCREMENT,
    `order_id` VARCHAR(64) NOT NULL,
    `user_id` INTEGER NOT NULL,
    `kind` VARCHAR(20) NOT NULL,
    `plan` VARCHAR(20) NOT NULL,
    `duration_months` INTEGER NOT NULL DEFAULT 1,
    `amount` INTEGER NOT NULL,
    `currency` VARCHAR(10) NOT NULL DEFAULT 'IDR',
    `status` VARCHAR(20) NOT NULL,
    `midtrans_transaction_id` VARCHAR(100) NULL,
    `payment_type` VARCHAR(50) NULL,
    `snap_token` VARCHAR(255) NULL,
    `snap_redirect_url` VARCHAR(500) NULL,
    `gross_amount` INTEGER NULL,
    `raw_status` VARCHAR(50) NULL,
    `auto_renew` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `paid_at` DATETIME(0) NULL,
    `expires_at` DATETIME(0) NULL,

    UNIQUE INDEX `PaymentTransaction_order_id_key`(`order_id`),
    INDEX `PaymentTransaction_user_id_idx`(`user_id`),
    INDEX `PaymentTransaction_status_idx`(`status`),
    PRIMARY KEY (`transaction_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `PaymentTransaction` ADD CONSTRAINT `PaymentTransaction_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `Users`(`user_id`) ON DELETE CASCADE ON UPDATE CASCADE;
