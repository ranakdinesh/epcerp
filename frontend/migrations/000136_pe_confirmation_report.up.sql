CREATE FUNCTION public.require_pe_confirmation_report() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE report jsonb := NEW.data->'report';
BEGIN
    IF NEW.status <> 'confirmed' THEN
        RETURN NEW;
    END IF;
    IF TG_OP <> 'UPDATE' THEN
        RAISE EXCEPTION 'Upload the site confirmation report before marking Done';
    END IF;
    IF jsonb_typeof(report) IS DISTINCT FROM 'object'
        OR NOT coalesce(report->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$', false)
        OR NOT coalesce(report->>'sha256' ~ '^[0-9a-f]{64}$', false)
        OR NOT coalesce(report->>'mime' IN ('application/pdf', 'image/png', 'image/jpeg'), false)
        OR NOT coalesce(length(trim(report->>'name')) BETWEEN 1 AND 500, false)
        OR NOT coalesce(report->>'bytes' ~ '^[1-9][0-9]{0,7}$', false)
        OR report IS DISTINCT FROM OLD.data->'report'
        OR (NEW.data->'supporting_documents') IS DISTINCT FROM (OLD.data->'supporting_documents')
    THEN
        RAISE EXCEPTION 'Upload the site confirmation report before marking Done';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM purchase_work_packages p
        WHERE p.id=NEW.package_id AND p.project_id=NEW.project_id AND p.is_active
          AND p.steps->18->>'doer_id'=NEW.updated_by_id::text
    ) THEN
        RAISE EXCEPTION 'Only the assigned Project Engineer can mark Done';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER purchase_engineer_report_guard
BEFORE INSERT OR UPDATE ON public.purchase_engineer_confirmations
FOR EACH ROW EXECUTE FUNCTION public.require_pe_confirmation_report();
