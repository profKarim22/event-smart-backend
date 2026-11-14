-- CreateIndex
CREATE INDEX `bookings_customer_id_created_at_idx` ON `bookings`(`customer_id`, `created_at`);

-- CreateIndex
CREATE INDEX `bookings_event_id_status_idx` ON `bookings`(`event_id`, `status`);

-- CreateIndex
CREATE INDEX `bookings_created_at_idx` ON `bookings`(`created_at`);

-- CreateIndex
CREATE INDEX `events_status_start_at_idx` ON `events`(`status`, `start_at`);

-- CreateIndex
CREATE INDEX `events_organizer_id_status_idx` ON `events`(`organizer_id`, `status`);

-- CreateIndex
CREATE INDEX `favorites_customer_id_created_at_idx` ON `favorites`(`customer_id`, `created_at`);

-- CreateIndex
CREATE INDEX `payments_booking_id_status_created_at_amount_idx` ON `payments`(`booking_id`, `status`, `created_at`, `amount`);

-- CreateIndex
CREATE INDEX `payments_status_amount_idx` ON `payments`(`status`, `amount`);

-- CreateIndex
CREATE INDEX `tickets_ticket_type_id_status_idx` ON `tickets`(`ticket_type_id`, `status`);

-- CreateIndex
CREATE INDEX `users_created_at_idx` ON `users`(`created_at`);
