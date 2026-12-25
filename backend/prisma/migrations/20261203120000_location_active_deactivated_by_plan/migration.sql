-- S11/S12 (suscripciones-cierre T8): sites can be inactive, and the sites
-- a plan downgrade choice deactivates carry a marker so an upgrade
-- reactivates exactly those.
--
-- Every existing site starts active and unmarked: no data rewrite beyond
-- the column defaults. The over-limit runtime rule (S12) is computed, not
-- migrated. The default site can never be inactive (nor marked as
-- deactivated by plan): the CHECK constraint is the database-level guard,
-- so no service path — including raw SQL — can strand an organization
-- without its principal site.
ALTER TABLE "Location" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Location" ADD COLUMN "deactivatedByPlan" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Location" ADD CONSTRAINT "Location_default_site_active_check"
  CHECK ("isDefault" = false OR ("active" = true AND "deactivatedByPlan" = false));
