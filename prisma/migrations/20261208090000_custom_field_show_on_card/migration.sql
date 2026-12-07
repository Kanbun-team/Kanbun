-- Custom fields on the card face (v1.7): a field can be shown as a pill on
-- the card face. Off for every existing field.

-- AlterTable
ALTER TABLE "BoardCustomField" ADD COLUMN "showOnCard" BOOLEAN NOT NULL DEFAULT false;
