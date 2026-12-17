BEGIN;

ALTER TABLE "InventoryItem"
    ALTER COLUMN "costPrice"
    TYPE DECIMAL(16,4)
    USING "costPrice"::DECIMAL(16,4);

ALTER TABLE "OrderItem"
    ALTER COLUMN "unitCost"
    TYPE DECIMAL(16,4)
    USING "unitCost"::DECIMAL(16,4);

ALTER TABLE "StockAdjustment"
    ALTER COLUMN "unitCostSnapshot"
    TYPE DECIMAL(16,4)
    USING "unitCostSnapshot"::DECIMAL(16,4);

ALTER TABLE "StockIssue"
    ALTER COLUMN "unitCostSnapshot"
    TYPE DECIMAL(16,4)
    USING "unitCostSnapshot"::DECIMAL(16,4);

COMMIT;