CREATE FUNCTION public.require_purchase_dispatch_lr_docket() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE docket jsonb := NEW.data->'lr_docket';
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.revision <> OLD.revision AND docket IS NOT NULL THEN
        RAISE EXCEPTION 'A dispatch revision must start without a previous LR Docket';
    END IF;

    IF NEW.status = 'dispatched' OR docket IS NOT NULL THEN
        IF jsonb_typeof(docket) IS DISTINCT FROM 'object'
            OR NOT coalesce(docket->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$', false)
            OR NOT coalesce(docket->>'sha256' ~ '^[0-9a-f]{64}$', false)
            OR NOT coalesce(docket->>'mime' IN ('application/pdf', 'image/png', 'image/jpeg'), false)
            OR NOT coalesce(length(trim(docket->>'name')) BETWEEN 1 AND 500, false)
            OR NOT coalesce(docket->>'bytes' ~ '^[1-9][0-9]{0,7}$', false)
        THEN
            RAISE EXCEPTION 'Upload the LR Docket before marking material as dispatched';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER purchase_dispatch_lr_docket_guard
BEFORE INSERT OR UPDATE ON public.purchase_dispatches
FOR EACH ROW EXECUTE FUNCTION public.require_purchase_dispatch_lr_docket();
