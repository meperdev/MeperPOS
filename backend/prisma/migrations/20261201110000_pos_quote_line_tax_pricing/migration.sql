-- Keep historical agreements on their original pricing path even when both
-- formulas happen to give the same payable. Only new POS quotes opt in.
ALTER TABLE "PosLoanSaleIntent"
  ADD COLUMN "usesLineTaxPricing" BOOLEAN NOT NULL DEFAULT false;

CREATE FUNCTION protect_pos_quote_line_tax_pricing()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."usesLineTaxPricing" IS DISTINCT FROM OLD."usesLineTaxPricing" THEN
    RAISE EXCEPTION 'POS quote pricing cannot change after initiation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PosLoanSaleIntent_quote_pricing_immutable"
BEFORE UPDATE OF "usesLineTaxPricing" ON "PosLoanSaleIntent"
FOR EACH ROW EXECUTE FUNCTION protect_pos_quote_line_tax_pricing();

-- A backend unaware of line pricing must roll its completion transaction back,
-- even if the historical formula happens to give the same payable.
CREATE FUNCTION require_pos_quote_line_pricing_at_completion()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."usesLineTaxPricing"
     AND NEW."finalSaleId" IS NOT NULL
     AND NEW."finalSaleId" IS DISTINCT FROM OLD."finalSaleId"
     AND current_setting('meperpos.pos_line_pricing_completion', true)
         IS DISTINCT FROM (NEW.id || ':' || NEW."finalSaleId") THEN
    RAISE EXCEPTION 'POS quote completion requires line pricing';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PosLoanSaleIntent_require_line_pricing_at_completion"
BEFORE UPDATE OF "finalSaleId" ON "PosLoanSaleIntent"
FOR EACH ROW EXECUTE FUNCTION require_pos_quote_line_pricing_at_completion();
