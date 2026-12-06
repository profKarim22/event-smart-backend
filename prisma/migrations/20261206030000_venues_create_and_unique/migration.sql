-- AlterTable
ALTER TABLE `venues` ADD COLUMN `created_by_id` INTEGER NULL;

-- CreateIndex
CREATE INDEX `venues_created_by_id_idx` ON `venues`(`created_by_id`);

-- CreateIndex
CREATE UNIQUE INDEX `venues_name_city_key` ON `venues`(`name`, `city`);

-- AddForeignKey
ALTER TABLE `venues` ADD CONSTRAINT `venues_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

