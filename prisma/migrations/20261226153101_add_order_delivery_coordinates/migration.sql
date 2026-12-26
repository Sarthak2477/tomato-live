-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "deliveryLat" DOUBLE PRECISION,
ADD COLUMN     "deliveryLng" DOUBLE PRECISION,
ADD COLUMN     "estimatedReadyAt" TIMESTAMP(3);
