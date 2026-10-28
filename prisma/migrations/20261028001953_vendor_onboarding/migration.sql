-- AlterTable
ALTER TABLE `execution_companies` ADD COLUMN `kyc_submitted_at` DATETIME(3) NULL,
    ADD COLUMN `reviewed_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `service_categories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(100) NOT NULL,
    `icon` VARCHAR(255) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `services` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `category_id` INTEGER NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `description` TEXT NULL,

    INDEX `services_category_id_idx`(`category_id`),
    UNIQUE INDEX `services_category_id_name_key`(`category_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `company_services` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `company_id` INTEGER NOT NULL,
    `service_id` INTEGER NOT NULL,
    `pricing_reference` VARCHAR(255) NULL,
    `description` TEXT NULL,
    `is_available` BOOLEAN NOT NULL DEFAULT true,

    INDEX `company_services_company_id_idx`(`company_id`),
    INDEX `company_services_service_id_idx`(`service_id`),
    UNIQUE INDEX `company_services_company_id_service_id_key`(`company_id`, `service_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `services` ADD CONSTRAINT `services_category_id_fkey` FOREIGN KEY (`category_id`) REFERENCES `service_categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `company_services` ADD CONSTRAINT `company_services_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `execution_companies`(`user_id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `company_services` ADD CONSTRAINT `company_services_service_id_fkey` FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
