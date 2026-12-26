-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "dispatchRound" INTEGER NOT NULL DEFAULT 1;
-- An order can have only one active assignment.
CREATE UNIQUE INDEX unique_active_order_assignment
ON "assignments" ("orderId")
WHERE status = 'ACTIVE';

-- An order can have only one pending offer at a time.
CREATE UNIQUE INDEX unique_pending_offer_per_order
ON "rider_offers" ("orderId")
WHERE status = 'PENDING';