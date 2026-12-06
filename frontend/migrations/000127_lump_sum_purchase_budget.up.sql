BEGIN;

ALTER TABLE public.project_budgets
    DROP CONSTRAINT project_budgets_pricing_mode_check,
    ADD CONSTRAINT project_budgets_pricing_mode_check
        CHECK (pricing_mode IN ('', 'unit_rates', 'lump_sum'));

COMMIT;
