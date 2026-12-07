CREATE TABLE public.purchase_site_warranty_files (
    id uuid PRIMARY KEY,
    package_id uuid NOT NULL REFERENCES public.purchase_work_packages(id),
    file jsonb NOT NULL CHECK (jsonb_typeof(file) = 'object' AND file->>'id' = id::text),
    uploaded_by_id uuid NOT NULL REFERENCES auth.users(id),
    uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX purchase_site_warranty_package ON public.purchase_site_warranty_files(package_id, uploaded_at);
CREATE TRIGGER purchase_site_warranty_immutable BEFORE UPDATE OR DELETE ON public.purchase_site_warranty_files
FOR EACH ROW EXECUTE FUNCTION public.protect_purchase_dispatch_history();
CREATE TRIGGER purchase_site_warranty_no_truncate BEFORE TRUNCATE ON public.purchase_site_warranty_files
FOR EACH STATEMENT EXECUTE FUNCTION public.protect_purchase_dispatch_history();

CREATE FUNCTION public.require_purchase_site_delivery_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    deliveries jsonb := NEW.data->'deliveries';
    prior jsonb := '[]'::jsonb;
    latest jsonb;
    photo jsonb;
    total numeric;
    expected numeric := (NEW.source_snapshot->>'cleared_quantity')::numeric;
    count_before integer;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.revision = OLD.revision THEN
        prior := coalesce(OLD.data->'deliveries', '[]'::jsonb);
    END IF;

    IF deliveries IS NULL THEN
        IF NEW.status = 'delivered_at_site' OR jsonb_array_length(prior) > 0 THEN
            RAISE EXCEPTION 'A delivery requires geotagged proof photos and a received quantity';
        END IF;
        RETURN NEW;
    END IF;

    count_before := jsonb_array_length(prior);
    IF jsonb_typeof(deliveries) IS DISTINCT FROM 'array'
        OR jsonb_array_length(deliveries) <> count_before + 1
        OR (deliveries - count_before) IS DISTINCT FROM prior
        OR (TG_OP = 'UPDATE' AND NEW.revision <> OLD.revision)
    THEN RAISE EXCEPTION 'Append one delivery to the current receipt revision'; END IF;

    latest := deliveries->count_before;
    IF NOT coalesce(latest->>'quantity' ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$', false)
        OR (latest->>'quantity')::numeric <= 0
        OR latest->>'actor_id' IS DISTINCT FROM NEW.updated_by_id::text
        OR (latest->>'recorded_at')::timestamptz IS DISTINCT FROM NEW.updated_at
        OR jsonb_typeof(latest->'photos') IS DISTINCT FROM 'array'
        OR jsonb_array_length(latest->'photos') NOT BETWEEN 1 AND 5
    THEN RAISE EXCEPTION 'Use the actual receiving user, quantity and one to five proof photos'; END IF;

    FOR photo IN SELECT value FROM jsonb_array_elements(latest->'photos') LOOP
        IF NOT coalesce(photo->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$', false)
            OR NOT coalesce(photo->>'sha256' ~ '^[0-9a-f]{64}$', false)
            OR NOT coalesce(photo->>'mime' IN ('image/png','image/jpeg'), false)
            OR NOT coalesce(jsonb_typeof(photo->'latitude') = 'number' AND (photo->>'latitude')::numeric BETWEEN -90 AND 90, false)
            OR NOT coalesce(jsonb_typeof(photo->'longitude') = 'number' AND (photo->>'longitude')::numeric BETWEEN -180 AND 180, false)
            OR NOT coalesce(jsonb_typeof(photo->'accuracy') = 'number' AND (photo->>'accuracy')::numeric > 0, false)
            OR NOT coalesce((photo->>'located_at')::timestamptz <= NEW.updated_at + interval '1 minute', false)
        THEN RAISE EXCEPTION 'Each delivery photo requires a valid location fix'; END IF;
    END LOOP;

    SELECT sum((item->>'quantity')::numeric) INTO total FROM jsonb_array_elements(deliveries) item;
    IF total > expected OR NEW.status IS DISTINCT FROM
        (CASE WHEN total = expected THEN 'delivered_at_site' ELSE 'in_transit' END)
    THEN RAISE EXCEPTION 'Site receipt completes only after the full dispatched quantity is received'; END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER purchase_site_receipt_evidence_guard BEFORE INSERT OR UPDATE ON public.purchase_site_receipts
FOR EACH ROW EXECUTE FUNCTION public.require_purchase_site_delivery_evidence();
